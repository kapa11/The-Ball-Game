import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type {
    RoomActionAck,
    RoomStatePayload,
    SimpleActionAck,
} from "../../../shared/protocol.ts";
import type { AuthenticatedPlayerIdentity } from "../match/MatchManager.ts";
import {
    RoomManager,
    type MembershipOwnership,
    type RoomPasswordHasher,
    type RoomTimerScheduler,
} from "./RoomManager.ts";
import {
    roomChannel,
    RoomSocketCoordinator,
    type ManagedRoomSocket,
} from "./RoomSocketCoordinator.ts";

interface Deferred<T = void> {
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (reason?: unknown) => void;
}

function createDeferred<T = void>(): Deferred<T> {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function makePlayer(index: number): AuthenticatedPlayerIdentity {
    return {
        playerId: `00000000-0000-4000-8000-0000000000${String(index).padStart(2, "0")}`,
        userId: `11111111-1111-4111-8111-1111111111${String(index).padStart(2, "0")}`,
        username: `player_${index}`,
        displayName: `Player ${index}`,
    };
}

interface ScheduledTimer {
    id: number;
    callback: () => void;
    delayMs: number;
    cleared: boolean;
    fired: boolean;
}

class DeterministicScheduler implements RoomTimerScheduler {
    private nextId = 1;
    public readonly timers: ScheduledTimer[] = [];

    public setTimeout(
        callback: () => void,
        delayMs: number
    ): ReturnType<typeof setTimeout> {
        const entry: ScheduledTimer = {
            id: this.nextId++,
            callback,
            delayMs,
            cleared: false,
            fired: false,
        };
        this.timers.push(entry);
        return entry.id as unknown as ReturnType<typeof setTimeout>;
    }

    public clearTimeout(timer: ReturnType<typeof setTimeout>): void {
        const id = timer as unknown as number;
        const entry = this.timers.find((t) => t.id === id);
        if (entry) {
            entry.cleared = true;
        }
    }

    public getActiveTimers(): ScheduledTimer[] {
        return this.timers.filter((t) => !t.cleared && !t.fired);
    }

    public fireTimer(id: number): void {
        const entry = this.timers.find((t) => t.id === id);
        assert.ok(entry, `Timer ${id} not found`);
        if (entry.cleared || entry.fired) {
            return;
        }
        entry.fired = true;
        entry.callback();
    }

    public fireAllActive(): void {
        for (const entry of this.getActiveTimers()) {
            entry.fired = true;
            entry.callback();
        }
    }

    /**
     * Simulates an extreme edge case where a timer callback was already queued
     * in the event loop before clearTimeout took effect.
     */
    public forceInvokeCallback(id: number): void {
        const entry = this.timers.find((t) => t.id === id);
        assert.ok(entry, `Timer ${id} not found`);
        entry.fired = true;
        entry.callback();
    }
}

class BarrierPasswordHasher implements RoomPasswordHasher {
    private readonly hashGates: Deferred<void>[] = [];
    private readonly verifyGates: Deferred<void>[] = [];
    public hashCalls = 0;
    public verifyCalls = 0;

    public queueHashGate(): Deferred<void> {
        const gate = createDeferred<void>();
        this.hashGates.push(gate);
        return gate;
    }

    public queueVerifyGate(): Deferred<void> {
        const gate = createDeferred<void>();
        this.verifyGates.push(gate);
        return gate;
    }

    public async hash(password: string, salt: Buffer): Promise<Buffer> {
        this.hashCalls += 1;
        const gate = this.hashGates.shift();
        if (gate) {
            await gate.promise;
        }
        return Buffer.from(`${salt.toString("hex")}:${password}`, "utf8");
    }

    public async verify(
        password: string,
        salt: Buffer,
        expectedHash: Buffer
    ): Promise<boolean> {
        this.verifyCalls += 1;
        const gate = this.verifyGates.shift();
        if (gate) {
            await gate.promise;
        }
        const candidate = Buffer.from(
            `${salt.toString("hex")}:${password}`,
            "utf8"
        );
        return candidate.equals(expectedHash);
    }
}

class FakeAsyncAdapter {
    private readonly rooms = new Map<string, Set<string>>();
    private readonly sids = new Map<string, Set<string>>();

    public addSocketToRoom(socketId: string, channel: string): void {
        let members = this.rooms.get(channel);
        if (!members) {
            members = new Set();
            this.rooms.set(channel, members);
        }
        members.add(socketId);

        let channels = this.sids.get(socketId);
        if (!channels) {
            channels = new Set();
            this.sids.set(socketId, channels);
        }
        channels.add(channel);
    }

    public removeSocketFromRoom(socketId: string, channel: string): void {
        const members = this.rooms.get(channel);
        if (members) {
            members.delete(socketId);
            if (members.size === 0) {
                this.rooms.delete(channel);
            }
        }

        const channels = this.sids.get(socketId);
        if (channels) {
            channels.delete(channel);
            if (channels.size === 0) {
                this.sids.delete(socketId);
            }
        }
    }

    public removeSocketFromAllRooms(socketId: string): void {
        const channels = this.sids.get(socketId);
        if (!channels) return;
        for (const channel of Array.from(channels)) {
            this.removeSocketFromRoom(socketId, channel);
        }
    }

    public clearRoom(channel: string): void {
        const members = this.rooms.get(channel);
        if (!members) return;
        for (const socketId of Array.from(members)) {
            this.removeSocketFromRoom(socketId, channel);
        }
    }

    public getRoomSockets(channel: string): string[] {
        return Array.from(this.rooms.get(channel) ?? []).sort();
    }

    public getSocketChannels(socketId: string): string[] {
        return Array.from(this.sids.get(socketId) ?? []).sort();
    }

    public getAllRoomChannels(): string[] {
        return Array.from(this.rooms.keys())
            .filter((ch) => ch.startsWith("room:"))
            .sort();
    }
}

class FakeSocket implements ManagedRoomSocket {
    public readonly id: string;
    public connected = true;
    public readonly emitted: Array<{ event: string; args: unknown[] }> = [];
    public readonly leaveCalls: string[] = [];
    public readonly joinCalls: string[] = [];

    private readonly adapter: FakeAsyncAdapter;
    private readonly onDisconnectHandlers: Array<() => void> = [];
    private readonly joinGates: Array<Deferred<void>> = [];
    private readonly leaveGates: Array<Deferred<void>> = [];
    private nextJoinError: Error | null = null;
    private nextLeaveError: Error | null = null;

    constructor(id: string, adapter: FakeAsyncAdapter) {
        this.id = id;
        this.adapter = adapter;
    }

    public onDisconnect(handler: () => void): void {
        this.onDisconnectHandlers.push(handler);
    }

    public queueJoinGate(): Deferred<void> {
        const gate = createDeferred<void>();
        this.joinGates.push(gate);
        return gate;
    }

    public queueLeaveGate(): Deferred<void> {
        const gate = createDeferred<void>();
        this.leaveGates.push(gate);
        return gate;
    }

    public failNextJoin(error: Error): void {
        this.nextJoinError = error;
    }

    public failNextLeave(error: Error): void {
        this.nextLeaveError = error;
    }

    public async join(channel: string): Promise<void> {
        this.joinCalls.push(channel);
        const gate = this.joinGates.shift();
        if (gate) {
            await gate.promise;
        }
        if (this.nextJoinError) {
            const err = this.nextJoinError;
            this.nextJoinError = null;
            throw err;
        }
        // Intentionally adds socketId even if disconnect() already ran while
        // the join was in flight, modeling an async Socket.IO adapter whose
        // join acknowledgement completes out of order after disconnect.
        this.adapter.addSocketToRoom(this.id, channel);
    }

    public async leave(channel: string): Promise<void> {
        this.leaveCalls.push(channel);
        const gate = this.leaveGates.shift();
        if (gate) {
            await gate.promise;
        }
        if (this.nextLeaveError) {
            const err = this.nextLeaveError;
            this.nextLeaveError = null;
            throw err;
        }
        this.adapter.removeSocketFromRoom(this.id, channel);
    }

    public emit(event: string, ...args: unknown[]): boolean {
        this.emitted.push({ event, args });
        return true;
    }

    public disconnect(): this {
        if (!this.connected) {
            return this;
        }
        this.connected = false;
        this.adapter.removeSocketFromAllRooms(this.id);
        for (const handler of this.onDisconnectHandlers) {
            handler();
        }
        return this;
    }
}

interface AckRecorder<T> {
    fn: (res: T) => void;
    calls: T[];
    expectSingle: () => T;
}

function createAckRecorder<T>(): AckRecorder<T> {
    const calls: T[] = [];
    return {
        fn: (res: T) => {
            calls.push(res);
        },
        calls,
        expectSingle: () => {
            assert.equal(
                calls.length,
                1,
                `Expected exactly 1 ACK, received ${calls.length}: ${JSON.stringify(calls)}`
            );
            return calls[0];
        },
    };
}

function expectOkRoom(ack: AckRecorder<RoomActionAck>): RoomStatePayload {
    const res = ack.expectSingle();
    assert.equal(res.ok, true, `Expected ok ACK, got ${JSON.stringify(res)}`);
    return res.room;
}

interface Harness {
    adapter: FakeAsyncAdapter;
    scheduler: DeterministicScheduler;
    hasher: BarrierPasswordHasher;
    roomManager: RoomManager;
    coordinator: RoomSocketCoordinator;
    roomUpdates: RoomStatePayload[];
    deletedRooms: string[];
    connectSocket: (
        id: string,
        player: AuthenticatedPlayerIdentity,
        options?: { joinGate?: boolean }
    ) => {
        socket: FakeSocket;
        joinGate?: Deferred<void>;
        ready: Promise<Awaited<ReturnType<RoomSocketCoordinator["handleConnection"]>>>;
    };
    assertInvariants: (players: AuthenticatedPlayerIdentity[]) => void;
}

function createHarness(reconnectGraceMs = 30_000): Harness {
    const adapter = new FakeAsyncAdapter();
    const scheduler = new DeterministicScheduler();
    const hasher = new BarrierPasswordHasher();
    const roomUpdates: RoomStatePayload[] = [];
    const deletedRooms: string[] = [];

    const roomManager = new RoomManager({
        reconnectGraceMs,
        passwordHasher: hasher,
        scheduler,
        hooks: {
            onRoomUpdated: (room) => {
                roomUpdates.push(room);
            },
            onRoomDeleted: (roomId) => {
                deletedRooms.push(roomId);
                adapter.clearRoom(roomChannel(roomId));
            },
        },
    });

    const coordinator = new RoomSocketCoordinator(roomManager);

    function connectSocket(
        id: string,
        player: AuthenticatedPlayerIdentity,
        options?: { joinGate?: boolean }
    ) {
        const socket = new FakeSocket(id, adapter);
        const joinGate = options?.joinGate ? socket.queueJoinGate() : undefined;
        socket.onDisconnect(() => {
            coordinator.handleDisconnect(socket, player.playerId);
        });
        const ready = coordinator.handleConnection(socket, player);
        return { socket, joinGate, ready };
    }

    function assertInvariants(players: AuthenticatedPlayerIdentity[]): void {
        const expectedByChannel = new Map<string, Set<string>>();

        for (const player of players) {
            const room = roomManager.getPlayerRoom(player.playerId);
            const ownership = roomManager.getMemberOwnership(player.playerId);

            if (!room) {
                assert.equal(
                    ownership,
                    null,
                    `Player ${player.playerId} has no room so ownership must be null`
                );
                continue;
            }

            assert.ok(
                ownership,
                `Player ${player.playerId} is in room ${room.roomId} so ownership must exist`
            );
            assert.equal(ownership.roomId, room.roomId);
            assert.equal(roomManager.isOwnedBy(ownership), true);

            const memberPayload = room.players.find(
                (p) => p.playerId === player.playerId
            );
            assert.ok(memberPayload);

            const channel = roomChannel(room.roomId);
            if (!expectedByChannel.has(channel)) {
                expectedByChannel.set(channel, new Set());
            }

            if (memberPayload.connected) {
                const activeSocket = coordinator.getActiveSocket(player.playerId);
                assert.ok(
                    activeSocket,
                    `Connected member ${player.playerId} must have an active socket`
                );
                assert.equal(activeSocket.connected, true);
                assert.equal(
                    ownership.ownerSocketId,
                    activeSocket.id,
                    `Connected member ${player.playerId} must be owned by its active socket`
                );
                assert.equal(
                    coordinator.isCurrentOwner(activeSocket, ownership),
                    true
                );
                expectedByChannel.get(channel)!.add(activeSocket.id);
            }
        }

        // Verify Socket.IO adapter room membership matches RoomManager's
        // connected room members with zero missing or stale zombie sockets.
        const allChannels = new Set([
            ...expectedByChannel.keys(),
            ...adapter.getAllRoomChannels(),
        ]);

        for (const channel of allChannels) {
            const expectedSockets = Array.from(
                expectedByChannel.get(channel) ?? []
            ).sort();
            const actualSockets = adapter.getRoomSockets(channel);
            assert.deepEqual(
                actualSockets,
                expectedSockets,
                `Adapter channel ${channel} mismatch: expected ${JSON.stringify(expectedSockets)}, got ${JSON.stringify(actualSockets)}`
            );
        }
    }

    return {
        adapter,
        scheduler,
        hasher,
        roomManager,
        coordinator,
        roomUpdates,
        deletedRooms,
        connectSocket,
        assertInvariants,
    };
}

describe("RoomSocketCoordinator & RoomManager ownership concurrency", () => {
    it("1. aborts stale room:create cleanly on socket takeover during async password hashing", async () => {
        const h = createHarness();
        const p1 = makePlayer(1);

        const { socket: sockA, ready: readyA } = h.connectSocket("sock-A", p1);
        await readyA;

        const hashGate = h.hasher.queueHashGate();
        const ackA = createAckRecorder<RoomActionAck>();
        const createA = h.coordinator.handleCreateRoom(
            sockA,
            p1,
            { roomName: "Alpha", password: "secret", maxPlayers: 2 },
            ackA.fn
        );

        // Socket B takes over while Socket A is suspended in password hashing.
        const { socket: sockB, ready: readyB } = h.connectSocket("sock-B", p1);
        await readyB;
        assert.equal(sockA.connected, false);

        // Release Socket A's password hash.
        hashGate.resolve();
        await createA;

        const resA = ackA.expectSingle();
        assert.equal(resA.ok, false);
        assert.equal(resA.error, "Stale connection");
        assert.equal(h.roomManager.getRoomCount(), 0);
        assert.equal(h.roomUpdates.length, 0);
        assert.equal(sockA.joinCalls.length, 0);
        h.assertInvariants([p1]);

        // Socket B can now cleanly create the same room.
        const ackB = createAckRecorder<RoomActionAck>();
        await h.coordinator.handleCreateRoom(
            sockB,
            p1,
            { roomName: "Alpha", password: "secret", maxPlayers: 2 },
            ackB.fn
        );
        const resB = ackB.expectSingle();
        assert.equal(resB.ok, true);
        h.assertInvariants([p1]);
    });

    it("2. aborts stale room:join cleanly on socket takeover during async password verification", async () => {
        const h = createHarness();
        const host = makePlayer(1);
        const guest = makePlayer(2);

        const { socket: hostSock, ready: hostReady } = h.connectSocket(
            "host-1",
            host
        );
        await hostReady;
        const hostAck = createAckRecorder<RoomActionAck>();
        await h.coordinator.handleCreateRoom(
            hostSock,
            host,
            { roomName: "Arena", password: "secret", maxPlayers: 2 },
            hostAck.fn
        );
        assert.equal(hostAck.expectSingle().ok, true);
        const updatesBeforeGuest = h.roomUpdates.length;

        const { socket: guestA, ready: guestAReady } = h.connectSocket(
            "guest-A",
            guest
        );
        await guestAReady;

        const verifyGate = h.hasher.queueVerifyGate();
        const ackA = createAckRecorder<RoomActionAck>();
        const joinA = h.coordinator.handleJoinRoom(
            guestA,
            guest,
            { roomName: "Arena", password: "secret" },
            ackA.fn
        );

        // Guest Socket B takes over during verifyPassword.
        const { socket: guestB, ready: guestBReady } = h.connectSocket(
            "guest-B",
            guest
        );
        await guestBReady;

        verifyGate.resolve();
        await joinA;

        const resA = ackA.expectSingle();
        assert.equal(resA.ok, false);
        assert.equal(resA.error, "Stale connection");
        assert.equal(h.roomManager.getPlayerRoom(guest.playerId), null);
        assert.equal(h.roomUpdates.length, updatesBeforeGuest);
        assert.equal(guestA.joinCalls.length, 0);
        h.assertInvariants([host, guest]);

        // Guest Socket B joins cleanly.
        const ackB = createAckRecorder<RoomActionAck>();
        await h.coordinator.handleJoinRoom(
            guestB,
            guest,
            { roomName: "Arena", password: "secret" },
            ackB.fn
        );
        assert.equal(ackB.expectSingle().ok, true);
        h.assertInvariants([host, guest]);
    });

    it("3. handles disconnect during async room:create (both pre-commit hash and post-commit socket.join)", async () => {
        const h = createHarness();
        const p1 = makePlayer(1);

        // 3a. Pre-commit disconnect during hashPassword
        const { socket: sock1, ready: r1 } = h.connectSocket("sock-1", p1);
        await r1;
        const hashGate = h.hasher.queueHashGate();
        const ack1 = createAckRecorder<RoomActionAck>();
        const create1 = h.coordinator.handleCreateRoom(
            sock1,
            p1,
            { roomName: "PreCommit", password: "secret", maxPlayers: 2 },
            ack1.fn
        );

        sock1.disconnect();
        hashGate.resolve();
        await create1;

        assert.deepEqual(ack1.expectSingle(), {
            ok: false,
            error: "Stale connection",
        });
        assert.equal(h.roomManager.getRoomCount(), 0);
        assert.equal(h.scheduler.getActiveTimers().length, 0);
        h.assertInvariants([p1]);

        // 3b. Post-commit disconnect during await socket.join (no Socket B takeover)
        const { socket: sock2, ready: r2 } = h.connectSocket("sock-2", p1);
        await r2;
        const joinGate = sock2.queueJoinGate();
        const ack2 = createAckRecorder<RoomActionAck>();
        const create2 = h.coordinator.handleCreateRoom(
            sock2,
            p1,
            { roomName: "PostCommit", password: "secret", maxPlayers: 2 },
            ack2.fn
        );

        // Wait until createRoom has committed and entered socket.join().
        await Promise.resolve();
        await Promise.resolve();
        assert.equal(h.roomManager.getRoomCount(), 1);
        assert.equal(sock2.joinCalls.length, 1);

        // Plain disconnect of sock2 while sock2.join() is still pending.
        sock2.disconnect();
        joinGate.resolve();
        await create2;

        assert.deepEqual(ack2.expectSingle(), {
            ok: false,
            error: "Stale connection",
        });
        // Unacknowledged room is rolled back cleanly since sock2 remained sole owner.
        assert.equal(h.roomManager.getRoomCount(), 0);
        assert.equal(h.scheduler.getActiveTimers().length, 0);
        assert.equal(sock2.leaveCalls.length, 1);
        h.assertInvariants([p1]);
    });

    it("4. handles disconnect during async room:join (both pre-commit verify and post-commit socket.join)", async () => {
        const h = createHarness();
        const host = makePlayer(1);
        const guest = makePlayer(2);

        const { socket: hostSock, ready: hostReady } = h.connectSocket(
            "host-1",
            host
        );
        await hostReady;
        const hostAck = createAckRecorder<RoomActionAck>();
        await h.coordinator.handleCreateRoom(
            hostSock,
            host,
            { roomName: "JoinDisc", password: "secret", maxPlayers: 2 },
            hostAck.fn
        );
        const createdRoom = expectOkRoom(hostAck);

        // 4a. Pre-commit disconnect during verifyPassword
        const { socket: guest1, ready: r1 } = h.connectSocket("guest-1", guest);
        await r1;
        const verifyGate = h.hasher.queueVerifyGate();
        const ack1 = createAckRecorder<RoomActionAck>();
        const join1 = h.coordinator.handleJoinRoom(
            guest1,
            guest,
            { roomName: "JoinDisc", password: "secret" },
            ack1.fn
        );

        guest1.disconnect();
        verifyGate.resolve();
        await join1;

        assert.deepEqual(ack1.expectSingle(), {
            ok: false,
            error: "Stale connection",
        });
        assert.equal(h.roomManager.getPlayerRoom(guest.playerId), null);
        assert.equal(h.roomManager.getRoomById(createdRoom.roomId)?.players.length, 1);
        h.assertInvariants([host, guest]);

        // 4b. Post-commit disconnect during await socket.join (no Socket B)
        const { socket: guest2, ready: r2 } = h.connectSocket("guest-2", guest);
        await r2;
        const joinGate = guest2.queueJoinGate();
        const ack2 = createAckRecorder<RoomActionAck>();
        const join2 = h.coordinator.handleJoinRoom(
            guest2,
            guest,
            { roomName: "JoinDisc", password: "secret" },
            ack2.fn
        );

        await Promise.resolve();
        await Promise.resolve();
        assert.equal(h.roomManager.getPlayerRoom(guest.playerId)?.roomId, createdRoom.roomId);
        const updatesBeforeDisconnect = h.roomUpdates.length;
        const timersBeforeDisconnect = h.scheduler.timers.length;

        guest2.disconnect();
        // Disconnect handler transitioned guest2 into grace period exactly once.
        assert.equal(h.roomUpdates.length, updatesBeforeDisconnect + 1);
        assert.equal(h.scheduler.timers.length, timersBeforeDisconnect + 1);

        // Resuming join2 must be idempotent: no duplicate disconnect update, no timer reset,
        // and guest2 leaves the adapter channel after late join resolution.
        joinGate.resolve();
        await join2;

        assert.deepEqual(ack2.expectSingle(), {
            ok: false,
            error: "Stale connection",
        });
        assert.equal(
            h.roomUpdates.length,
            updatesBeforeDisconnect + 1,
            "Resuming stale room:join must not emit a duplicate disconnect update"
        );
        assert.equal(
            h.scheduler.timers.length,
            timersBeforeDisconnect + 1,
            "Resuming stale room:join must not restart the grace timer"
        );
        assert.equal(h.scheduler.getActiveTimers().length, 1);
        assert.equal(
            h.roomManager.getPlayerRoom(guest.playerId)?.roomId,
            createdRoom.roomId,
            "Guest membership must be preserved during reconnect grace period"
        );
        assert.equal(guest2.leaveCalls.length, 1);
        h.assertInvariants([host, guest]);
    });

    it("5a. CRITICAL (room:create): Socket A commits -> Socket B takes over -> Socket B disconnects -> Socket A resumes MUST NOT destroy Socket B's room/grace period", async () => {
        const h = createHarness();
        const p1 = makePlayer(1);

        const { socket: sockA, ready: readyA } = h.connectSocket("sock-A", p1);
        await readyA;

        const joinGateA = sockA.queueJoinGate();
        const ackA = createAckRecorder<RoomActionAck>();
        const createA = h.coordinator.handleCreateRoom(
            sockA,
            p1,
            { roomName: "OwnershipGuard", password: "secret", maxPlayers: 2 },
            ackA.fn
        );

        await Promise.resolve();
        await Promise.resolve();
        const ownershipA = h.roomManager.getMemberOwnership(p1.playerId)!;
        assert.ok(ownershipA);
        assert.equal(ownershipA.ownerSocketId, "sock-A");

        // Socket B connects, takes over, and adopts the room.
        const { socket: sockB, ready: readyB } = h.connectSocket("sock-B", p1);
        await readyB;
        const ownershipB = h.roomManager.getMemberOwnership(p1.playerId)!;
        assert.equal(ownershipB.ownerSocketId, "sock-B");
        assert.ok(ownershipB.ownershipToken > ownershipA.ownershipToken);
        assert.equal(h.roomManager.isOwnedBy(ownershipA), false);
        assert.equal(h.roomManager.isOwnedBy(ownershipB), true);

        // Socket B disconnects, entering the 30s reconnect grace period.
        // activeSocketsByPlayerId is now EMPTY for p1.
        const timersBeforeBDisconnect = h.scheduler.timers.length;
        sockB.disconnect();
        assert.equal(h.coordinator.getActiveSocket(p1.playerId), undefined);
        assert.equal(h.scheduler.timers.length, timersBeforeBDisconnect + 1);
        const graceTimerId = h.scheduler.timers[h.scheduler.timers.length - 1].id;
        const updatesAfterBDisconnect = h.roomUpdates.length;

        // Socket A finally resumes from its pending await socketA.join().
        joinGateA.resolve();
        await createA;

        assert.deepEqual(ackA.expectSingle(), {
            ok: false,
            error: "Stale connection",
        });

        // Room and grace period MUST remain intact under Socket B's ownership!
        const roomAfter = h.roomManager.getPlayerRoom(p1.playerId);
        assert.ok(roomAfter, "Stale Socket A MUST NOT delete Socket B's adopted room");
        assert.equal(roomAfter.roomId, ownershipA.roomId);
        assert.equal(roomAfter.players[0].connected, false);
        assert.equal(h.deletedRooms.length, 0);
        assert.equal(h.roomUpdates.length, updatesAfterBDisconnect);
        assert.equal(h.scheduler.getActiveTimers().length, 1);
        assert.equal(h.scheduler.getActiveTimers()[0].id, graceTimerId);
        h.assertInvariants([p1]);

        // Socket C reconnects within the grace period and seamlessly adopts the room.
        const { socket: sockC, ready: readyC } = h.connectSocket("sock-C", p1);
        const restoredC = await readyC;
        assert.equal(restoredC?.room.roomId, ownershipA.roomId);
        assert.equal(h.roomManager.getMemberOwnership(p1.playerId)?.ownerSocketId, sockC.id);
        h.assertInvariants([p1]);
    });

    it("5b. CRITICAL (room:join): Socket A commits -> Socket B takes over -> Socket B disconnects -> Socket A resumes MUST NOT alter Socket B's grace timer or emit updates", async () => {
        const h = createHarness();
        const host = makePlayer(1);
        const guest = makePlayer(2);

        const { socket: hostSock, ready: hostReady } = h.connectSocket("host-1", host);
        await hostReady;
        const hostAck = createAckRecorder<RoomActionAck>();
        await h.coordinator.handleCreateRoom(
            hostSock,
            host,
            { roomName: "JoinOwnership", password: "secret", maxPlayers: 2 },
            hostAck.fn
        );
        const roomId = expectOkRoom(hostAck).roomId;

        const { socket: sockA, ready: readyA } = h.connectSocket("guest-A", guest);
        await readyA;

        const joinGateA = sockA.queueJoinGate();
        const ackA = createAckRecorder<RoomActionAck>();
        const joinA = h.coordinator.handleJoinRoom(
            sockA,
            guest,
            { roomName: "JoinOwnership", password: "secret" },
            ackA.fn
        );

        await Promise.resolve();
        await Promise.resolve();
        const ownershipA = h.roomManager.getMemberOwnership(guest.playerId)!;
        assert.equal(ownershipA.ownerSocketId, "guest-A");

        // Socket B takes over and adopts the joined room, then disconnects.
        const { socket: sockB, ready: readyB } = h.connectSocket("guest-B", guest);
        await readyB;
        sockB.disconnect();

        const timersAfterBDisconnect = h.scheduler.timers.length;
        const updatesAfterBDisconnect = h.roomUpdates.length;

        // Socket A resumes after Socket B disconnected.
        joinGateA.resolve();
        await joinA;

        assert.deepEqual(ackA.expectSingle(), {
            ok: false,
            error: "Stale connection",
        });
        assert.equal(h.roomManager.getPlayerRoom(guest.playerId)?.roomId, roomId);
        assert.equal(h.scheduler.timers.length, timersAfterBDisconnect);
        assert.equal(h.roomUpdates.length, updatesAfterBDisconnect);
        assert.equal(h.adapter.getSocketChannels(sockA.id).length, 0);
        h.assertInvariants([host, guest]);
    });

    it("6 & 7. handles multiple successive socket takeovers while an earlier join remains pending and resolves out of order after newer joins", async () => {
        const h = createHarness();
        const p1 = makePlayer(1);

        const { socket: sockA, ready: readyA } = h.connectSocket("sock-A", p1);
        await readyA;

        // Sock A commits room:create and suspends at socketA.join().
        const joinGateA = sockA.queueJoinGate();
        const ackA = createAckRecorder<RoomActionAck>();
        const createA = h.coordinator.handleCreateRoom(
            sockA,
            p1,
            { roomName: "MultiTakeover", password: "secret", maxPlayers: 2 },
            ackA.fn
        );
        await Promise.resolve();
        await Promise.resolve();
        const roomId = h.roomManager.getPlayerRoom(p1.playerId)!.roomId;

        // Sock B takes over and ALSO suspends at socketB.join().
        const { socket: sockB, joinGate: joinGateB, ready: readyB } =
            h.connectSocket("sock-B", p1, { joinGate: true });

        // Sock C takes over and ALSO suspends at socketC.join().
        const { socket: sockC, joinGate: joinGateC, ready: readyC } =
            h.connectSocket("sock-C", p1, { joinGate: true });

        // Sock D takes over and finishes join FIRST (out-of-order relative to A, B, C).
        const { socket: sockD, ready: readyD } = h.connectSocket("sock-D", p1);
        const restoredD = await readyD;
        assert.equal(restoredD?.room.roomId, roomId);
        assert.deepEqual(h.adapter.getRoomSockets(roomChannel(roomId)), ["sock-D"]);

        // Now resolve old joins AFTER Sock D has already joined!
        joinGateB!.resolve();
        await readyB;
        joinGateC!.resolve();
        await readyC;
        joinGateA.resolve();
        await createA;

        assert.deepEqual(ackA.expectSingle(), {
            ok: false,
            error: "Stale connection",
        });

        // Sock D MUST still be the sole owner and sole socket in the adapter.
        const currentOwner = h.roomManager.getMemberOwnership(p1.playerId)!;
        assert.equal(currentOwner.ownerSocketId, sockD.id);
        assert.deepEqual(h.adapter.getRoomSockets(roomChannel(roomId)), [sockD.id]);
        assert.equal(sockB.leaveCalls.length, 1);
        assert.equal(sockC.leaveCalls.length, 1);
        assert.equal(sockA.leaveCalls.length, 1);
        h.assertInvariants([p1]);
    });

    it("8. guarantees old socket leave/cleanup and stale ownership filters cannot remove newer socket membership", async () => {
        const h = createHarness();
        const p1 = makePlayer(1);

        const { socket: sockA, ready: readyA } = h.connectSocket("sock-A", p1);
        await readyA;

        const ackCreate = createAckRecorder<RoomActionAck>();
        await h.coordinator.handleCreateRoom(
            sockA,
            p1,
            { roomName: "LeaveRace", password: "secret", maxPlayers: 2 },
            ackCreate.fn
        );
        const roomId = expectOkRoom(ackCreate).roomId;
        const ownershipA = h.roomManager.getMemberOwnership(p1.playerId)!;

        // Sock A initiates room:leave and suspends during async socketA.leave().
        const leaveGateA = sockA.queueLeaveGate();
        const ackLeaveA = createAckRecorder<SimpleActionAck>();
        const leaveA = h.coordinator.handleLeaveRoom(sockA, p1, ackLeaveA.fn);

        // Sock B takes over while Sock A is awaiting socketA.leave().
        const { socket: sockB, ready: readyB } = h.connectSocket("sock-B", p1);
        await readyB;
        const ownershipB = h.roomManager.getMemberOwnership(p1.playerId)!;

        // Sock A's leave resolves -> must abort as stale without harming Sock B!
        leaveGateA.resolve();
        await leaveA;

        assert.deepEqual(ackLeaveA.expectSingle(), {
            ok: false,
            error: "Stale connection",
        });

        // Direct ownership invariant test: stale ownershipA cannot leave or disconnect Sock B.
        assert.equal(h.roomManager.isOwnedBy(ownershipA), false);
        assert.equal(h.roomManager.isOwnedBy(ownershipB), true);
        assert.equal(h.roomManager.leaveRoom(p1.playerId, ownershipA), null);
        assert.equal(
            h.roomManager.handlePlayerDisconnect(p1.playerId, ownershipA),
            null
        );
        assert.equal(
            h.roomManager.leaveRoom(p1.playerId, {
                roomId,
                ownerSocketId: sockA.id,
            }),
            null
        );
        assert.equal(
            h.roomManager.leaveRoom(p1.playerId, {
                roomId: "wrong-room-id",
                ownerSocketId: sockB.id,
                ownershipToken: ownershipB.ownershipToken,
            }),
            null
        );

        assert.equal(h.roomManager.getPlayerRoom(p1.playerId)?.roomId, roomId);
        assert.deepEqual(h.adapter.getRoomSockets(roomChannel(roomId)), [sockB.id]);
        h.assertInvariants([p1]);
    });

    it("9. makes disconnect notifications strictly idempotent (single transition, single timer, single update)", async () => {
        const h = createHarness();
        const p1 = makePlayer(1);

        const { socket: sockA, ready: readyA } = h.connectSocket("sock-A", p1);
        await readyA;

        const ack = createAckRecorder<RoomActionAck>();
        await h.coordinator.handleCreateRoom(
            sockA,
            p1,
            { roomName: "IdempotentDisc", password: "secret", maxPlayers: 2 },
            ack.fn
        );
        const ownershipA = h.roomManager.getMemberOwnership(p1.playerId)!;
        const updatesBefore = h.roomUpdates.length;

        // First disconnect transitions connected -> disconnected once.
        sockA.disconnect();
        assert.equal(h.roomUpdates.length, updatesBefore + 1);
        assert.equal(h.scheduler.timers.length, 1);
        const firstTimerId = h.scheduler.timers[0].id;

        // Repeated coordinator and RoomManager disconnect calls are pure no-ops.
        h.coordinator.handleDisconnect(sockA, p1.playerId);
        assert.equal(
            h.roomManager.handlePlayerDisconnect(p1.playerId, ownershipA),
            null
        );
        assert.equal(h.roomManager.handlePlayerDisconnect(p1.playerId), null);

        assert.equal(h.roomUpdates.length, updatesBefore + 1);
        assert.equal(h.scheduler.timers.length, 1);
        assert.equal(h.scheduler.getActiveTimers().length, 1);
        assert.equal(h.scheduler.getActiveTimers()[0].id, firstTimerId);
        h.assertInvariants([p1]);
    });

    it("10 & 11. reconnects during grace period, cancels old grace timer, and ignores stale timer callbacks even if invoked late", async () => {
        const h = createHarness();
        const p1 = makePlayer(1);
        const p2 = makePlayer(2);

        const { socket: sock1, ready: r1 } = h.connectSocket("p1-sock-1", p1);
        await r1;
        const ack1 = createAckRecorder<RoomActionAck>();
        await h.coordinator.handleCreateRoom(
            sock1,
            p1,
            { roomName: "GraceTest", password: "secret", maxPlayers: 2 },
            ack1.fn
        );
        const roomId = expectOkRoom(ack1).roomId;

        const { socket: sock2, ready: r2 } = h.connectSocket("p2-sock-1", p2);
        await r2;
        const ack2 = createAckRecorder<RoomActionAck>();
        await h.coordinator.handleJoinRoom(
            sock2,
            p2,
            { roomName: "GraceTest", password: "secret" },
            ack2.fn
        );
        assert.equal(ack2.expectSingle().ok, true);
        h.roomManager.setReady(p2.playerId, true);

        // p2 disconnects -> grace timer #1 starts
        sock2.disconnect();
        assert.equal(h.scheduler.timers.length, 1);
        const staleTimerId = h.scheduler.timers[0].id;
        assert.equal(h.scheduler.timers[0].cleared, false);
        h.assertInvariants([p1, p2]);

        // p2 reconnects before grace expires -> timer #1 cleared, ownership transferred
        const { socket: sock2b, ready: r2b } = h.connectSocket("p2-sock-2", p2);
        const restored = await r2b;
        assert.equal(restored?.room.roomId, roomId);
        assert.equal(h.scheduler.timers[0].cleared, true);
        assert.equal(h.scheduler.getActiveTimers().length, 0);

        const p2State = restored!.room.players.find((p) => p.playerId === p2.playerId)!;
        assert.equal(p2State.connected, true);
        assert.equal(p2State.isReady, true);
        assert.equal(p2State.team, "BLUE");

        // Even if the old grace timer callback were forcibly invoked late (belt-and-suspenders
        // ownershipToken guard), p2 MUST NOT be removed!
        h.scheduler.forceInvokeCallback(staleTimerId);
        assert.equal(h.roomManager.getPlayerRoom(p2.playerId)?.roomId, roomId);
        h.assertInvariants([p1, p2]);

        // Even if p2 disconnects AGAIN (token 3) and timer #1 (token 2) fires late,
        // timer #1 MUST NOT expire p2's new grace period!
        sock2b.disconnect();
        assert.equal(h.scheduler.timers.length, 2);
        h.scheduler.forceInvokeCallback(staleTimerId);
        assert.equal(
            h.roomManager.getPlayerRoom(p2.playerId)?.roomId,
            roomId,
            "Stale grace timer from an earlier ownership token must not expire a newer disconnect"
        );
        h.assertInvariants([p1, p2]);

        // Firing the CURRENT grace timer #2 genuinely expires p2.
        h.scheduler.fireTimer(h.scheduler.timers[1].id);
        assert.equal(h.roomManager.getPlayerRoom(p2.playerId), null);
        assert.equal(h.roomManager.getRoomById(roomId)?.players.length, 1);
        h.assertInvariants([p1, p2]);
    });

    it("12 & 13. reassigns host and deletes empty room cleanly on genuine departure and grace expiry", async () => {
        const h = createHarness();
        const p1 = makePlayer(1);
        const p2 = makePlayer(2);

        const { socket: s1, ready: r1 } = h.connectSocket("s1", p1);
        await r1;
        const createAck = createAckRecorder<RoomActionAck>();
        await h.coordinator.handleCreateRoom(
            s1,
            p1,
            { roomName: "HostTransfer", password: "secret", maxPlayers: 2 },
            createAck.fn
        );
        const roomId = expectOkRoom(createAck).roomId;

        const { socket: s2, ready: r2 } = h.connectSocket("s2", p2);
        await r2;
        const joinAck = createAckRecorder<RoomActionAck>();
        await h.coordinator.handleJoinRoom(
            s2,
            p2,
            { roomName: "HostTransfer", password: "secret" },
            joinAck.fn
        );
        assert.equal(joinAck.expectSingle().ok, true);
        h.assertInvariants([p1, p2]);

        // Host p1 genuinely leaves -> p2 becomes host immediately.
        const leaveAck1 = createAckRecorder<SimpleActionAck>();
        await h.coordinator.handleLeaveRoom(s1, p1, leaveAck1.fn);
        assert.deepEqual(leaveAck1.expectSingle(), { ok: true });
        assert.equal(h.roomManager.getPlayerRoom(p1.playerId), null);
        assert.equal(h.roomManager.getRoomById(roomId)?.hostPlayerId, p2.playerId);
        h.assertInvariants([p1, p2]);

        // Final member p2 genuinely leaves -> room deleted, adapter cleared.
        const leaveAck2 = createAckRecorder<SimpleActionAck>();
        await h.coordinator.handleLeaveRoom(s2, p2, leaveAck2.fn);
        assert.deepEqual(leaveAck2.expectSingle(), { ok: true });
        assert.equal(h.roomManager.getRoomCount(), 0);
        assert.deepEqual(h.deletedRooms, [roomId]);
        h.assertInvariants([p1, p2]);
    });

    it("14. enforces room capacity deterministically under concurrent attempts for the final slot", async () => {
        const h = createHarness();
        const p1 = makePlayer(1);
        const p2 = makePlayer(2);
        const p3 = makePlayer(3);

        const { socket: s1, ready: r1 } = h.connectSocket("s1", p1);
        await r1;
        const ack1 = createAckRecorder<RoomActionAck>();
        await h.coordinator.handleCreateRoom(
            s1,
            p1,
            { roomName: "FinalSlot", password: "secret", maxPlayers: 2 },
            ack1.fn
        );
        const roomId = expectOkRoom(ack1).roomId;

        const { socket: s2, ready: r2 } = h.connectSocket("s2", p2);
        await r2;
        const { socket: s3, ready: r3 } = h.connectSocket("s3", p3);
        await r3;

        // Pause both password verifications at explicit barriers.
        const gate2 = h.hasher.queueVerifyGate();
        const gate3 = h.hasher.queueVerifyGate();

        const ack2 = createAckRecorder<RoomActionAck>();
        const ack3 = createAckRecorder<RoomActionAck>();

        const join2 = h.coordinator.handleJoinRoom(
            s2,
            p2,
            { roomName: "FinalSlot", password: "secret" },
            ack2.fn
        );
        const join3 = h.coordinator.handleJoinRoom(
            s3,
            p3,
            { roomName: "FinalSlot", password: "secret" },
            ack3.fn
        );

        // Release both simultaneously.
        gate2.resolve();
        gate3.resolve();
        await Promise.all([join2, join3]);

        const res2 = ack2.expectSingle();
        const res3 = ack3.expectSingle();
        const successes = [res2, res3].filter((r) => r.ok);
        const failures = [res2, res3].filter(
            (r): r is { ok: false; error: string } => !r.ok
        );

        assert.equal(successes.length, 1);
        assert.equal(failures.length, 1);
        assert.equal(failures[0].error, "Room is full");
        assert.equal(h.roomManager.getRoomById(roomId)?.players.length, 2);
        h.assertInvariants([p1, p2, p3]);
    });

    it("rolls back committed membership cleanly when adapter socket.join() rejects while socket is still connected", async () => {
        const h = createHarness();
        const host = makePlayer(1);
        const guest = makePlayer(2);

        // Create fails at adapter join -> room rolled back, ACK fails once.
        const { socket: hostSock, ready: hr } = h.connectSocket("host-1", host);
        await hr;
        hostSock.failNextJoin(new Error("Adapter unavailable"));
        const failCreateAck = createAckRecorder<RoomActionAck>();
        await h.coordinator.handleCreateRoom(
            hostSock,
            host,
            { roomName: "AdapterFail", password: "secret", maxPlayers: 2 },
            failCreateAck.fn
        );
        assert.deepEqual(failCreateAck.expectSingle(), {
            ok: false,
            error: "Adapter unavailable",
        });
        assert.equal(h.roomManager.getRoomCount(), 0);
        h.assertInvariants([host]);

        // Create succeeds cleanly on retry.
        const okCreateAck = createAckRecorder<RoomActionAck>();
        await h.coordinator.handleCreateRoom(
            hostSock,
            host,
            { roomName: "AdapterFail", password: "secret", maxPlayers: 2 },
            okCreateAck.fn
        );
        assert.equal(okCreateAck.expectSingle().ok, true);

        // Guest join fails at adapter join -> guest rolled back so slot is NOT leaked.
        const { socket: guestSock, ready: gr } = h.connectSocket("guest-1", guest);
        await gr;
        guestSock.failNextJoin(new Error("Adapter timeout"));
        const failJoinAck = createAckRecorder<RoomActionAck>();
        await h.coordinator.handleJoinRoom(
            guestSock,
            guest,
            { roomName: "AdapterFail", password: "secret" },
            failJoinAck.fn
        );
        assert.deepEqual(failJoinAck.expectSingle(), {
            ok: false,
            error: "Adapter timeout",
        });
        assert.equal(h.roomManager.getPlayerRoom(guest.playerId), null);
        h.assertInvariants([host, guest]);
    });

    it("15. delivers exactly one ACK for every invalid, stale, or failing room:create, room:join, and room:leave request", async () => {
        const h = createHarness();
        const p1 = makePlayer(1);

        const { socket: sock1, ready: r1 } = h.connectSocket("s1", p1);
        await r1;

        const badCreateAck = createAckRecorder<RoomActionAck>();
        await h.coordinator.handleCreateRoom(sock1, p1, null, badCreateAck.fn);
        assert.equal(badCreateAck.expectSingle().ok, false);

        const badJoinAck = createAckRecorder<RoomActionAck>();
        await h.coordinator.handleJoinRoom(sock1, p1, null, badJoinAck.fn);
        assert.equal(badJoinAck.expectSingle().ok, false);

        const missingRoomAck = createAckRecorder<RoomActionAck>();
        await h.coordinator.handleJoinRoom(
            sock1,
            p1,
            { roomName: "Nope", password: "secret" },
            missingRoomAck.fn
        );
        assert.equal(missingRoomAck.expectSingle().ok, false);

        // Supersede sock1 -> every request from stale sock1 gets exactly one Stale connection ACK.
        const { ready: r2 } = h.connectSocket("s2", p1);
        await r2;

        const staleCreate = createAckRecorder<RoomActionAck>();
        await h.coordinator.handleCreateRoom(
            sock1,
            p1,
            { roomName: "StaleRoom", password: "secret", maxPlayers: 2 },
            staleCreate.fn
        );
        assert.deepEqual(staleCreate.expectSingle(), {
            ok: false,
            error: "Stale connection",
        });

        const staleJoin = createAckRecorder<RoomActionAck>();
        await h.coordinator.handleJoinRoom(
            sock1,
            p1,
            { roomName: "StaleRoom", password: "secret" },
            staleJoin.fn
        );
        assert.deepEqual(staleJoin.expectSingle(), {
            ok: false,
            error: "Stale connection",
        });

        const staleLeave = createAckRecorder<SimpleActionAck>();
        await h.coordinator.handleLeaveRoom(sock1, p1, staleLeave.fn);
        assert.deepEqual(staleLeave.expectSingle(), {
            ok: false,
            error: "Stale connection",
        });

        h.assertInvariants([p1]);
    });

    it("handles same-socket room:leave racing with an in-flight post-commit room:create socket.join()", async () => {
        const h = createHarness();
        const p1 = makePlayer(1);

        const { socket: sockA, ready: rA } = h.connectSocket("sock-A", p1);
        await rA;

        const joinGate = sockA.queueJoinGate();
        const createAck = createAckRecorder<RoomActionAck>();
        const createPromise = h.coordinator.handleCreateRoom(
            sockA,
            p1,
            { roomName: "SameSocketLeave", password: "secret", maxPlayers: 2 },
            createAck.fn
        );

        await Promise.resolve();
        await Promise.resolve();
        assert.equal(h.roomManager.getRoomCount(), 1);

        // Same socket explicitly leaves while its own socket.join() is still pending.
        const leaveAck = createAckRecorder<SimpleActionAck>();
        await h.coordinator.handleLeaveRoom(sockA, p1, leaveAck.fn);
        assert.deepEqual(leaveAck.expectSingle(), { ok: true });
        assert.equal(h.roomManager.getRoomCount(), 0);

        // Now the earlier socket.join() resolves -> isOwnedBy() is false -> leaves adapter!
        joinGate.resolve();
        await createPromise;

        assert.deepEqual(createAck.expectSingle(), {
            ok: false,
            error: "Stale connection",
        });
        assert.equal(h.roomManager.getRoomCount(), 0);
        assert.equal(h.adapter.getAllRoomChannels().length, 0);
        h.assertInvariants([p1]);
    });

    it("handles multiple successive takeovers during pending room:join, best-effort leave error resilience, and grace-expiry host reassignment + room deletion", async () => {
        const h = createHarness();
        const host = makePlayer(1);
        const guest = makePlayer(2);

        const { socket: hostSock, ready: hr } = h.connectSocket("host-1", host);
        await hr;
        const createAck = createAckRecorder<RoomActionAck>();
        await h.coordinator.handleCreateRoom(
            hostSock,
            host,
            { roomName: "JoinChain", password: "secret", maxPlayers: 2 },
            createAck.fn
        );
        const roomId = expectOkRoom(createAck).roomId;

        // Guest Sock A commits room:join and pauses at socketA.join(); also inject a
        // failure on its cleanup leave() to verify best-effort cleanup still ACKs once.
        const { socket: gA, ready: rA } = h.connectSocket("g-A", guest);
        await rA;
        const joinGateA = gA.queueJoinGate();
        gA.failNextLeave(new Error("Adapter leave error"));
        const ackA = createAckRecorder<RoomActionAck>();
        const joinA = h.coordinator.handleJoinRoom(
            gA,
            guest,
            { roomName: "JoinChain", password: "secret" },
            ackA.fn
        );

        await Promise.resolve();
        await Promise.resolve();

        // Sock B takes over (gated), then Sock C takes over and joins FIRST.
        const { socket: gB, joinGate: joinGateB, ready: rB } = h.connectSocket(
            "g-B",
            guest,
            { joinGate: true }
        );
        const { socket: gC, ready: rC } = h.connectSocket("g-C", guest);
        const restoredC = await rC;
        assert.equal(restoredC?.room.roomId, roomId);

        // Old joins resolve out of order AFTER Sock C joined.
        joinGateB!.resolve();
        await rB;
        joinGateA.resolve();
        await joinA;

        assert.deepEqual(ackA.expectSingle(), {
            ok: false,
            error: "Stale connection",
        });
        assert.equal(gB.leaveCalls.length, 1);
        assert.equal(gA.leaveCalls.length, 1);
        assert.equal(
            h.roomManager.getMemberOwnership(guest.playerId)?.ownerSocketId,
            gC.id
        );
        // Clean up gA's residual entry from the simulated failed leave so we can
        // verify RoomManager and remaining sockets cleanly, after confirming gC
        // was untouched.
        assert.equal(
            h.adapter.getRoomSockets(roomChannel(roomId)).includes(gC.id),
            true
        );
        h.adapter.removeSocketFromAllRooms(gA.id);
        h.assertInvariants([host, guest]);

        // Host disconnects and grace timer expires -> host reassigned to connected guest (gC).
        hostSock.disconnect();
        assert.equal(h.scheduler.getActiveTimers().length, 1);
        h.scheduler.fireAllActive();
        assert.equal(h.roomManager.getRoomById(roomId)?.hostPlayerId, guest.playerId);
        h.assertInvariants([host, guest]);

        // Final remaining member disconnects and grace timer expires -> room deleted.
        gC.disconnect();
        assert.equal(h.scheduler.getActiveTimers().length, 1);
        h.scheduler.fireAllActive();
        assert.equal(h.roomManager.getRoomCount(), 0);
        assert.deepEqual(h.deletedRooms, [roomId]);
        h.assertInvariants([host, guest]);
    });
});

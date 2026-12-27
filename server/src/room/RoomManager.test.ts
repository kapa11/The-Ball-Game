import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { RoomManager } from "./RoomManager.ts";
import type { AuthenticatedPlayerIdentity } from "../match/MatchManager.ts";

function makePlayer(index: number): AuthenticatedPlayerIdentity {
    return {
        playerId: `00000000-0000-4000-8000-00000000000${index}`,
        userId: `11111111-1111-4111-8111-11111111111${index}`,
        username: `player_${index}`,
        displayName: `Player ${index}`,
    };
}

describe("RoomManager", () => {
    it("creates a private room and assigns the creator as host on RED", async () => {
        const manager = new RoomManager();
        const host = makePlayer(1);

        const room = await manager.createRoom(host, {
            roomName: "Champions Arena",
            password: "secret",
            maxPlayers: 4,
        });

        assert.equal(room.name, "Champions Arena");
        assert.equal(room.maxPlayers, 4);
        assert.equal(room.hostPlayerId, host.playerId);
        assert.equal(room.status, "LOBBY");
        assert.equal(room.matchId, null);
        assert.equal(room.players.length, 1);
        assert.equal(room.players[0].playerId, host.playerId);
        assert.equal(room.players[0].team, "RED");
        assert.equal(room.players[0].isHost, true);
        assert.equal(room.players[0].isReady, false);

        // Duplicate room name (case-insensitive) is rejected
        await assert.rejects(
            () =>
                manager.createRoom(makePlayer(2), {
                    roomName: "champions arena",
                    password: "other",
                    maxPlayers: 2,
                }),
            /already exists/
        );
    });

    it("limits wrong room passwords per player, also when sent all at once", async () => {
        const manager = new RoomManager();
        const guesser = makePlayer(2);
        const access = { roomName: "Guess Me", password: "right" };
        await manager.createRoom(makePlayer(1), { ...access, maxPlayers: 4 });

        const guesses = await Promise.allSettled(
            Array.from({ length: 30 }, () =>
                manager.joinRoom(guesser, { ...access, password: "wrong" })
            )
        );
        const refused = guesses.filter(
            (g) => g.status === "rejected" && /Too many/.test(String(g.reason))
        );
        assert.equal(refused.length, 20);
        await assert.rejects(() => manager.joinRoom(guesser, access), /Too many/);

        // Other players are not affected.
        const room = await manager.joinRoom(makePlayer(3), access);
        assert.equal(room.players.length, 2);
    });

    it("joins by room name and password, and rejects wrong password, nonexistent room, duplicate join, and full room", async () => {
        const manager = new RoomManager();
        const p1 = makePlayer(1);
        const p2 = makePlayer(2);
        const p3 = makePlayer(3);

        await manager.createRoom(p1, {
            roomName: "Friday Night 1v1",
            password: "pass123",
            maxPlayers: 2,
        });

        // Nonexistent room
        await assert.rejects(
            () =>
                manager.joinRoom(p2, {
                    roomName: "Unknown Room",
                    password: "pass123",
                }),
            /Room not found/
        );

        // Incorrect password
        await assert.rejects(
            () =>
                manager.joinRoom(p2, {
                    roomName: "Friday Night 1v1",
                    password: "wrong",
                }),
            /Incorrect room password/
        );

        // Successful join (case-insensitive name)
        const joined = await manager.joinRoom(p2, {
            roomName: "friday night 1v1",
            password: "pass123",
        });
        assert.equal(joined.players.length, 2);
        assert.equal(
            joined.players.find((p) => p.playerId === p2.playerId)?.team,
            "BLUE"
        );

        // Duplicate join while already connected
        await assert.rejects(
            () =>
                manager.joinRoom(p2, {
                    roomName: "Friday Night 1v1",
                    password: "pass123",
                }),
            /already in this room/
        );

        // Full room
        await assert.rejects(
            () =>
                manager.joinRoom(p3, {
                    roomName: "Friday Night 1v1",
                    password: "pass123",
                }),
            /Room is full/
        );
    });

    it("synchronizes ready state and team switching with capacity limits", async () => {
        const updates: number[] = [];
        const manager = new RoomManager({
            hooks: {
                onRoomUpdated: (state) => {
                    updates.push(state.players.filter((p) => p.isReady).length);
                },
            },
        });

        const p1 = makePlayer(1);
        const p2 = makePlayer(2);

        await manager.createRoom(p1, {
            roomName: "Tactics Room",
            password: "abc",
            maxPlayers: 4,
        });
        await manager.joinRoom(p2, { roomName: "Tactics Room", password: "abc" });

        // Ready state sync
        const afterP1Ready = manager.setReady(p1.playerId, true);
        assert.equal(
            afterP1Ready.players.find((p) => p.playerId === p1.playerId)?.isReady,
            true
        );

        // Switch p2 from BLUE to RED (allowed since maxPerTeam = 2)
        const afterSwitch = manager.switchTeam(p2.playerId, "RED");
        assert.equal(
            afterSwitch.players.find((p) => p.playerId === p2.playerId)?.team,
            "RED"
        );

        // p3 joins -> BLUE; p3 trying to switch to RED fails (RED is full 2/2)
        const p3 = makePlayer(3);
        await manager.joinRoom(p3, { roomName: "Tactics Room", password: "abc" });
        assert.throws(
            () => manager.switchTeam(p3.playerId, "RED"),
            /RED team is full/
        );

        assert.ok(updates.length >= 4);
    });

    it("enforces host-only start, all-ready check, and valid RED/BLUE team assignments", async () => {
        const manager = new RoomManager();
        const p1 = makePlayer(1);
        const p2 = makePlayer(2);

        const room = await manager.createRoom(p1, {
            roomName: "Kickoff Check",
            password: "pass",
            maxPlayers: 4,
        });

        // Cannot start with only 1 player
        manager.setReady(p1.playerId, true);
        assert.throws(
            () => manager.prepareMatchStart(p1.playerId),
            /At least 2 players/
        );

        await manager.joinRoom(p2, { roomName: "Kickoff Check", password: "pass" });

        // Non-host cannot start
        assert.throws(
            () => manager.prepareMatchStart(p2.playerId),
            /Only the room host/
        );

        // Host cannot start until p2 is ready
        assert.throws(
            () => manager.prepareMatchStart(p1.playerId),
            /All players must be ready/
        );

        manager.setReady(p2.playerId, true);

        // Put both on RED -> cannot start without both teams represented
        manager.switchTeam(p2.playerId, "RED");
        assert.throws(
            () => manager.prepareMatchStart(p1.playerId),
            /Both RED and BLUE teams/
        );

        // Switch p2 back to BLUE -> start succeeds
        manager.switchTeam(p2.playerId, "BLUE");
        const prepared = manager.prepareMatchStart(p1.playerId);
        assert.equal(prepared.roomId, room.roomId);
        assert.equal(prepared.participants.length, 2);

        const inMatch = manager.markMatchStarted(room.roomId, "match-uuid-1");
        assert.equal(inMatch.status, "IN_MATCH");
        assert.equal(inMatch.matchId, "match-uuid-1");

        // Cannot start again while IN_MATCH
        assert.throws(
            () => manager.prepareMatchStart(p1.playerId),
            /Match has already started/
        );
    });

    it("preserves room membership, team, and ready state during disconnect grace window and removes after expiry", async () => {
        let deletedRoomId: string | null = null;
        const manager = new RoomManager({
            reconnectGraceMs: 60,
            hooks: {
                onRoomDeleted: (id) => {
                    deletedRoomId = id;
                },
            },
        });

        const p1 = makePlayer(1);
        const p2 = makePlayer(2);

        const created = await manager.createRoom(p1, {
            roomName: "Reconnect Room",
            password: "pass",
            maxPlayers: 4,
        });
        await manager.joinRoom(p2, { roomName: "Reconnect Room", password: "pass" });
        manager.setReady(p2.playerId, true);

        // Disconnect p2 -> still in room, marked disconnected
        const afterDisconnect = manager.handlePlayerDisconnect(p2.playerId);
        assert.ok(afterDisconnect !== null);
        const p2Disc = afterDisconnect.players.find(
            (p) => p.playerId === p2.playerId
        );
        assert.equal(p2Disc?.connected, false);
        assert.equal(p2Disc?.team, "BLUE");
        assert.equal(p2Disc?.isReady, true);

        // Reconnect p2 before grace expires -> team and ready state preserved
        const afterReconnect = manager.handlePlayerReconnect(p2);
        assert.ok(afterReconnect !== null);
        const p2Rec = afterReconnect.players.find(
            (p) => p.playerId === p2.playerId
        );
        assert.equal(p2Rec?.connected, true);
        assert.equal(p2Rec?.team, "BLUE");
        assert.equal(p2Rec?.isReady, true);

        // Disconnect both and let grace window expire -> room deleted
        manager.handlePlayerDisconnect(p1.playerId);
        manager.handlePlayerDisconnect(p2.playerId);

        await new Promise((resolve) => setTimeout(resolve, 100));

        assert.equal(deletedRoomId, created.roomId);
        assert.equal(manager.getRoomCount(), 0);
        manager.shutdown();
    });

    it("supports multiple independent rooms and prevents players from joining multiple rooms", async () => {
        const manager = new RoomManager();
        const p1 = makePlayer(1);
        const p2 = makePlayer(2);
        const p3 = makePlayer(3);

        const roomA = await manager.createRoom(p1, {
            roomName: "Room Alpha",
            password: "aaa",
            maxPlayers: 2,
        });
        const roomB = await manager.createRoom(p2, {
            roomName: "Room Beta",
            password: "bbb",
            maxPlayers: 2,
        });

        assert.equal(manager.getRoomCount(), 2);
        assert.notEqual(roomA.roomId, roomB.roomId);

        // p1 cannot join Room Beta while in Room Alpha
        await assert.rejects(
            () =>
                manager.joinRoom(p1, {
                    roomName: "Room Beta",
                    password: "bbb",
                }),
            /already in another room/
        );

        // p1 cannot create a second room while in Room Alpha
        await assert.rejects(
            () =>
                manager.createRoom(p1, {
                    roomName: "Room Gamma",
                    password: "ccc",
                    maxPlayers: 2,
                }),
            /already in an active room/
        );

        // p3 joins Room Beta independently of Room Alpha
        const joinedB = await manager.joinRoom(p3, {
            roomName: "Room Beta",
            password: "bbb",
        });
        assert.equal(joinedB.players.length, 2);
        assert.equal(manager.getRoomById(roomA.roomId)?.players.length, 1);
    });

    it("handles voluntary lobby departure immediately without grace period, reassigns host, deletes empty room, and is idempotent", async () => {
        const updatedStates: number[] = [];
        const deletedRooms: string[] = [];
        const manager = new RoomManager({
            reconnectGraceMs: 30_000,
            hooks: {
                onRoomUpdated: (state) => {
                    updatedStates.push(state.players.length);
                },
                onRoomDeleted: (roomId) => {
                    deletedRooms.push(roomId);
                },
            },
        });

        const p1 = makePlayer(1);
        const p2 = makePlayer(2);

        const room = await manager.createRoom(p1, {
            roomName: "Departure Test",
            password: "pass",
            maxPlayers: 4,
        });
        await manager.joinRoom(p2, { roomName: "Departure Test", password: "pass" });

        // Host voluntarily leaves -> immediately removed, host transferred to p2
        const leaveHost = manager.leaveRoom(p1.playerId);
        assert.ok(leaveHost !== null);
        assert.equal(leaveHost.roomId, room.roomId);
        assert.ok(leaveHost.remainingRoom !== null);
        assert.equal(leaveHost.remainingRoom.players.length, 1);
        assert.equal(leaveHost.remainingRoom.hostPlayerId, p2.playerId);
        assert.equal(manager.getPlayerRoom(p1.playerId), null);

        // Repeated leaveRoom is a safe no-op
        assert.equal(manager.leaveRoom(p1.playerId), null);

        // Last player leaves -> room deleted immediately
        const leaveLast = manager.leaveRoom(p2.playerId);
        assert.ok(leaveLast !== null);
        assert.equal(leaveLast.remainingRoom, null);
        assert.equal(manager.getRoomCount(), 0);
        assert.deepEqual(deletedRooms, [room.roomId]);
        assert.ok(updatedStates.length >= 3);

        manager.shutdown();
    });

    it("handles voluntary departure during an active IN_MATCH room and abandons when empty", async () => {
        const { MatchManager } = await import("../match/MatchManager.ts");
        const roomManager = new RoomManager({ reconnectGraceMs: 30_000 });
        const matchManager = new MatchManager({
            minPlayersToStart: 2,
            autoTick: false,
        });

        const p1 = makePlayer(1);
        const p2 = makePlayer(2);

        const room = await roomManager.createRoom(p1, {
            roomName: "Active Match Leave",
            password: "pass",
            maxPlayers: 2,
        });
        await roomManager.joinRoom(p2, { roomName: "Active Match Leave", password: "pass" });
        roomManager.setReady(p1.playerId, true);
        roomManager.setReady(p2.playerId, true);

        const prepared = roomManager.prepareMatchStart(p1.playerId);
        const match = matchManager.createMatch();
        for (const participant of prepared.participants) {
            matchManager.addPlayer(match.matchId, participant, participant.team);
        }
        roomManager.markMatchStarted(room.roomId, match.matchId);
        matchManager.startMatch(match.matchId);

        // p1 voluntarily leaves during active match -> immediately removed from room & match
        const res1 = roomManager.leaveRoom(p1.playerId);
        matchManager.removePlayer(p1.playerId);
        assert.equal(res1?.remainingRoom?.hostPlayerId, p2.playerId);
        assert.equal(roomManager.getPlayerRoom(p1.playerId), null);
        assert.equal(matchManager.getPlayerMatchId(p1.playerId), null);
        assert.equal(matchManager.getMatchSummary(match.matchId)?.status, "PLAYING");

        // p2 voluntarily leaves -> room deleted & match abandoned
        const res2 = roomManager.leaveRoom(p2.playerId);
        matchManager.removePlayer(p2.playerId);
        assert.equal(res2?.remainingRoom, null);
        assert.equal(roomManager.getRoomCount(), 0);
        assert.equal(matchManager.getActiveMatchCount(), 0);
        assert.equal(
            matchManager.getFinishedMatch(match.matchId)?.status,
            "ABANDONED"
        );

        roomManager.shutdown();
        matchManager.shutdown();
    });

    it("hashes room passwords asynchronously without blocking the event loop and guards concurrent creation races", async () => {
        const manager = new RoomManager();
        const p1 = makePlayer(1);
        const p2 = makePlayer(2);
        const p3 = makePlayer(3);

        // Verify event-loop timer callback runs before async scrypt completes
        let timerFiredBeforeHashDone = false;
        let hashDone = false;
        const timerPromise = new Promise<void>((resolve) => {
            setImmediate(() => {
                if (!hashDone) {
                    timerFiredBeforeHashDone = true;
                }
                resolve();
            });
        });

        const createPromise = manager
            .createRoom(p1, {
                roomName: "Async Hash Room",
                password: "strong-password",
                maxPlayers: 4,
            })
            .then((room) => {
                hashDone = true;
                return room;
            });

        const [room] = await Promise.all([createPromise, timerPromise]);
        assert.equal(timerFiredBeforeHashDone, true);
        assert.equal(room.name, "Async Hash Room");

        // Concurrent duplicate room creation race: exactly one succeeds and one rejects
        const raceResults = await Promise.allSettled([
            manager.createRoom(p2, {
                roomName: "Race Arena",
                password: "pass",
                maxPlayers: 2,
            }),
            manager.createRoom(p3, {
                roomName: "race arena",
                password: "pass",
                maxPlayers: 2,
            }),
        ]);

        const fulfilled = raceResults.filter((r) => r.status === "fulfilled");
        const rejected = raceResults.filter((r) => r.status === "rejected");
        assert.equal(fulfilled.length, 1);
        assert.equal(rejected.length, 1);
        assert.match(String(rejected[0].reason), /already exists/);

        // Concurrent join race for the last remaining slot of a 2-player room
        const p4 = makePlayer(4);
        const p5 = makePlayer(5);
        const p6 = makePlayer(6);
        await manager.createRoom(p4, {
            roomName: "Capacity Race",
            password: "pass",
            maxPlayers: 2,
        });
        const joinRace = await Promise.allSettled([
            manager.joinRoom(p5, { roomName: "Capacity Race", password: "pass" }),
            manager.joinRoom(p6, { roomName: "Capacity Race", password: "pass" }),
        ]);
        const joinFulfilled = joinRace.filter((r) => r.status === "fulfilled");
        const joinRejected = joinRace.filter((r) => r.status === "rejected");
        assert.equal(joinFulfilled.length, 1);
        assert.equal(joinRejected.length, 1);
        assert.match(String(joinRejected[0].reason), /Room is full/);

        manager.shutdown();
    });

    it("aborts stale createRoom and joinRoom requests on socket takeover or disconnect without phantom memberships or harming newer sockets", async () => {
        const roomUpdates: Array<{ roomId: string; playerCount: number }> = [];
        const manager = new RoomManager({
            hooks: {
                onRoomUpdated: (room) => {
                    roomUpdates.push({
                        roomId: room.roomId,
                        playerCount: room.players.length,
                    });
                },
            },
        });

        const host = makePlayer(1);
        const guest = makePlayer(2);
        const third = makePlayer(3);

        // Track active socket IDs just like server/src/index.ts
        const activeSocketsByPlayerId = new Map<string, string>();

        // 1. Socket takeover while createRoom is hashing
        const sock1 = { id: "sock-1", connected: true };
        activeSocketsByPlayerId.set(host.playerId, sock1.id);

        const staleCreatePromise = manager.createRoom(
            host,
            {
                roomName: "Takeover Create Room",
                password: "secret",
                maxPlayers: 2,
            },
            {
                shouldCommit: () =>
                    sock1.connected &&
                    activeSocketsByPlayerId.get(host.playerId) === sock1.id,
            }
        );

        // Simulate socket2 taking over before async scrypt finishes
        const sock2 = { id: "sock-2", connected: true };
        activeSocketsByPlayerId.set(host.playerId, sock2.id);
        sock1.connected = false;

        await assert.rejects(() => staleCreatePromise, /Stale connection/);
        assert.equal(manager.getRoomCount(), 0, "Stale createRoom must not create a zombie room");
        assert.equal(manager.getPlayerRoom(host.playerId), null);
        assert.equal(roomUpdates.length, 0, "Stale createRoom must not fire onRoomUpdated");

        // Newer socket2 can now cleanly create the room
        const hostRoom = await manager.createRoom(
            host,
            {
                roomName: "Takeover Create Room",
                password: "secret",
                maxPlayers: 2,
            },
            {
                shouldCommit: () =>
                    sock2.connected &&
                    activeSocketsByPlayerId.get(host.playerId) === sock2.id,
            }
        );
        assert.equal(manager.getRoomCount(), 1);
        const updatesAfterCreate = roomUpdates.length;

        // 2. Disconnect while joinRoom is verifying password -> no phantom membership or locked slot
        const guestSock1 = { id: "guest-sock-1", connected: true };
        activeSocketsByPlayerId.set(guest.playerId, guestSock1.id);

        const disconnectJoinPromise = manager.joinRoom(
            guest,
            { roomName: "Takeover Create Room", password: "secret" },
            {
                shouldCommit: () =>
                    guestSock1.connected &&
                    activeSocketsByPlayerId.get(guest.playerId) ===
                        guestSock1.id,
            }
        );

        // Guest disconnects mid-hash
        guestSock1.connected = false;
        activeSocketsByPlayerId.delete(guest.playerId);

        await assert.rejects(() => disconnectJoinPromise, /Stale connection/);
        assert.equal(manager.getPlayerRoom(guest.playerId), null);
        assert.equal(
            manager.getRoomById(hostRoom.roomId)?.players.length,
            1,
            "Disconnected joinRoom must not lock a room slot"
        );
        assert.equal(
            roomUpdates.length,
            updatesAfterCreate,
            "Disconnected joinRoom must not emit phantom onRoomUpdated"
        );

        // 3. Socket takeover while joinRoom is verifying password -> newer socket joins a different room safely
        const guestSock2 = { id: "guest-sock-2", connected: true };
        activeSocketsByPlayerId.set(guest.playerId, guestSock2.id);

        const takeoverJoinPromise = manager.joinRoom(
            guest,
            { roomName: "Takeover Create Room", password: "secret" },
            {
                shouldCommit: () =>
                    guestSock2.connected &&
                    activeSocketsByPlayerId.get(guest.playerId) ===
                        guestSock2.id,
            }
        );

        // Newer socket3 takes over mid-hash and creates its own room
        const guestSock3 = { id: "guest-sock-3", connected: true };
        activeSocketsByPlayerId.set(guest.playerId, guestSock3.id);
        guestSock2.connected = false;

        await assert.rejects(() => takeoverJoinPromise, /Stale connection/);
        assert.equal(manager.getPlayerRoom(guest.playerId), null);
        assert.equal(manager.getRoomById(hostRoom.roomId)?.players.length, 1);

        // Newer socket3 creates its own room; stale cleanup logic must NEVER remove it
        const guestOwnRoom = await manager.createRoom(
            guest,
            { roomName: "Guest Own Room", password: "pass", maxPlayers: 2 },
            {
                shouldCommit: () =>
                    guestSock3.connected &&
                    activeSocketsByPlayerId.get(guest.playerId) ===
                        guestSock3.id,
            }
        );

        // 4. Post-commit socket.join window: simulate stale socket checking cleanup guard
        const staleCleanupWouldRun =
            !activeSocketsByPlayerId.has(guest.playerId) &&
            manager.getPlayerRoom(guest.playerId)?.roomId === hostRoom.roomId;
        assert.equal(staleCleanupWouldRun, false);
        assert.equal(
            manager.getPlayerRoom(guest.playerId)?.roomId,
            guestOwnRoom.roomId,
            "Newer active socket membership must remain intact"
        );

        // And a third player can still join hostRoom (capacity was never leaked by stale join attempts)
        const joinedThird = await manager.joinRoom(third, {
            roomName: "Takeover Create Room",
            password: "secret",
        });
        assert.equal(joinedThird.players.length, 2);

        manager.shutdown();
    });
});

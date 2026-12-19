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
    it("creates a private room and assigns the creator as host on RED", () => {
        const manager = new RoomManager();
        const host = makePlayer(1);

        const room = manager.createRoom(host, {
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
        assert.throws(
            () =>
                manager.createRoom(makePlayer(2), {
                    roomName: "champions arena",
                    password: "other",
                    maxPlayers: 2,
                }),
            /already exists/
        );
    });

    it("joins by room name and password, and rejects wrong password, nonexistent room, duplicate join, and full room", () => {
        const manager = new RoomManager();
        const p1 = makePlayer(1);
        const p2 = makePlayer(2);
        const p3 = makePlayer(3);

        manager.createRoom(p1, {
            roomName: "Friday Night 1v1",
            password: "pass123",
            maxPlayers: 2,
        });

        // Nonexistent room
        assert.throws(
            () =>
                manager.joinRoom(p2, {
                    roomName: "Unknown Room",
                    password: "pass123",
                }),
            /Room not found/
        );

        // Incorrect password
        assert.throws(
            () =>
                manager.joinRoom(p2, {
                    roomName: "Friday Night 1v1",
                    password: "wrong",
                }),
            /Incorrect room password/
        );

        // Successful join (case-insensitive name)
        const joined = manager.joinRoom(p2, {
            roomName: "friday night 1v1",
            password: "pass123",
        });
        assert.equal(joined.players.length, 2);
        assert.equal(
            joined.players.find((p) => p.playerId === p2.playerId)?.team,
            "BLUE"
        );

        // Duplicate join while already connected
        assert.throws(
            () =>
                manager.joinRoom(p2, {
                    roomName: "Friday Night 1v1",
                    password: "pass123",
                }),
            /already in this room/
        );

        // Full room
        assert.throws(
            () =>
                manager.joinRoom(p3, {
                    roomName: "Friday Night 1v1",
                    password: "pass123",
                }),
            /Room is full/
        );
    });

    it("synchronizes ready state and team switching with capacity limits", () => {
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

        manager.createRoom(p1, {
            roomName: "Tactics Room",
            password: "abc",
            maxPlayers: 4,
        });
        manager.joinRoom(p2, { roomName: "Tactics Room", password: "abc" });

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
        manager.joinRoom(p3, { roomName: "Tactics Room", password: "abc" });
        assert.throws(
            () => manager.switchTeam(p3.playerId, "RED"),
            /RED team is full/
        );

        assert.ok(updates.length >= 4);
    });

    it("enforces host-only start, all-ready check, and valid RED/BLUE team assignments", () => {
        const manager = new RoomManager();
        const p1 = makePlayer(1);
        const p2 = makePlayer(2);

        const room = manager.createRoom(p1, {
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

        manager.joinRoom(p2, { roomName: "Kickoff Check", password: "pass" });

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

        const created = manager.createRoom(p1, {
            roomName: "Reconnect Room",
            password: "pass",
            maxPlayers: 4,
        });
        manager.joinRoom(p2, { roomName: "Reconnect Room", password: "pass" });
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

    it("supports multiple independent rooms and prevents players from joining multiple rooms", () => {
        const manager = new RoomManager();
        const p1 = makePlayer(1);
        const p2 = makePlayer(2);
        const p3 = makePlayer(3);

        const roomA = manager.createRoom(p1, {
            roomName: "Room Alpha",
            password: "aaa",
            maxPlayers: 2,
        });
        const roomB = manager.createRoom(p2, {
            roomName: "Room Beta",
            password: "bbb",
            maxPlayers: 2,
        });

        assert.equal(manager.getRoomCount(), 2);
        assert.notEqual(roomA.roomId, roomB.roomId);

        // p1 cannot join Room Beta while in Room Alpha
        assert.throws(
            () =>
                manager.joinRoom(p1, {
                    roomName: "Room Beta",
                    password: "bbb",
                }),
            /already in another room/
        );

        // p1 cannot create a second room while in Room Alpha
        assert.throws(
            () =>
                manager.createRoom(p1, {
                    roomName: "Room Gamma",
                    password: "ccc",
                    maxPlayers: 2,
                }),
            /already in an active room/
        );

        // p3 joins Room Beta independently of Room Alpha
        const joinedB = manager.joinRoom(p3, {
            roomName: "Room Beta",
            password: "bbb",
        });
        assert.equal(joinedB.players.length, 2);
        assert.equal(manager.getRoomById(roomA.roomId)?.players.length, 1);
    });

    it("handles voluntary lobby departure immediately without grace period, reassigns host, deletes empty room, and is idempotent", () => {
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

        const room = manager.createRoom(p1, {
            roomName: "Departure Test",
            password: "pass",
            maxPlayers: 4,
        });
        manager.joinRoom(p2, { roomName: "Departure Test", password: "pass" });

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

        const room = roomManager.createRoom(p1, {
            roomName: "Active Match Leave",
            password: "pass",
            maxPlayers: 2,
        });
        roomManager.joinRoom(p2, { roomName: "Active Match Leave", password: "pass" });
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
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { RoomManager } from "../room/RoomManager.ts";
import {
    RoomSocketCoordinator,
    type ManagedRoomSocket,
} from "../room/RoomSocketCoordinator.ts";
import {
    MatchManager,
    type AuthenticatedPlayerIdentity,
    type MatchArchiveRecord,
} from "./MatchManager.ts";
import { MatchPersistenceService } from "./MatchPersistenceService.ts";

const DT = 1 / 60;

function makeHuman(n: number): AuthenticatedPlayerIdentity {
    return {
        playerId: `human-${n}`,
        userId: `user-${n}`,
        username: `player${n}`,
        displayName: `Player ${n}`,
    };
}

/** A started match with the given humans on RED, wired to its room as in index.ts. */
async function startRoomMatch(humanCount: number, fillWithBots: boolean) {
    const timers: (() => void)[] = [];
    const abandoned: string[] = [];
    const abandonedDetails: { matchId: string; reason: string; archive: MatchArchiveRecord }[] = [];
    const leftEvents: string[] = [];
    const matches = new MatchManager({
        autoTick: false,
        switchCooldownMs: 0,
        hooks: {
            onPlayerLeft: (_matchId, participant) => {
                leftEvents.push(participant.playerId);
            },
            onMatchAbandoned: (summary, reason, archive) => {
                abandoned.push(summary.matchId);
                abandonedDetails.push({ matchId: summary.matchId, reason, archive });
                rooms.handleMatchEnded(summary.matchId);
            },
        },
    });
    const rooms = new RoomManager({
        scheduler: {
            setTimeout: (callback) => {
                timers.push(callback);
                return timers.length as unknown as ReturnType<typeof setTimeout>;
            },
            clearTimeout: (timer) => {
                timers[(timer as unknown as number) - 1] = () => {};
            },
        },
        hooks: {
            onRoomDeleted: (_roomId, matchId) => {
                if (matchId) matches.abandonMatch(matchId, "All players disconnected");
            },
            onPlayerGraceExpired: (playerId, matchId) => {
                matches.markPlayerPermanentlyDeparted(playerId, matchId);
            },
        },
    });

    const humans = Array.from({ length: humanCount }, (_, i) => makeHuman(i + 1));
    const access = { roomName: "Reconnect", password: "secret" };
    const room = await rooms.createRoom(humans[0], { ...access, maxPlayers: 6 });
    for (const human of humans.slice(1)) await rooms.joinRoom(human, access);

    const { matchId } = matches.createMatch({ fillWithBots });
    for (const human of humans) matches.addPlayer(matchId, human, "RED");
    if (fillWithBots) matches.fillRemainingSlotsWithBots(matchId, 6);
    else matches.addPlayer(matchId, makeHuman(9), "BLUE");
    rooms.markMatchStarted(room.roomId, matchId);
    matches.startMatch(matchId);

    return {
        matches,
        rooms,
        matchId,
        humans,
        abandoned,
        abandonedDetails,
        leftEvents,
        drop: (human: AuthenticatedPlayerIdentity) => {
            rooms.handlePlayerDisconnect(human.playerId);
            matches.removePlayer(human.playerId, {
                keepMatchOpen: rooms.hasRoomForMatch(matchId),
            });
        },
        leave: (human: AuthenticatedPlayerIdentity) => {
            const keepMatchOpen = rooms.hasOtherMembersInMatch(
                matchId,
                human.playerId
            );
            matches.removePlayer(human.playerId, {
                keepMatchOpen,
                voluntary: true,
            });
            rooms.leaveRoom(human.playerId);
        },
        comeBack: (human: AuthenticatedPlayerIdentity) => {
            rooms.reconnectPlayer(human);
            matches.addPlayer(matchId, human);
        },
        runOutGracePeriods: () => timers.splice(0).forEach((expire) => expire()),
    };
}

describe("Leaving and coming back to a match", () => {
    it("keeps a solo bot match going while its only player reconnects", async () => {
        const t = await startRoomMatch(1, true);
        const [player] = t.humans;

        t.drop(player);
        assert.deepEqual(t.abandoned, []);
        for (let i = 0; i < 60; i++) t.matches.tickMatch(t.matchId, DT);

        t.comeBack(player);
        t.runOutGracePeriods();
        assert.deepEqual(t.abandoned, []);
        assert.equal(t.matches.getPlayerMatchId(player.playerId), t.matchId);
        assert.equal(
            t.matches.getHumanControlState(player.playerId)?.controlledEntityId,
            player.playerId
        );
    });

    it("ends a solo bot match when its player does not come back in time", async () => {
        const t = await startRoomMatch(1, true);
        t.drop(t.humans[0]);
        t.runOutGracePeriods();
        assert.deepEqual(t.abandoned, [t.matchId]);
        assert.equal(t.matches.getActiveMatchCount(), 0);
    });

    it("ends a solo bot match at once when its player chooses to leave", async () => {
        const t = await startRoomMatch(1, true);
        t.leave(t.humans[0]);
        assert.deepEqual(t.abandoned, [t.matchId]);
        assert.deepEqual(t.leftEvents, [t.humans[0].playerId]);
        assert.equal(t.abandonedDetails[0].reason, "All players left");
        const archivedHuman = t.abandonedDetails[0].archive.participants.find(
            (p) => p.playerId === t.humans[0].playerId
        );
        assert.ok(archivedHuman?.leftAt instanceof Date);
    });

    it("records voluntary leave reason and leftAt via RoomSocketCoordinator before deleting empty room", async () => {
        const abandonedDetails: { matchId: string; reason: string; archive: MatchArchiveRecord }[] = [];
        const leftEvents: string[] = [];
        const matches = new MatchManager({
            autoTick: false,
            hooks: {
                onPlayerLeft: (_matchId, participant) => {
                    leftEvents.push(participant.playerId);
                },
                onMatchAbandoned: (summary, reason, archive) => {
                    abandonedDetails.push({ matchId: summary.matchId, reason, archive });
                    rooms.handleMatchEnded(summary.matchId);
                },
            },
        });
        const rooms = new RoomManager({
            hooks: {
                onRoomDeleted: (_roomId, matchId) => {
                    if (matchId) matches.abandonMatch(matchId, "All players disconnected");
                },
            },
        });
        const coordinator = new RoomSocketCoordinator(rooms);
        const human = makeHuman(1);
        const socket: ManagedRoomSocket = {
            id: "sock-1",
            connected: true,
            join: () => {},
            leave: () => {},
            emit: () => {},
            disconnect: () => {},
        };

        await coordinator.handleConnection(socket, human);
        await coordinator.handleCreateRoom(socket, human, {
            roomName: "SoloLeave",
            password: "secret",
            maxPlayers: 2,
        });
        const room = rooms.getPlayerRoom(human.playerId)!;
        const { matchId } = matches.createMatch({ fillWithBots: true });
        matches.addPlayer(matchId, human, "RED");
        matches.fillRemainingSlotsWithBots(matchId, 2);
        rooms.markMatchStarted(room.roomId, matchId);
        matches.startMatch(matchId);

        let ackRes: unknown = null;
        await coordinator.handleLeaveRoom(
            socket,
            human,
            (res: unknown) => {
                ackRes = res;
            },
            {
                getActiveMatchId: (id) => matches.getPlayerMatchId(id),
                onLeaveMatch: (id, _matchId, { keepMatchOpen }) => {
                    matches.removePlayer(id, { keepMatchOpen, voluntary: true });
                },
            }
        );

        assert.deepEqual(ackRes, { ok: true });
        assert.deepEqual(leftEvents, [human.playerId]);
        assert.equal(abandonedDetails.length, 1);
        assert.equal(abandonedDetails[0].reason, "All players left");
        const archived = abandonedDetails[0].archive.participants.find(
            (p) => p.playerId === human.playerId
        );
        assert.ok(archived?.leftAt instanceof Date);
    });

    it("removes a voluntarily departed human's entity even in bot matches, and removes a dropped human's entity once grace expires", async () => {
        const t = await startRoomMatch(2, true);
        const [h1, h2] = t.humans;

        // Voluntary leave removes h2's entity cleanly instead of leaving an AI-controlled human ghost.
        t.leave(h2);
        assert.equal(t.matches.getEntityCount(t.matchId), 5);
        assert.equal(
            t.matches
                .getMatchControlSnapshot(t.matchId)!
                .aiControlledEntityIds.has(h2.playerId),
            false
        );

        // Now test grace expiry in a fresh 2-human bot match.
        const t2 = await startRoomMatch(2, true);
        const [dropped] = t2.humans;
        t2.drop(dropped);
        // During grace window, AI temporarily covers for the disconnected player.
        assert.equal(t2.matches.getEntityCount(t2.matchId), 6);
        assert.equal(
            t2.matches
                .getMatchControlSnapshot(t2.matchId)!
                .aiControlledEntityIds.has(dropped.playerId),
            true
        );

        // Once grace expires permanently while another human remains, remove the ghost entity.
        t2.runOutGracePeriods();
        assert.equal(t2.matches.getEntityCount(t2.matchId), 5);
        assert.equal(
            t2.matches
                .getMatchControlSnapshot(t2.matchId)!
                .aiControlledEntityIds.has(dropped.playerId),
            false
        );
    });

    it("still waits for a dropped player after the last connected one leaves", async () => {
        const t = await startRoomMatch(2, true);
        t.drop(t.humans[0]);
        t.leave(t.humans[1]);
        assert.deepEqual(t.abandoned, []);
        t.comeBack(t.humans[0]);
        assert.equal(t.matches.getConnectedHumanCount(t.matchId), 1);
    });

    it("lets the computer play for a missing player, and gives the place back", async () => {
        const t = await startRoomMatch(2, true);
        const [missing] = t.humans;

        t.drop(missing);
        assert.equal(t.matches.getEntityCount(t.matchId), 6);
        t.matches.tickMatch(t.matchId, DT);
        const isPlayedByComputer = () =>
            t.matches
                .getMatchControlSnapshot(t.matchId)!
                .aiControlledEntityIds.has(missing.playerId);
        assert.equal(isPlayedByComputer(), true);

        t.comeBack(missing);
        assert.equal(isPlayedByComputer(), false);
        assert.equal(t.matches.getEntityCount(t.matchId), 6);
    });

    it("takes a missing player off the pitch in a match without bots", async () => {
        const t = await startRoomMatch(2, false);
        t.drop(t.humans[0]);
        assert.equal(t.matches.getEntityCount(t.matchId), 2);
    });
});

describe("Stopping the server", () => {
    it("closes running matches and waits until they are saved", async () => {
        const saved: string[] = [];
        const persistence = new MatchPersistenceService({
            store: {
                writeMatchStart: async () => {},
                writeParticipantLeft: async () => {},
                writeParticipantRejoined: async () => {},
                writeMatchFinalized: async (archive) => {
                    await new Promise((resolve) => setTimeout(resolve, 20));
                    saved.push(archive.status);
                    return { applied: true, alreadyFinalized: false };
                },
            },
        });
        const matches = new MatchManager({
            autoTick: false,
            hooks: {
                onMatchAbandoned: (_summary, _reason, archive) =>
                    void persistence.finalizeMatch(archive),
            },
        });
        for (const n of [1, 2]) {
            const { matchId } = matches.createMatch({ fillWithBots: true });
            matches.addPlayer(matchId, makeHuman(n), "RED");
            matches.fillRemainingSlotsWithBots(matchId, 2);
            matches.startMatch(matchId);
        }

        matches.abandonAllMatches("Server restarted");
        assert.equal(await persistence.waitForWrites(1_000), true);
        assert.deepEqual(saved, ["ABANDONED", "ABANDONED"]);
    });
});

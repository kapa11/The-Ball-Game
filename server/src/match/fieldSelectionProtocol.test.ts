import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { LobbyFieldSelectionController } from "../../../client/src/lobby/LobbyFieldSelectionController.ts";
import {
    createClientFieldContext,
    pickFirstValidFieldId,
    resolveClientFieldId,
} from "../../../client/src/network/clientFieldContext.ts";
import { MatchSessionCache } from "../../../client/src/network/MatchSessionCache.ts";
import { DEFAULT_FIELD_ID } from "../../../shared/game/objects/createField.ts";
import { RegularField } from "../../../shared/game/objects/Field.ts";
import {
    SUPPORTED_FIELD_IDS,
    type FieldId,
    type MatchJoinedPayload,
    type RoomStatePayload,
} from "../../../shared/protocol.ts";
import { RoomManager } from "../room/RoomManager.ts";
import {
    MatchManager,
    type AuthenticatedPlayerIdentity,
} from "./MatchManager.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GAME_CLIENT_PATH = path.resolve(
    __dirname,
    "../../../client/src/GameClient.ts"
);
const MAIN_PATH = path.resolve(__dirname, "../../../client/src/main.ts");
const LOBBY_UI_PATH = path.resolve(
    __dirname,
    "../../../client/src/lobby/RoomLobbyUI.ts"
);
const STYLE_CSS_PATH = path.resolve(
    __dirname,
    "../../../client/src/style.css"
);

type TestMultiFieldId = "regular" | "elliptical" | "oval";
const TEST_MULTI_FIELD_IDS: readonly TestMultiFieldId[] = [
    "regular",
    "elliptical",
    "oval",
];
function isTestMultiFieldId(value: unknown): value is TestMultiFieldId {
    return (
        typeof value === "string" &&
        (TEST_MULTI_FIELD_IDS as readonly string[]).includes(value)
    );
}

function makePlayer(idx: number): AuthenticatedPlayerIdentity {
    return {
        playerId: `player-${idx}`,
        userId: `user-${idx}`,
        username: `user${idx}`,
        displayName: `Player ${idx}`,
    };
}

function makeRoomPayload(
    overrides: Partial<RoomStatePayload> = {}
): RoomStatePayload {
    return {
        roomId: "room-1",
        name: "Test Arena",
        maxPlayers: 2,
        hostPlayerId: "player-1",
        status: "LOBBY",
        matchId: null,
        settings: {
            durationSeconds: 300,
            goalLimit: 5,
            fillWithBots: false,
            fieldId: "regular",
        },
        players: [
            {
                playerId: "player-1",
                username: "user1",
                displayName: "Player 1",
                team: "RED",
                isReady: false,
                isHost: true,
                connected: true,
            },
        ],
        ...overrides,
    };
}

function makeMatchJoinedPayload(
    overrides: Partial<MatchJoinedPayload> = {}
): MatchJoinedPayload {
    return {
        matchId: "match-1",
        status: "PLAYING",
        team: "RED",
        fieldId: "regular",
        players: [
            {
                playerId: "player-1",
                username: "user1",
                displayName: "Player 1",
                team: "RED",
                connected: true,
            },
        ],
        controlledEntityId: "player-1",
        controlEpoch: 0,
        ...overrides,
    };
}

describe("Stage 4 — Field Selection & Protocol Integration", () => {
    it("defaults omitted fieldId in createRoom, accepts valid IDs, and consistently rejects explicit invalid values", async () => {
        const rm = new RoomManager();
        const host1 = makePlayer(1);
        const host2 = makePlayer(2);
        const host3 = makePlayer(3);

        const omitted = await rm.createRoom(host1, {
            roomName: "Default Arena",
            password: "secret",
            maxPlayers: 2,
        });
        assert.equal(omitted.settings.fieldId, DEFAULT_FIELD_ID);
        assert.deepEqual(SUPPORTED_FIELD_IDS, ["regular", "elliptical"]);

        const explicitValid = await rm.createRoom(host2, {
            roomName: "Explicit Regular Arena",
            password: "secret",
            maxPlayers: 2,
            fieldId: "regular",
        });
        assert.equal(explicitValid.settings.fieldId, "regular");

        const invalidInputs: unknown[] = [
            "hexagonal",
            "",
            null,
            42,
            { id: "regular" },
            true,
        ];
        for (let i = 0; i < invalidInputs.length; i++) {
            await assert.rejects(
                () =>
                    rm.createRoom(host3, {
                        roomName: `Invalid Arena ${i}`,
                        password: "secret",
                        maxPlayers: 2,
                        fieldId: invalidInputs[i],
                    }),
                /Unsupported field/i
            );
        }

        // Rejected creations must not have registered rooms or membership
        assert.equal(rm.getPlayerRoom(host3.playerId), null);
        assert.equal(rm.getRoomCount(), 2);

        rm.shutdown();
    });

    it("enforces host-only field selection, validates supported IDs, preserves unrelated settings on partial update, and propagates room state", async () => {
        const broadcasts: RoomStatePayload[] = [];
        const rm = new RoomManager({
            hooks: {
                onRoomUpdated: (state) => broadcasts.push(state),
            },
        });
        const host = makePlayer(1);
        const guest = makePlayer(2);
        const lateJoiner = makePlayer(3);

        await rm.createRoom(host, {
            roomName: "Host Field Room",
            password: "secret",
            maxPlayers: 4,
            fieldId: "regular",
        });
        const joinedGuest = await rm.joinRoom(guest, {
            roomName: "Host Field Room",
            password: "secret",
        });
        assert.equal(joinedGuest.settings.fieldId, "regular");

        // Configure custom non-field settings first
        rm.updateSettings(host.playerId, {
            durationSeconds: 420,
            goalLimit: 7,
            fillWithBots: true,
        });

        // Non-host rejected
        assert.throws(
            () => rm.updateSettings(guest.playerId, { fieldId: "regular" }),
            /Only the room host/i
        );

        // Unsupported / invalid field IDs rejected without mutating state
        for (const invalid of ["hexagonal", "", null, 123, { id: "regular" }]) {
            assert.throws(
                () => rm.updateSettings(host.playerId, { fieldId: invalid }),
                /Unsupported field/i
            );
        }

        // Partial field-only update succeeds, preserves unrelated settings, and broadcasts room state
        const beforeCount = broadcasts.length;
        const updated = rm.updateSettings(host.playerId, { fieldId: "regular" });
        assert.equal(updated.settings.fieldId, "regular");
        assert.equal(updated.settings.durationSeconds, 420);
        assert.equal(updated.settings.goalLimit, 7);
        assert.equal(updated.settings.fillWithBots, true);
        assert.equal(broadcasts.length, beforeCount + 1);
        assert.equal(broadcasts[broadcasts.length - 1].settings.fieldId, "regular");

        // Newly joining player immediately receives the room's selected field
        const joinedLate = await rm.joinRoom(lateJoiner, {
            roomName: "Host Field Room",
            password: "secret",
        });
        assert.equal(joinedLate.settings.fieldId, "regular");

        // Host departure transfers ownership while preserving room field selection
        const afterLeave = rm.leaveRoom(host.playerId);
        assert.ok(afterLeave?.remainingRoom);
        assert.equal(afterLeave.remainingRoom.hostPlayerId, guest.playerId);
        assert.equal(afterLeave.remainingRoom.settings.fieldId, "regular");

        rm.shutdown();
    });

    it("locks fieldId in MatchManager.createMatch, constructs authoritative Game with field before bots/spawns, and rejects mid-match edits", async () => {
        const rm = new RoomManager();
        const mm = new MatchManager();
        const host = makePlayer(1);
        const guest = makePlayer(2);

        await rm.createRoom(host, {
            roomName: "Match Lifecycle Room",
            password: "secret",
            maxPlayers: 4,
            fieldId: "regular",
        });
        await rm.joinRoom(guest, {
            roomName: "Match Lifecycle Room",
            password: "secret",
        });
        rm.updateSettings(host.playerId, {
            fillWithBots: true,
            fieldId: "regular",
        });
        rm.setReady(host.playerId, true);
        rm.setReady(guest.playerId, true);

        const prepared = rm.prepareMatchStart(host.playerId);
        assert.equal(prepared.settings.fieldId, "regular");

        const created = mm.createMatch(prepared.settings);
        assert.equal(created.settings.fieldId, "regular");

        // Also confirm MatchManager safely falls back on unsupported fieldId
        const fallbackMatch = mm.createMatch({
            fieldId: "hexagonal" as unknown as FieldId,
        });
        assert.equal(fallbackMatch.settings.fieldId, DEFAULT_FIELD_ID);

        // Add humans and bots after match creation (field is already initialized on Game)
        for (const p of prepared.participants) {
            mm.addPlayer(created.matchId, p, p.team);
        }
        mm.fillRemainingSlotsWithBots(created.matchId, prepared.maxPlayers);
        rm.markMatchStarted(prepared.roomId, created.matchId);

        // Settings including fieldId are locked during IN_MATCH
        assert.throws(
            () => rm.updateSettings(host.playerId, { fieldId: "regular" }),
            /locked/i
        );

        const summary = mm.getMatchSummary(created.matchId);
        assert.ok(summary);
        assert.equal(summary.settings.fieldId, "regular");
        assert.equal(summary.players.length, 4);

        // RegularField kickoff snapshot places ball at RegularField center
        mm.startMatch(created.matchId);
        const snap = mm.getCurrentSnapshot(created.matchId);
        assert.ok(snap);
        assert.equal(
            snap.ball.x,
            RegularField.WORLD_MARGIN_X + RegularField.PITCH_WIDTH / 2
        );
        assert.equal(
            snap.ball.y,
            RegularField.WORLD_MARGIN_Y + RegularField.PITCH_HEIGHT / 2
        );

        mm.shutdown();
        rm.shutdown();
    });

    it("preserves fieldId across temporary disconnect/reconnect and rematch transitions", async () => {
        const rm = new RoomManager();
        const mm = new MatchManager();
        const host = makePlayer(1);
        const guest = makePlayer(2);

        const room = await rm.createRoom(host, {
            roomName: "Reconnect Rematch Room",
            password: "secret",
            maxPlayers: 2,
            fieldId: "regular",
        });
        await rm.joinRoom(guest, {
            roomName: "Reconnect Rematch Room",
            password: "secret",
        });
        rm.setReady(host.playerId, true);
        rm.setReady(guest.playerId, true);

        const prepared1 = rm.prepareMatchStart(host.playerId);
        const match1 = mm.createMatch(prepared1.settings);
        for (const p of prepared1.participants) {
            mm.addPlayer(match1.matchId, p, p.team);
        }
        rm.markMatchStarted(room.roomId, match1.matchId);
        mm.startMatch(match1.matchId);

        // Simulate temporary disconnect and reconnect during active match
        rm.handlePlayerDisconnect(guest.playerId);
        const reconnectedRoom = rm.handlePlayerReconnect(guest);
        assert.ok(reconnectedRoom);
        assert.equal(reconnectedRoom.status, "IN_MATCH");
        assert.equal(reconnectedRoom.settings.fieldId, "regular");

        const reattached = mm.addPlayer(match1.matchId, guest);
        assert.equal(reattached.match.settings.fieldId, "regular");

        // End match -> return to LOBBY -> rematch must preserve fieldId
        mm.abandonMatch(match1.matchId, "Test end");
        const postMatchRoom = rm.handleMatchEnded(match1.matchId);
        assert.ok(postMatchRoom);
        assert.equal(postMatchRoom.status, "LOBBY");
        assert.equal(postMatchRoom.settings.fieldId, "regular");

        rm.setReady(host.playerId, true);
        rm.setReady(guest.playerId, true);
        const prepared2 = rm.prepareMatchStart(host.playerId);
        assert.equal(prepared2.settings.fieldId, "regular");
        const match2 = mm.createMatch(prepared2.settings);
        assert.equal(match2.settings.fieldId, "regular");

        mm.shutdown();
        rm.shutdown();
    });

    it("enforces strict client field-resolution precedence across multiple distinct valid IDs without premature defaulting", () => {
        const opts = {
            isValid: isTestMultiFieldId,
            defaultFieldId: "regular" as TestMultiFieldId,
        };

        // 1. Cached matchJoined wins over explicit and room when all three are distinct valid IDs
        assert.equal(
            resolveClientFieldId(
                {
                    cachedJoinFieldId: "oval",
                    explicitFieldId: "elliptical",
                    roomFieldId: "regular",
                },
                opts
            ),
            "oval"
        );

        // 2. Missing or invalid cachedJoin skips to explicit (does not default early)
        assert.equal(
            resolveClientFieldId(
                {
                    cachedJoinFieldId: "unsupported-cached",
                    explicitFieldId: "elliptical",
                    roomFieldId: "oval",
                },
                opts
            ),
            "elliptical"
        );
        assert.equal(
            resolveClientFieldId(
                {
                    cachedJoinFieldId: undefined,
                    explicitFieldId: "elliptical",
                    roomFieldId: "oval",
                },
                opts
            ),
            "elliptical"
        );

        // 3. Missing or invalid cachedJoin + explicit skips to roomFieldId (NOT defaulted to "regular")
        assert.equal(
            resolveClientFieldId(
                {
                    cachedJoinFieldId: "unsupported-cached",
                    explicitFieldId: "unsupported-explicit",
                    roomFieldId: "elliptical",
                },
                opts
            ),
            "elliptical"
        );

        // 4. pickFirstValidFieldId selects the first VALID candidate (not first non-null) and preserves undefined
        assert.equal(
            pickFirstValidFieldId(
                ["unsupported-explicit", "elliptical", "oval"],
                isTestMultiFieldId
            ),
            "elliptical"
        );
        const rawExplicit = pickFirstValidFieldId(
            ["unsupported-explicit", undefined],
            isTestMultiFieldId
        );
        assert.equal(rawExplicit, undefined);
        // Feeding rawExplicit into resolveClientFieldId still reaches tier 3 (roomFieldId)
        assert.equal(
            resolveClientFieldId(
                {
                    cachedJoinFieldId: undefined,
                    explicitFieldId: rawExplicit,
                    roomFieldId: "oval",
                },
                opts
            ),
            "oval"
        );

        // 5. Only final fallback defaults to DEFAULT_FIELD_ID
        assert.equal(
            resolveClientFieldId(
                {
                    cachedJoinFieldId: null,
                    explicitFieldId: "unknown-1",
                    roomFieldId: "unknown-2",
                },
                opts
            ),
            "regular"
        );
        assert.equal(resolveClientFieldId({}), DEFAULT_FIELD_ID);
    });

    it("invalidates SocketClient match cache on leave/create/join/LOBBY/end/disconnect while preserving valid active-match state", () => {
        const cache = new MatchSessionCache();

        const roomInMatch = makeRoomPayload({
            roomId: "room-1",
            status: "IN_MATCH",
            matchId: "match-1",
        });
        const join1 = makeMatchJoinedPayload({ matchId: "match-1" });

        // Match-ID filtering
        cache.onRoomState(roomInMatch);
        cache.onMatchJoined(join1);
        assert.equal(cache.getLastMatchJoined("match-1"), join1);
        assert.equal(cache.getLastMatchJoined("match-2"), null);
        assert.equal(cache.getLastMatchJoined(), join1);

        // Unrelated IN_MATCH room-state update for the same match (e.g. teammate reconnect) preserves cache
        cache.onRoomState(
            makeRoomPayload({
                roomId: "room-1",
                status: "IN_MATCH",
                matchId: "match-1",
                hostPlayerId: "player-2",
            })
        );
        assert.equal(cache.getLastMatchJoined("match-1"), join1);

        // Out-of-order LOBBY room:state for a DIFFERENT room does not clear active-match cache
        cache.onRoomState(
            makeRoomPayload({
                roomId: "room-old",
                status: "LOBBY",
                matchId: null,
            })
        );
        assert.equal(cache.getLastMatchJoined("match-1"), join1);

        // Restore active room pointer, then transition SAME room back to LOBBY -> clears cache
        cache.onRoomState(roomInMatch);
        cache.onRoomState(
            makeRoomPayload({
                roomId: "room-1",
                status: "LOBBY",
                matchId: null,
            })
        );
        assert.equal(cache.getLastMatchJoined("match-1"), null);
        assert.equal(cache.getLastMatchJoined(), null);

        // leaveRoom() clears both room and match cache (even without matchCompleted/matchAbandoned)
        cache.onRoomState(roomInMatch);
        cache.onMatchJoined(join1);
        cache.onRoomLeft();
        assert.equal(cache.getRoom(), null);
        assert.equal(cache.getLastMatchJoined(), null);

        // createRoom() clears stale match cache and sets the new room
        cache.onMatchJoined(join1);
        const createdRoom = makeRoomPayload({
            roomId: "room-2",
            status: "LOBBY",
            matchId: null,
        });
        cache.onRoomCreated(createdRoom);
        assert.equal(cache.getRoom()?.roomId, "room-2");
        assert.equal(cache.getLastMatchJoined(), null);

        // joinRoom() to a LOBBY room clears stale match cache
        cache.onMatchJoined(join1);
        const joinedLobby = makeRoomPayload({
            roomId: "room-3",
            status: "LOBBY",
            matchId: null,
        });
        cache.onRoomJoined(joinedLobby);
        assert.equal(cache.getRoom()?.roomId, "room-3");
        assert.equal(cache.getLastMatchJoined(), null);

        // Room moving to a DIFFERENT active matchId clears prior match cache
        cache.onRoomState(roomInMatch);
        cache.onMatchJoined(join1);
        cache.onRoomState(
            makeRoomPayload({
                roomId: "room-1",
                status: "IN_MATCH",
                matchId: "match-2",
            })
        );
        assert.equal(cache.getLastMatchJoined(), null);

        // matchCompleted / matchAbandoned ignore mismatched older matchIds and clear matching ones
        const join2 = makeMatchJoinedPayload({ matchId: "match-2" });
        cache.onMatchJoined(join2);
        cache.onMatchCompleted("match-1");
        assert.equal(cache.getLastMatchJoined("match-2"), join2);
        cache.onMatchCompleted("match-2");
        assert.equal(cache.getLastMatchJoined(), null);

        cache.onMatchJoined(join2);
        cache.onMatchAbandoned("match-1");
        assert.equal(cache.getLastMatchJoined("match-2"), join2);
        cache.onMatchAbandoned("match-2");
        assert.equal(cache.getLastMatchJoined(), null);

        // disconnect clears both
        cache.onRoomState(roomInMatch);
        cache.onMatchJoined(join1);
        cache.onDisconnect();
        assert.equal(cache.getRoom(), null);
        assert.equal(cache.getLastMatchJoined(), null);
    });

    it("handles overlapping lobby field updates, rejection ordering, out-of-order ACKs, host transfer, and leaving state safely", () => {
        const opts = {
            isValid: isTestMultiFieldId,
            defaultFieldId: "regular" as TestMultiFieldId,
        };
        const editable = { canEdit: true, isLeaving: false };
        const readOnly = { canEdit: false, isLeaving: false };

        // 1. Overlapping clicks: regular -> elliptical (seq 1) -> oval (seq 2);
        //    seq 2 succeeds first, then seq 1 rejects late -> must NOT roll back to regular!
        const ctrl1 = new LobbyFieldSelectionController("regular", opts);
        const r1 = ctrl1.beginRequest("elliptical", editable);
        assert.ok(r1);
        assert.equal(ctrl1.getDisplayedFieldId(), "elliptical");
        const r2 = ctrl1.beginRequest("oval", editable);
        assert.ok(r2);
        assert.equal(ctrl1.getDisplayedFieldId(), "oval");

        const ack2 = ctrl1.completeSuccess(r2.seq, "oval");
        assert.deepEqual(ack2, { applied: true, isLatest: true });
        assert.equal(ctrl1.getAuthoritativeFieldId(), "oval");
        assert.equal(ctrl1.getDisplayedFieldId(), "oval");

        const fail1 = ctrl1.completeFailure(r1.seq);
        assert.deepEqual(fail1, { reverted: false, isLatest: false });
        assert.equal(ctrl1.getAuthoritativeFieldId(), "oval");
        assert.equal(ctrl1.getDisplayedFieldId(), "oval");

        // 2. Out-of-order ACK: seq 2 succeeds first, then seq 1 ACKs late -> stale ACK ignored!
        const ctrl2 = new LobbyFieldSelectionController("regular", opts);
        const a1 = ctrl2.beginRequest("elliptical", editable)!;
        const a2 = ctrl2.beginRequest("oval", editable)!;
        assert.deepEqual(ctrl2.completeSuccess(a2.seq, "oval"), {
            applied: true,
            isLatest: true,
        });
        assert.deepEqual(ctrl2.completeSuccess(a1.seq, "elliptical"), {
            applied: false,
            isLatest: false,
        });
        assert.equal(ctrl2.getAuthoritativeFieldId(), "oval");
        assert.equal(ctrl2.getDisplayedFieldId(), "oval");

        // 3. Overlapping clicks where seq 1 succeeds BEFORE seq 2 fails:
        //    UI keeps displaying seq 2 while in flight, then reverts cleanly to seq 1's authoritative value ("elliptical"), NOT "regular"!
        const ctrl3 = new LobbyFieldSelectionController("regular", opts);
        const b1 = ctrl3.beginRequest("elliptical", editable)!;
        const b2 = ctrl3.beginRequest("oval", editable)!;
        assert.deepEqual(ctrl3.completeSuccess(b1.seq, "elliptical"), {
            applied: true,
            isLatest: false,
        });
        assert.equal(ctrl3.getAuthoritativeFieldId(), "elliptical");
        assert.equal(ctrl3.getDisplayedFieldId(), "oval");

        assert.deepEqual(ctrl3.completeFailure(b2.seq), {
            reverted: true,
            isLatest: true,
        });
        assert.equal(ctrl3.getAuthoritativeFieldId(), "elliptical");
        assert.equal(ctrl3.getDisplayedFieldId(), "elliptical");

        // 4. Host transfer while request is in flight: authoritative room:state wins immediately,
        //    and old host's subsequent failure cannot clobber the new host's field!
        const ctrl4 = new LobbyFieldSelectionController("regular", opts);
        const h1 = ctrl4.beginRequest("elliptical", editable)!;
        assert.equal(ctrl4.getDisplayedFieldId(), "elliptical");

        ctrl4.syncFromAuthoritativeRoom("oval", readOnly);
        assert.equal(ctrl4.getAuthoritativeFieldId(), "oval");
        assert.equal(ctrl4.getDisplayedFieldId(), "oval");
        assert.equal(ctrl4.hasPendingRequests(), false);

        assert.deepEqual(ctrl4.completeFailure(h1.seq), {
            reverted: false,
            isLatest: false,
        });
        assert.equal(ctrl4.getAuthoritativeFieldId(), "oval");
        assert.equal(ctrl4.getDisplayedFieldId(), "oval");

        // 5. Leaving state and read-only guard prevent mutations
        assert.equal(
            ctrl4.beginRequest("regular", { canEdit: true, isLeaving: true }),
            null
        );
        assert.equal(ctrl4.beginRequest("regular", readOnly), null);
        assert.equal(ctrl4.getDisplayedFieldId(), "oval");
    });

    it("initializes client field subsystems in strict dependency order and keeps call sites free of premature defaulting", () => {
        const ctx = createClientFieldContext("regular");
        assert.equal(ctx.fieldId, "regular");
        assert.ok(ctx.field instanceof RegularField);
        assert.equal(ctx.fieldVisual.fieldId, "regular");
        assert.equal(ctx.fieldVisual.pitch.centerX, ctx.field.center.x);
        assert.equal(ctx.fieldVisual.pitch.centerY, ctx.field.center.y);
        assert.ok(ctx.localPlayerPredictor);
        assert.ok(ctx.localBallShadow);
        assert.ok(ctx.snapshotInterpolator);
        assert.ok(ctx.events);

        // Invalid raw fieldId safely normalizes to RegularField
        const fallbackCtx = createClientFieldContext("unsupported-field");
        assert.equal(fallbackCtx.fieldId, DEFAULT_FIELD_ID);
        assert.ok(fallbackCtx.field instanceof RegularField);

        // Verify GameClient initializes field-dependent subsystems inside constructor and logs mismatch warning
        const gameClientSrc = fs.readFileSync(GAME_CLIENT_PATH, "utf8");
        assert.equal(
            gameClientSrc.includes("readonly field: PlayField = createField()"),
            false,
            "GameClient must not inline-initialize default PlayField as a class field"
        );
        assert.equal(
            gameClientSrc.includes(
                "readonly localPlayerPredictor = new LocalPlayerPredictor"
            ),
            false,
            "GameClient must not inline-initialize LocalPlayerPredictor as a class field"
        );
        assert.equal(
            gameClientSrc.includes(
                "readonly events: StadiumEventBus = new StadiumEventBus"
            ),
            false,
            "GameClient must not inline-initialize StadiumEventBus as a class field"
        );
        const resolveIdx = gameClientSrc.indexOf("resolveClientFieldId(");
        const ctxIdx = gameClientSrc.indexOf("createClientFieldContext(");
        const sceneIdx = gameClientSrc.indexOf(
            "new MatchScene(viewport, this.fieldVisual)"
        );
        const namesIdx = gameClientSrc.indexOf(
            "new PlayerNames(viewport, this.fieldVisual)"
        );
        assert.ok(resolveIdx > 0 && ctxIdx > resolveIdx);
        assert.ok(sceneIdx > ctxIdx && namesIdx > ctxIdx);
        assert.ok(
            gameClientSrc.includes("differs from initialized fieldId"),
            "GameClient.onMatchJoined should warn on fieldId mismatch"
        );

        // Verify main.ts and RoomLobbyUI.ts do not prematurely call normalizeFieldId before GameClient
        const mainSrc = fs.readFileSync(MAIN_PATH, "utf8");
        assert.equal(mainSrc.includes("normalizeFieldId("), false);
        assert.ok(mainSrc.includes("pickFirstValidFieldId("));
        assert.ok(mainSrc.includes("nextRoom.settings?.fieldId"));

        const lobbySrc = fs.readFileSync(LOBBY_UI_PATH, "utf8");
        assert.equal(lobbySrc.includes("normalizeFieldId("), false);
        assert.ok(
            lobbySrc.includes("updateRoomSettings({\n                        fieldId:") ||
                lobbySrc.includes("updateRoomSettings({\r\n                        fieldId:") ||
                lobbySrc.includes("fieldId: request.fieldId"),
            "RoomLobbyUI.sendFieldId should send partial { fieldId } update"
        );
    });

    it("keeps lobby field selector CSS isolated from .tbg-page-field form inputs", () => {
        const lobbySrc = fs.readFileSync(LOBBY_UI_PATH, "utf8");
        assert.ok(
            lobbySrc.includes('class="tbg-page-field-selector"'),
            "RoomLobbyUI should use dedicated .tbg-page-field-selector class"
        );
        assert.equal(
            /\bclass="[^"]*\btbg-page-field\b(?![-\w])/.test(lobbySrc),
            false,
            "RoomLobbyUI must not reuse .tbg-page-field form input class"
        );

        const css = fs.readFileSync(STYLE_CSS_PATH, "utf8");
        const topLevelFieldBlocks = [
            ...css.matchAll(/^\.tbg-page-field\s*\{([^}]*)\}/gm),
        ];
        assert.equal(
            topLevelFieldBlocks.length,
            1,
            "style.css must define only one top-level .tbg-page-field layout rule"
        );
        assert.ok(
            /display\s*:\s*grid\s*;/.test(topLevelFieldBlocks[0][1]),
            ".tbg-page-field must preserve display: grid so form labels stay above inputs"
        );
        assert.equal(
            /display\s*:\s*flex\s*;/.test(topLevelFieldBlocks[0][1]),
            false,
            ".tbg-page-field must not be overridden with display: flex"
        );
        const selectorBlocks = [
            ...css.matchAll(/^\.tbg-page-field-selector\s*\{([^}]*)\}/gm),
        ];
        assert.equal(
            selectorBlocks.length,
            1,
            "style.css must define .tbg-page-field-selector for the lobby field picker"
        );
        assert.ok(
            /display\s*:\s*flex\s*;/.test(selectorBlocks[0][1]),
            ".tbg-page-field-selector should use display: flex"
        );
    });
});

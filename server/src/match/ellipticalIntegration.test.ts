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
import {
    createFieldVisualDefinition,
    DEFAULT_FIELD_VISUAL,
} from "../../../client/src/render/field/createFieldVisualDefinition.ts";
import { buildCrowdDefines } from "../../../client/src/render/match/crowdSettings.ts";
import {
    buildBakeShaderSource,
    buildFrameShaderSource,
    buildMatchSceneShaderUniforms,
    isValidVisualDefinition,
    validateMatchSceneShaderUniforms,
} from "../../../client/src/render/match/matchSceneConfig.ts";
import {
    buildEllipticalCrowdLayout,
    computeEllipticalCurvedMarkingGeometry,
} from "../../../client/src/render/stadium/ellipticalPixiGeometry.ts";
import { createStadiumMetrics } from "../../../client/src/render/stadium/stadiumMetrics.ts";
import { Game } from "../../../shared/game/Game.ts";
import { GameState } from "../../../shared/game/game/GameState.ts";
import { Vector2 } from "../../../shared/game/math/Vector2.ts";
import {
    createField,
    DEFAULT_FIELD_ID,
    isValidFieldId,
    normalizeFieldId,
} from "../../../shared/game/objects/createField.ts";
import { EllipticalField } from "../../../shared/game/objects/EllipticalField.ts";
import { RegularField } from "../../../shared/game/objects/Field.ts";
import {
    SUPPORTED_FIELD_IDS,
    type FieldId,
    type PlayerInput,
    type RoomStatePayload,
} from "../../../shared/protocol.ts";
import { BotManager } from "../bot/BotManager.ts";
import { RoomManager } from "../room/RoomManager.ts";
import {
    MatchManager,
    type AuthenticatedPlayerIdentity,
} from "./MatchManager.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SHADER_DIR = path.resolve(
    __dirname,
    "../../../client/src/render/match/shaders"
);

function makePlayer(idx: number): AuthenticatedPlayerIdentity {
    return {
        playerId: `p-${idx}`,
        userId: `u-${idx}`,
        username: `user_${idx}`,
        displayName: `Player ${idx}`,
    };
}

describe("Stage 5F-B — End-to-End Multi-Field Registration, Lobby, Rendering & Gameplay", () => {
    it("registers both 'regular' and 'elliptical' in factories and handles defaults/unsupported IDs safely", () => {
        assert.deepEqual(SUPPORTED_FIELD_IDS, ["regular", "elliptical"]);
        assert.equal(DEFAULT_FIELD_ID, "regular");

        assert.equal(isValidFieldId("regular"), true);
        assert.equal(isValidFieldId("elliptical"), true);
        assert.equal(isValidFieldId("hexagonal"), false);
        assert.equal(isValidFieldId(""), false);
        assert.equal(isValidFieldId(undefined), false);
        assert.equal(isValidFieldId(null), false);

        assert.equal(normalizeFieldId("regular"), "regular");
        assert.equal(normalizeFieldId("elliptical"), "elliptical");
        assert.equal(normalizeFieldId("unknown"), "regular");
        assert.equal(normalizeFieldId(undefined), "regular");

        const regField = createField("regular");
        const ellField = createField("elliptical");
        const defaultField = createField();
        const fallbackField = createField("unsupported");

        assert.ok(regField instanceof RegularField);
        assert.ok(ellField instanceof EllipticalField);
        assert.ok(defaultField instanceof RegularField);
        assert.ok(fallbackField instanceof RegularField);
        assert.equal(regField.id, "regular");
        assert.equal(ellField.id, "elliptical");

        // Client visual definitions resolve cleanly from both FieldId strings and PlayField instances
        const regVisual = createFieldVisualDefinition("regular");
        const ellVisual = createFieldVisualDefinition("elliptical");
        const ellVisualFromInstance = createFieldVisualDefinition(ellField);
        const fallbackVisual = createFieldVisualDefinition("unsupported");

        assert.equal(regVisual.fieldId, "regular");
        assert.equal(regVisual.shape, "rounded-rectangle");
        assert.equal(ellVisual.fieldId, "elliptical");
        assert.equal(ellVisual.shape, "ellipse");
        assert.equal(ellVisualFromInstance.shape, "ellipse");
        assert.equal(fallbackVisual.fieldId, "regular");
        assert.equal(fallbackVisual.shape, "rounded-rectangle");
    });

    it("supports host switching between Regular and Elliptical, guest read-only protection, optimistic/rapid updates, rollback, and match-start locking", async () => {
        const broadcasts: RoomStatePayload[] = [];
        const rm = new RoomManager({
            hooks: {
                onRoomUpdated: (s) => broadcasts.push(s),
            },
        });
        const host = makePlayer(1);
        const guest = makePlayer(2);

        // Default room uses RegularField
        const defaultRoom = await rm.createRoom(host, {
            roomName: "Galaxy Arena",
            password: "secret",
            maxPlayers: 4,
        });
        assert.equal(defaultRoom.settings.fieldId, "regular");
        await rm.joinRoom(guest, {
            roomName: "Galaxy Arena",
            password: "secret",
        });

        // Guest cannot change field
        assert.throws(
            () => rm.updateSettings(guest.playerId, { fieldId: "elliptical" }),
            /Only the room host/i
        );

        // Host switches to Elliptical -> broadcast propagates to guests
        const switched = rm.updateSettings(host.playerId, {
            fieldId: "elliptical",
        });
        assert.equal(switched.settings.fieldId, "elliptical");
        assert.equal(
            broadcasts[broadcasts.length - 1].settings.fieldId,
            "elliptical"
        );

        // Partial duration/bot update preserves selected elliptical field
        const withRules = rm.updateSettings(host.playerId, {
            durationSeconds: 180,
            fillWithBots: true,
        });
        assert.equal(withRules.settings.fieldId, "elliptical");
        assert.equal(withRules.settings.durationSeconds, 180);
        assert.equal(withRules.settings.fillWithBots, true);

        // LobbyFieldSelectionController: rapid Regular -> Elliptical -> Regular with stale ACK/failure
        const ctrl = new LobbyFieldSelectionController("regular");
        const editable = { canEdit: true, isLeaving: false };
        const req1 = ctrl.beginRequest("elliptical", editable)!;
        assert.equal(ctrl.getDisplayedFieldId(), "elliptical");
        const req2 = ctrl.beginRequest("regular", editable)!;
        assert.equal(ctrl.getDisplayedFieldId(), "regular");

        // req2 completes first, then stale req1 fails and another stale ACK arrives
        assert.deepEqual(ctrl.completeSuccess(req2.seq, "regular"), {
            applied: true,
            isLatest: true,
        });
        assert.deepEqual(ctrl.completeFailure(req1.seq), {
            reverted: false,
            isLatest: false,
        });
        assert.equal(ctrl.getAuthoritativeFieldId(), "regular");
        assert.equal(ctrl.getDisplayedFieldId(), "regular");

        // Rejection rollback reverts cleanly to authoritative field
        const req3 = ctrl.beginRequest("elliptical", editable)!;
        assert.equal(ctrl.getDisplayedFieldId(), "elliptical");
        assert.deepEqual(ctrl.completeFailure(req3.seq), {
            reverted: true,
            isLatest: true,
        });
        assert.equal(ctrl.getDisplayedFieldId(), "regular");

        // Lock field once match starts
        rm.setReady(host.playerId, true);
        rm.setReady(guest.playerId, true);
        const prepared = rm.prepareMatchStart(host.playerId);
        assert.equal(prepared.settings.fieldId, "elliptical");
        rm.markMatchStarted(prepared.roomId, "match-ell-1");
        assert.throws(
            () => rm.updateSettings(host.playerId, { fieldId: "regular" }),
            /locked/i
        );

        rm.shutdown();
    });

    it("preserves elliptical fieldId across room creation, host transfer, match start, disconnect/reconnect, completion, rematch, and room rejoin", async () => {
        const rm = new RoomManager();
        const mm = new MatchManager();
        const host = makePlayer(1);
        const guest = makePlayer(2);
        const late = makePlayer(3);

        // Explicit elliptical room creation
        const room = await rm.createRoom(host, {
            roomName: "Oval Cup",
            password: "secret",
            maxPlayers: 4,
            fieldId: "elliptical",
        });
        assert.equal(room.settings.fieldId, "elliptical");

        await rm.joinRoom(guest, { roomName: "Oval Cup", password: "secret" });
        rm.updateSettings(host.playerId, {
            fillWithBots: true,
            goalLimit: 2,
        });
        rm.setReady(host.playerId, true);
        rm.setReady(guest.playerId, true);

        // Match 1 on EllipticalField
        const prep1 = rm.prepareMatchStart(host.playerId);
        assert.equal(prep1.settings.fieldId, "elliptical");
        const m1 = mm.createMatch(prep1.settings);
        assert.equal(m1.settings.fieldId, "elliptical");
        for (const p of prep1.participants) {
            mm.addPlayer(m1.matchId, p, p.team);
        }
        mm.fillRemainingSlotsWithBots(m1.matchId, prep1.maxPlayers);
        rm.markMatchStarted(room.roomId, m1.matchId);
        mm.startMatch(m1.matchId);

        // Kickoff ball sits at EllipticalField center (700, 440), NOT RegularField (645, 420)
        const snap1 = mm.getCurrentSnapshot(m1.matchId)!;
        assert.equal(snap1.ball.x, 700);
        assert.equal(snap1.ball.y, 440);

        // Client field context resolves identically for both cached join and room fallback
        const resolved1 = resolveClientFieldId({
            cachedJoinFieldId: m1.settings.fieldId,
            explicitFieldId: "regular",
            roomFieldId: "regular",
        });
        assert.equal(resolved1, "elliptical");
        const clientCtx = createClientFieldContext(resolved1);
        assert.equal(clientCtx.fieldId, "elliptical");
        assert.ok(clientCtx.field instanceof EllipticalField);
        assert.equal(clientCtx.fieldVisual.shape, "ellipse");
        assert.equal(clientCtx.fieldVisual.pitch.centerX, 700);
        assert.equal(clientCtx.fieldVisual.pitch.centerY, 440);

        // Temporary disconnect + reconnect preserves elliptical fieldId
        rm.handlePlayerDisconnect(guest.playerId);
        const reconnected = rm.handlePlayerReconnect(guest);
        assert.ok(reconnected);
        assert.equal(reconnected.status, "IN_MATCH");
        assert.equal(reconnected.settings.fieldId, "elliptical");
        const reattached = mm.addPlayer(m1.matchId, guest);
        assert.equal(reattached.match.settings.fieldId, "elliptical");

        // End match -> return to lobby -> elliptical field preserved
        mm.abandonMatch(m1.matchId, "Match 1 finished");
        const backInLobby = rm.handleMatchEnded(m1.matchId);
        assert.ok(backInLobby);
        assert.equal(backInLobby.status, "LOBBY");
        assert.equal(backInLobby.settings.fieldId, "elliptical");

        // Host leaves -> guest becomes host, elliptical field preserved, late joiner sees elliptical
        const hostLeft = rm.leaveRoom(host.playerId);
        assert.equal(hostLeft?.remainingRoom?.hostPlayerId, guest.playerId);
        assert.equal(hostLeft?.remainingRoom?.settings.fieldId, "elliptical");

        const rejoined = await rm.joinRoom(late, {
            roomName: "Oval Cup",
            password: "secret",
        });
        assert.equal(rejoined.settings.fieldId, "elliptical");

        // Rematch preserves elliptical field
        rm.setReady(guest.playerId, true);
        rm.setReady(late.playerId, true);
        const prep2 = rm.prepareMatchStart(guest.playerId);
        assert.equal(prep2.settings.fieldId, "elliptical");
        const m2 = mm.createMatch(prep2.settings);
        assert.equal(m2.settings.fieldId, "elliptical");

        // Unsupported client field candidate safely falls back to valid room/default ID
        assert.equal(
            pickFirstValidFieldId(["invalid-field", "elliptical"]),
            "elliptical"
        );
        assert.equal(
            resolveClientFieldId({
                cachedJoinFieldId: "invalid-field",
                explicitFieldId: undefined,
                roomFieldId: "elliptical",
            }),
            "elliptical"
        );

        mm.shutdown();
        rm.shutdown();
    });

    it("selects the correct WebGL shader specialization and PixiJS fallback geometry for both fields", () => {
        const bakeGlsl = fs.readFileSync(path.join(SHADER_DIR, "bake.glsl"), "utf8");
        const headGlsl = fs.readFileSync(path.join(SHADER_DIR, "head.glsl"), "utf8");
        const floorGlsl = fs.readFileSync(path.join(SHADER_DIR, "floor.glsl"), "utf8");
        const crowdGlsl = fs.readFileSync(path.join(SHADER_DIR, "crowd.glsl"), "utf8");
        const mainGlsl = fs.readFileSync(path.join(SHADER_DIR, "main.glsl"), "utf8");

        const regVisual = createFieldVisualDefinition("regular");
        const ellVisual = createFieldVisualDefinition("elliptical");

        // RegularField unchanged
        assert.deepEqual(regVisual.pitch.halfWidth, DEFAULT_FIELD_VISUAL.pitch.halfWidth);
        assert.equal(isValidVisualDefinition(regVisual), true);
        assert.equal(isValidVisualDefinition(ellVisual), true);

        const regUniforms = buildMatchSceneShaderUniforms(regVisual);
        const ellUniforms = buildMatchSceneShaderUniforms(ellVisual);
        assert.equal(validateMatchSceneShaderUniforms(regUniforms), true);
        assert.equal(validateMatchSceneShaderUniforms(ellUniforms), true);
        assert.equal(regUniforms.elliptical, undefined);
        assert.ok(ellUniforms.elliptical);

        // Compile-time shader specialization
        const regBake = buildBakeShaderSource(bakeGlsl, regVisual);
        const ellBake = buildBakeShaderSource(bakeGlsl, ellVisual);
        const regFrame = buildFrameShaderSource(
            { head: headGlsl, floor: floorGlsl, crowd: crowdGlsl, main: mainGlsl },
            regVisual,
            buildCrowdDefines(regVisual.crowd.seats)
        );
        const ellFrame = buildFrameShaderSource(
            { head: headGlsl, floor: floorGlsl, crowd: crowdGlsl, main: mainGlsl },
            ellVisual,
            buildCrowdDefines(ellVisual.crowd.seats)
        );
        assert.equal(regBake.includes("#define ELLIPTICAL_FIELD"), false);
        assert.equal(regFrame.includes("#define ELLIPTICAL_FIELD"), false);
        assert.equal(ellBake.includes("#define ELLIPTICAL_FIELD 1"), true);
        assert.equal(ellFrame.includes("#define ELLIPTICAL_FIELD 1"), true);

        // PixiJS fallback geometry
        const regMetrics = createStadiumMetrics(regVisual);
        const ellMetrics = createStadiumMetrics(ellVisual);
        assert.equal(regMetrics.shape, "rounded-rectangle");
        assert.equal(regMetrics.elliptical, undefined);
        assert.equal(ellMetrics.shape, "ellipse");
        assert.ok(ellMetrics.elliptical);
        assert.equal(ellMetrics.elliptical.radialAisles.length, 16);
        assert.equal(ellMetrics.elliptical.perimeterLighting.length, 8);

        const ellMarking = computeEllipticalCurvedMarkingGeometry(ellVisual);
        assert.equal(ellMarking.radiusX, 580);
        assert.equal(ellMarking.radiusY, 360);
        const ellCrowd = buildEllipticalCrowdLayout(ellMetrics, ellVisual);
        assert.equal(ellCrowd.seats, 304);
        assert.equal(ellCrowd.rows, 24);
    });

    it("runs bot-filled matches, human controller switching, goal scoring, match completion, and 600-tick stress sims cleanly on both fields", () => {
        const fieldsToTest: readonly FieldId[] = ["regular", "elliptical"];

        for (const fieldId of fieldsToTest) {
            const mm = new MatchManager();
            const created = mm.createMatch({
                fieldId,
                durationSeconds: 300,
                goalLimit: 1,
                fillWithBots: true,
            });
            assert.equal(created.settings.fieldId, fieldId);

            const humanRed = makePlayer(10);
            const humanBlue = makePlayer(20);
            mm.addPlayer(created.matchId, humanRed, "RED");
            mm.addPlayer(created.matchId, humanBlue, "BLUE");
            mm.fillRemainingSlotsWithBots(created.matchId, 6);
            mm.startMatch(created.matchId);

            // Human-to-bot controller switching works on both regular and elliptical fields
            const switchAck = mm.switchPlayerControl(humanRed.playerId);
            assert.equal(
                switchAck.ok,
                true,
                `Expected controller switch to succeed on ${fieldId}, got ${JSON.stringify(switchAck)}`
            );
            if (switchAck.ok) {
                assert.equal(switchAck.isBotEntity, true);
                assert.notEqual(switchAck.controlledEntityId, humanRed.playerId);
            }

            // Drive direct deterministic 60Hz stress simulation (600 ticks = 10s) on the field
            // with full 3v3 BotManager AI + curved-wall recovery, verifying zero NaNs and containment.
            const field = createField(fieldId);
            const game = new Game({ field, goalLimit: 5, matchDuration: 300 });
            const botManager = new BotManager();
            const ids = ["r1", "r2", "r3", "b1", "b2", "b3"];
            ids.forEach((id, i) => game.addPlayer(id, i < 3 ? "RED" : "BLUE"));
            game.resetForKickoff();
            const aiSet = new Set(ids);

            for (let tick = 0; tick < 600; tick++) {
                const inputs = new Map<string, PlayerInput>();
                botManager.updateMatchBots(
                    `stress-${fieldId}`,
                    game,
                    aiSet,
                    inputs,
                    tick,
                    1 / 60
                );
                game.step(1 / 60, inputs);

                const snap = game.getSnapshot();
                assert.ok(
                    Number.isFinite(snap.ball.x) && Number.isFinite(snap.ball.y),
                    `NaN ball on ${fieldId} at tick ${tick}`
                );
                assert.equal(
                    field.isPointInsideArena(game.ball.physicsPosition),
                    true,
                    `Ball escaped ${fieldId} arena at tick ${tick}: (${snap.ball.x}, ${snap.ball.y})`
                );
                for (const p of snap.players) {
                    assert.ok(
                        Number.isFinite(p.x) && Number.isFinite(p.y),
                        `NaN player ${p.id} on ${fieldId} at tick ${tick}`
                    );
                    assert.ok(
                        p.x >= field.worldBounds.minX - 2 &&
                            p.x <= field.worldBounds.maxX + 2 &&
                            p.y >= field.worldBounds.minY - 2 &&
                            p.y <= field.worldBounds.maxY + 2,
                        `Player ${p.id} escaped ${fieldId} bounds at tick ${tick}: (${p.x}, ${p.y})`
                    );
                }
            }
            botManager.cleanupMatch(`stress-${fieldId}`);

            // Explicit goal detection and match completion on this field
            const goalGame = new Game({ field, goalLimit: 1, matchDuration: 300 });
            goalGame.addPlayer("pRed", "RED");
            goalGame.addPlayer("pBlue", "BLUE");
            goalGame.resetForKickoff();
            goalGame.ball.physicsPosition = new Vector2(
                field.rightGoal.lineX - 20,
                field.center.y
            );
            goalGame.ball.velocity = new Vector2(520, 0);
            const emptyInputs = new Map<string, PlayerInput>();
            for (
                let i = 0;
                i < 20 && goalGame.matchState.state === GameState.PLAYING;
                i++
            ) {
                goalGame.step(1 / 60, emptyInputs);
            }
            const afterGoal = goalGame.getSnapshot();
            assert.equal(afterGoal.score.left, 1, `Expected RED goal on ${fieldId}`);
            assert.equal(
                afterGoal.phase,
                GameState.FINISHED,
                `Expected FINISHED after hitting goalLimit=1 on ${fieldId}`
            );

            mm.shutdown();
        }
    });
});

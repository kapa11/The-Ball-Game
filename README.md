# ⚽ The Ball Game

> A fast-paced, top-down 2D physics soccer game built from scratch in TypeScript, powered by a custom WebGL 2 GLSL match arena (with reactive crowd, floodlights & PixiJS 8 fallback), a headless zero-dependency physics engine, self-hosted Better Auth (with email verification & password recovery) + Neon PostgreSQL (Drizzle ORM) durable match history, server-authoritative Node.js / Socket.IO multiplayer with private rooms, 30 Hz lazy snapshot broadcasting, 75 ms interpolation, client-side prediction, C-lite server reconciliation, proximity-blended ball shadow, and server-side geometric Dynamic Triangle bot AI with live Q-key controller switching.

**Live Production App:** [https://the-ball-game-client.vercel.app](https://the-ball-game-client.vercel.app)

![The Ball Game Pitch](docs/gameplay.png)

---

## 🎯 What is This?

**The Ball Game (TBG)** is an arcade-style, physics-driven 2D soccer game inspired by classic multiplayer browser games like HaxBall.

Instead of slapping together a quick prototype inside a monolithic rendering loop, this project is built from first principles:
- **Custom 2D Vector Math & Physics**: Circle-circle elastic collisions, player-player body collisions, momentum conservation with restitution, directional impulse kicking, goal-pocket accessibility, and air-hockey-like wall reflections (`PLAYER_WALL_RESTITUTION = 0.25`, `WALL_RESTITUTION = 0.6`).
- **Strict Separation of Concerns**: Game logic and physics know **nothing** about PixiJS, canvases, or the DOM. The entire simulation runs headless inside [`shared/game/`](shared/game/) and communicates via flat state snapshots.
- **Server-Authoritative Rooms, Matches & Clock**: `RoomManager` manages private password-protected lobbies (team switching, ready states, host-configurable duration & goal limits, host ownership, 30-second disconnect grace windows), while `MatchManager` owns per-match UUIDs, 60 Hz physics ticks, server-timestamp countdown clocks, kick latching, immediate kick/goal broadcasts, and immutable match archives.
- **End-to-End Accounts, Durable Persistence & Match History**: Powered by **self-hosted Better Auth** running inside our Node.js backend (`/api/auth/*`) with Drizzle ORM and **Neon PostgreSQL**. Both HTTP APIs and Socket.IO validate sessions locally through Better Auth without depending on any external authentication domain. Match starts, participant joins/leaves, and idempotent final results are persisted asynchronously without ever blocking the 60 Hz simulation loop.

---

## 📍 Development Progress & Status

| Checkpoint | Status | Description |
|---|:---:|---|
| **Checkpoint 1** | ✅ | **Core Physics & Kinematics**: Player acceleration/deceleration, ball friction, circle collisions with de-penetration, momentum-conserving impulse resolution, and edge-triggered kicking. |
| **Checkpoint 2** | ✅ | **Pitch & Match Rules**: FIFA-scaled pitch geometry, goal net detection, score tracking, match timer, and match lifecycle states (`PLAYING` → `GOAL_SCORED` → `RESETTING` → `FINISHED`). |
| **Checkpoint 3** | ✅ | **Headless Architecture Split**: Simulation completely divorced from PixiJS. Introduction of `PhysicsBody`, `SimulationSnapshot`, decoupled `PlayerInput`, and dedicated renderers. |
| **Checkpoint 4** | ✅ | **Authoritative Multiplayer & Shared Simulation**: Full migration of headless simulation to `shared/game/`, authoritative 60 Hz server loop, 20 Hz snapshot broadcasting, and browser blur/tab-switch input flush. |
| **Checkpoint 5** | ✅ | **Neon Auth & Landing UI**: Integrated `@neondatabase/auth` with a dark, football-themed Vanilla TypeScript Sign In / Sign Up UI, client-side validation, and session persistence. |
| **Checkpoint 6** | ✅ | **Database Schema & End-to-End Player Profiles**: Neon PostgreSQL + Drizzle ORM schema (`players`, `matches`, `match_players`) and migrations, server-side JWKS JWT validation (`jose`), `GET/POST /api/me` profile API, and `ProfileSetupUI`. |
| **Checkpoint 7** | ✅ | **Authenticated Socket.IO & `MatchManager`**: Socket.IO handshake auth binding stable `players.id` UUIDs, explicit per-match `MatchManager` lifecycle (`WAITING` → `PLAYING` → `COMPLETED`/`ABANDONED`), immutable archives, kick latching + immediate kick broadcasts, and authoritative client sprite reconciliation. |
| **Checkpoint 8** | ✅ | **Private Room Management & Graceful Departure**: Server-authoritative `RoomManager` (Room Name + salted `scrypt` password, team switching, ready states, host-only start, 30s reconnect grace), persistent `SocketClient` across Dashboard → Lobby → Game, and unified **Leave Match** teardown. |
| **M5 — Durable Matches, Stadium & Rules** | ✅ | **Durable Match Persistence, History/Results UI, Top-Down Stadium, Goal-Area Physics, Host-Configurable Timer/Goal Limits & Network Resilience**: Async `MatchPersistenceService` with background retries, `GET /api/matches` & `GET /api/matches/:id`, Dashboard Match History, Match Details & Match Results screens, PixiJS stadium with dynamic Mexican-wave crowd & corner floodlights, player goal-area entry + wall bouncing, host-configurable duration/goal limits with live scoreboard HUD, portable DNS/DB resilience (`sslmode=verify-full`, HTTP 503 handling), and **61 passing unit tests across 10 suites**. |
| **M6 — Production Deployment & Self-Hosted Better Auth** | ✅ | **Production Deployment on Vercel, OCI & Neon + Self-Hosted Better Auth Migration**: Backend deployed on OCI Ubuntu behind Caddy HTTPS/WSS (`https://api.roboskope.com`), frontend on Vercel (`https://the-ball-game-client.vercel.app`), migrated from Neon Managed Auth to self-hosted Better Auth (`/api/auth/*`) with Drizzle adapter on Neon `production` PostgreSQL, resolving the Jio DNS obstacle and verified end-to-end across separate devices and Jio Home Wi-Fi. |
| **M7 Part 1 — Reliable Input Transmission** | ✅ | **Bounded Client Input Transmission & Server Stale-Input Protection**: `InputTransmitter` (change-driven sends + 100 ms heartbeat, monotonic `seq`, `kick: false` on heartbeats, 4096-byte WebSocket backpressure guard, immediate blur/visibility neutral flush), server-side `lastInputAtMs` / `lastInputSeq` duplicate & out-of-order rejection, configurable 750 ms per-player stale-input neutralization, reconnect/transition bug fixes, and **71 passing unit tests across 13 suites**. |
| **Email Verification, Password Recovery & Onboarding** | ✅ | **SMTP Auth Flows & Separated Onboarding**: Integrated Nodemailer + Gmail SMTP (`server/src/auth/emailService.ts`) with Better Auth's `sendVerificationEmail` and `sendResetPassword` callbacks, strict frontend callback-URL validation, resend verification & `/reset-password` flows, and separated account registration (email + password only) from post-verification one-time player setup (`ProfileSetupUI`). |
| **UI & WebGL 2 Match Arena Redesign** | ✅ | **Visual Overhaul & Dual-Renderer Pipeline**: Rebuilt all screens around an animated 3D ball + hexagon-wall WebGL backdrop (`BallScene`) with Chakra Petch typography; added a custom WebGL 2 GLSL match arena (`MatchScene` + `Crowd` + `crowdMood` + `matchEnd`) with rolling 3D ball spin, motion trails, goal light waves, reactive crowd mood & win/draw celebrations, while preserving `PixiMatch` as an automatic fallback renderer. |
| **M8 (M8.1a – M8.5) — Network Synchronisation, Prediction & C-lite Reconciliation** | ✅ | **Authoritative Timing, Snapshot Interpolation, Acknowledgements, Local Prediction & Two-Dimensional Reconciliation**: Monotonic server clock (`performance.now()`), per-match `tick` counter & fixed-timestep accumulator (`M8.1a`), buffered `SnapshotInterpolator` with min-filter `clockGap` & goal-pocket clamping (`M8.2`), post-tick `lastProcessedInputSeq` + `InputAckTracker` (`M8.3`), fixed 60 Hz `LocalPlayerPredictor` (`M8.4`), and C-lite two-dimensional `(lastProcessedInputSeq, lastProcessedInputTicks)` reconciliation with `stepIndexInSeq` pruning, wall-clamped decaying `visualOffset`, kickoff/stall seeding, and explicit truncation resync (`M8.5`). |
| **M8.6 (M8.6.1 – M8.6.5 + Approach D) — Performance, 30 Hz Cadence & Proximity-Blended Ball Shadow** | ✅ | **End-to-End Perf Instrumentation, Server Hygiene, Ownership-Safe Rooms, 30 Hz/75 ms Tuning & Proximity-Blended `LocalBallShadow`**: Windowed p50/p95/p99 `ServerPerfMonitor` & `ClientPerfMonitor` (`perf:ping`/`perf:pong` RTT, input-to-ack delay, jitter, event-loop delay, memory, `__tbgDebugMetrics()`) (`M8.6.2`); async `crypto.scrypt` password hashing, lazy snapshot construction, tick-based broadcast scheduling & ownership-token `RoomSocketCoordinator` (`M8.6.3`); 30 Hz server snapshots (every 2 physics ticks) + 75 ms `SnapshotInterpolator` delay (`M8.6.4`); snapshot-relative `LocalBallShadow` with bounded contact de-penetration + **Approach D** C¹ smoothstep & slew-limited (`4.0/s`) proximity blending (`100–220` units) eliminating both local player-ball penetration and remote ghost touches (`M8.6.5`); and **186 passing tests across 26 suites**. |
| **M9 — Multiplayer Bot Matches, Dynamic Triangle AI, Controller Switching & Core Stability** | ✅ | **Bot Slot Filling, Geometric Bot Intelligence, Corner Deadlock Recovery, Server-Authoritative Q-Key Switching & Stability Hardening**: Host-controlled `fillWithBots` lobby setting & runtime-only `bot:<team>:<n>` entities strictly isolated from auth and PostgreSQL (`Phase 1`); server-side Dynamic Triangle AI (`BotManager`: Triangle of Defense incenter, Triangle of Attack shooting cones, rising-edge danger allocation, 5-state FSM, human teammate priority, endline unpin kicks) (`Phase 2`); congestion-gated 4-corner deadlock detection & single-bot yield recovery (`Phase 2.1`); explicit controller ownership (`entityControllers`, `humanControlledEntity`, strict `humanControlEpoch`, `aiControlledEntityIds`, `Human → Entity` reservations), Q-key teammate switching (`match:switchPlayer`), `ClientControlSwitcher`, same-tick `LocalPlayerPredictor.switchEntity()`, `ClientPerfMonitor.resetInputAckTracking()`, `SocketClient` join hydration, and dual-renderer highlight parity (`Phase 3`); plus malformed HTTP URL `400` hardening (`parseRequestUrl`) and sub-stepped high-speed ball containment (`Ball.MAX_SPEED = 750`, `CollisionSystem.advanceBallWithBoundaries`, out-of-bounds recovery), verified by **252 passing tests across 42 suites**. |
| **Next Milestones** | 🎯 *(Up Next)* | **Player-to-Player Overlap Refinement, Crowd Audio Integration (`StadiumEventBus`), Optional Half-Time / Side-Swap, and End-to-End Browser Tests**. |

---

## 🏗️ Architecture & Simulation Pipeline

The application cleanly separates responsibilities across **Authentication & Profiles**, **Persistent SocketClient**, **Private Room Management (`RoomManager` + `RoomSocketCoordinator`)**, **Match Lifecycle & Persistence (`MatchManager` + `MatchPersistenceService`)**, **Headless Simulation (`shared/game/`)**, **Client Network Synchronisation (`SnapshotInterpolator`, `InputAckTracker`, `LocalPlayerPredictor`, `LocalBallShadow`, `ClientPerfMonitor`)**, and **Dual-Renderer Match & Stadium Presentation (`MatchScene` WebGL 2 + `PixiMatch` Fallback)**.

```
  [Browser Client]
  ┌─────────────────────────────────────────────────────────────────────┐
  │ 1. Bootstrap (main.ts) + BallScene WebGL Backdrop                   │
  │    auth.getSession() ──► GET /api/me ──► AuthUI / ProfileSetupUI    │
  │      (Email Verification + Password Reset + One-Time Player Setup)  │
  │                                  │ (Verified PlayerProfile)         │
  │                                  ▼                                  │
  │ 2. DashboardUI ──► Persistent SocketClient (Better Auth Bearer/Cookie)│
  │      ├── Create / Join Private Room (Room Name + Room Password)     │
  │      └── MatchHistoryPanel (GET /api/matches) ──► MatchDetailUI     │
  │      │                                                              │
  │      ▼                                                              │
  │ 3. RoomLobbyUI (Roster, RED/BLUE teams, Ready, Host Rules & Bots)   │
  │      │ Host clicks Start Match (room:startMatch, settings locked)   │
  │      ▼                                                              │
  │ 4. GameClient                                                       │
  │      ├── InputTransmitter (change-driven + 100 ms heartbeat + epoch)│
  │      ├── ClientControlSwitcher (KeyQ -> match:switchPlayer resync)  │
  │      ├── SnapshotInterpolator (75 ms buffer for remotes & far ball) │
  │      ├── LocalPlayerPredictor (60 Hz prediction + C-lite (seq,ticks)│
  │      │     reconciliation + same-tick switchEntity + visualOffset)  │
  │      ├── LocalBallShadow (snapshot-relative shadow + bounded contact│
  │      │     de-penetration + Approach D proximity-blended timeline)  │
  │      ├── ClientPerfMonitor (perf:ping RTT, ack delay, jitter)       │
  │      └── MatchScene (WebGL 2 GLSL Arena) / PixiMatch (PixiJS 8      │
  │            fallback) + Highlight Ring + Scoreboard & Top-Right HUD  │
  │      │ Match completes (celebration overlay) / abandoned            │
  │      ▼                                                              │
  │ 5. MatchResultsUI (GET /api/matches/:id authoritative summary)      │
  └──────────────────────────┬──────────────────────────────────────────┘
                             │ Persistent Authenticated Socket.IO & HTTP
                             │ (https://api.roboskope.com)
                             ▼
  [Node.js Authoritative Server]                   [Neon PostgreSQL]
  ┌─────────────────────────────────────────┐      ┌───────────────────┐
  │ Self-Hosted Better Auth (/api/auth/*)   │─────►│ user, session,    │
  │   - Drizzle adapter + bearer() plugin   │      │ account,          │
  │   - Gmail SMTP verification & reset     │      │ verification      │
  │   - In-process session validation       │      ├───────────────────┤
  │ HTTP API (/api/me, /api/matches/:id?)   │─────►│ players           │
  │   - Better Auth Bearer/Cookie auth      │      │ matches           │
  │   - Bounded DB retries & HTTP 503       │      │ match_players     │
  │                                         │      └───────────────────┘
  │ Portable DNS/DB Layer (dnsResilience)   │               ▲
  │   - 45s TTL DNS cache + resolve4        │               │ Async
  │   - Explicit sslmode=verify-full        │               │ serialized
  │                                         │               │ writes
  │ RoomManager + RoomSocketCoordinator     │               │
  │   - Private rooms, async scrypt passwds │      ┌────────┴──────────┐
  │   - Ownership tokens & idempotent disc. │      │ MatchPersistence  │
  │   - Host-only duration & goal settings  │      │ Service (retries  │
  │   - Teams, ready, 30s reconnect grace   │      │ + bg recovery)    │
  │ MatchManager (<matchId> channels)       │──────┘
  │   - Monotonic 60 Hz accumulator & tick  │
  │   - 30 Hz lazy tick-based broadcasts    │
  │   - BotManager (Dynamic Triangle AI +   │
  │     4-corner deadlock recovery)         │
  │   - Controller ownership, reservations  │
  │     & Q-key switching (controlEpoch)    │
  │   - Seq validation & 750ms stale timeout│
  │   - (lastProcessedInputSeq, Ticks) acks │
  │   - Goal limit & time expiry completion │
  │   - Kick latching & immediate broadcast │
  │   - ServerPerfMonitor (EL delay, p95/99)│
  └─────────────────────────────────────────┘
```

### 1. Authentication, Profiles & Network Resilience (`server/src/auth/`, `server/src/net/`, `server/src/api/`)
- **Self-Hosted Better Auth (`server/src/auth/authCore.ts`, `server/src/auth/betterAuth.ts`, `client/src/auth/auth.ts`)**:
  - Previously, TBG used Neon Managed Auth (`@neondatabase/auth`), where browsers contacted `*.neonauth.*.aws.neon.tech` directly and the backend verified JWTs against a remote JWKS endpoint via `jose`. Following persistent DNS resolution failures on tested Jio networks (see [Section 10](#10-troubleshooting-jio-dns-resolution-issue-and-architectural-resolution)), authentication was migrated to **self-hosted Better Auth** running inside the existing Node.js backend at `/api/auth/*` (`https://api.roboskope.com/api/auth/*` in production).
  - Uses Better Auth's PostgreSQL Drizzle adapter (`drizzleAdapter(db, { provider: "pg" })`), UUID primary keys (`crypto.randomUUID()`), default `scrypt` password hashing, and the `bearer()` plugin alongside `HttpOnly` cookies (`SameSite=none; Secure` for cross-origin HTTPS production; `SameSite=lax` for local HTTP).
  - `validateSession()` validates Bearer tokens and session cookies **locally in-process** through Better Auth—no remote JWKS requests remain. Distinguishes invalid/expired/missing sessions (`401`) from transient database outages (`AuthServiceUnavailableError` → `503`) and missing config (`AuthConfigurationError`).
  - **Email Verification, Password Recovery & Separated Onboarding (`server/src/auth/emailService.ts`, `client/src/auth/AuthUI.ts`, `ProfileSetupUI.ts`)**: Uses Nodemailer with Gmail SMTP (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`) to power Better Auth's `sendVerificationEmail` and `sendResetPassword` callbacks, normalizing all redirect links against the trusted `CLIENT_ORIGIN`. Account signup asks only for email and password, sends a verification link (with resend support and a `/reset-password` recovery flow), and collects display name and username once in `ProfileSetupUI` after first verified sign-in.
- **Portable DNS & PostgreSQL Resilience (`server/src/net/dnsResilience.ts`, `server/src/db/client.ts`)**: Uses a portable short-TTL DNS cache (45s, zero hardcoded IPs) with `dns.resolve4` and dual-stack `lookupAny` fallback, immediate cache invalidation on socket errors, a custom resilient `net.Socket` stream for `pg.Pool`, explicit `sslmode=verify-full` normalization (eliminating `pg-connection-string` deprecation warnings without weakening TLS), and bounded retries for idempotent DB reads (returning `503` if persistently unavailable).
- **Profile & Match APIs (`server/src/api/profile.ts`, `server/src/api/matches.ts`)**:
  - `GET/POST /api/me`: Derives `userId` strictly from the verified Better Auth session (Bearer token or cookie) with full validation (`400`, `401`, `404`, `409` for PG `23505`, `413`, `503`).
  - `GET /api/matches?limit=&offset=`: Paginated newest-first match history for the authenticated player (no N+1 queries).
  - `GET /api/matches/:id`: Authoritative match detail with participant roster, teams, and join/leave timestamps (UUID validation `400`, missing `404`, non-participant `403`).

### 2. Private Room Management, Ownership Concurrency & Host-Configurable Match Rules (`server/src/room/RoomManager.ts`, `RoomSocketCoordinator.ts`)
- **Private Rooms Only**: Created and joined strictly by unique **Room Name** and salted asynchronous `crypto.scrypt` **Room Password** (`timingSafeEqual`), keeping password hashing off the Node.js event loop.
- **Ownership-Token Concurrency Safety (`RoomSocketCoordinator.ts`)**: Assigns each socket connection a monotonic ownership token so rapid socket takeovers, concurrent `room:create`/`room:join` requests during async password hashing, and out-of-order disconnects can never mutate or destroy a newer socket's room membership or grace timer, with strictly idempotent disconnect handling.
- **Host-Configurable Match Limits**: Rooms default to **5 minutes** (`300s`) and **5 goals**. The host can adjust duration (`1–30 min`) and goal limit (`1–20` goals) in the lobby via `room:updateSettings`; settings are validated server-side, synced to all room members via `room:state`, preserved on reconnect, and locked once the match starts.
- **Disconnect Grace Window vs. Voluntary Departure**:
  - Unexpected disconnects preserve membership, team, and ready state for **30 seconds**, automatically restoring the player (and current match clock/score) on reconnect.
  - Clicking **Leave Match** (in the lobby or during gameplay) or signing out sends `room:leave`, immediately removing room and match membership without invoking the grace window.

### 3. Authoritative `MatchManager` & Durable `MatchPersistenceService` (`server/src/match/`)
- **Server-Authoritative Clock & Dual End Conditions**: `MatchManager` tracks elapsed time directly from server timestamps (`startedAt`), broadcasting `remainingSeconds`, `durationSeconds`, and `goalLimit` inside existing snapshots. A match ends deterministically as soon as **RED reaches the goal limit**, **BLUE reaches the goal limit**, or **time expires**—emitting the final `FINISHED` snapshot once and finalizing exactly once.
- **30 Hz Tick-Aligned Lazy Broadcasts & Immediate Kick/Goal Events**: Authoritative physics ticks at **60 Hz**, while snapshots are constructed lazily only when broadcast—every **2nd physics tick (30 Hz)** for periodic updates, plus immediate event-driven broadcasts on latched rising-edge kicks, goals, and match completion (without duplicating periodic broadcasts on the same tick).
- **Non-Blocking Durable Persistence (`MatchPersistenceService.ts`)**: Serializes DB writes per `matchId` asynchronously off the 60 Hz tick loop (`recordMatchStart`, `recordParticipantLeft`, `recordParticipantRejoined`, idempotent `finalizeMatch`). Retains immutable `MatchArchiveRecord`s in `MatchManager` until DB finalization succeeds, with bounded exponential retries and a periodic background recovery timer.

### 4. WebGL 2 Match Arena, PixiJS Fallback & Responsive UI (`client/src/render/match/`, `client/src/render/stadium/`, `client/src/scene/`, `client/src/GameClient.ts`, `client/src/main.ts`)
- **Primary WebGL 2 GLSL Match Arena (`client/src/render/match/MatchScene.ts`, `Crowd.ts`, `crowdMood.ts`, `shaders/*.glsl`)**: Renders the pitch, glowing markings (baked once via `bake.glsl`), players with directional facing and motion trails, a physically rolling 3D-shaded ball, expanding goal light waves, and a reactive crowd texture that tracks ball excitement, celebrates goals, and reacts to win/draw finishes (`client/src/matches/matchEnd.ts`), with automatic resolution scaling on slower GPUs.
- **Automatic PixiJS 8 Fallback (`client/src/render/PixiMatch.ts`, `client/src/render/stadium/`)**: When WebGL 2 is unavailable or context is lost, `GameClient` downloads PixiJS on demand and switches to `PixiMatch`, rendering the layered top-down stadium (`backgroundLayer` → `fieldRenderer` → `entitiesLayer` → `lightingOverlay`) with baked procedural crowd Mexican waves (`CrowdRenderer.ts`) and corner floodlights (`StadiumLightingRenderer.ts`). Both renderers consume the exact same composed display snapshot from `LocalBallShadow.composeSnapshot(LocalPlayerPredictor.composeSnapshot(interpolatedSnapshot))`.
- **Menu WebGL Backdrop & Redesigned UI (`client/src/scene/BallScene.ts`, `background.ts`, `client/src/ui/`)**: Auth, Profile Setup, Dashboard, Lobby, Match History, and Match Details share a dark Chakra Petch interface floating over an animated 3D ball and hexagon-wall backdrop (`BallScene`), with `StadiumEventBus` exposing decoupled match event hooks (`GOAL_SCORED`, `MATCH_KICKOFF`, `HIGH_DANGER_ATTACK`, `MATCH_FINISHED`) for future audio integration.
- **Non-Overlapping Live Scoreboard & HUD**: A unified fixed `.tbg-game-topbar` keeps the live scoreboard (RED/ORANGE score, authoritative `MM:SS` countdown, goal limit, BLUE score) centered and the player HUD (`Room`, `Leave Match`, `Sign Out`) anchored top-right with responsive 2-row stacking on narrow viewports.

### 5. M7 Part 1 — Reliable Input Transmission & Stale-Input Protection (`client/src/input/`, `server/src/match/MatchManager.ts`)
To prevent stuck-movement bugs caused by unthrottled render-frame input flooding (`60–144+ Hz`) and indefinite server directional-input retention, M7 Part 1 introduced bounded, sequenced input transmission and server-side stale-input protection:

- **Client (`client/src/input/InputTransmitter.ts`, `Input.ts`, `SocketClient.ts`, `GameClient.ts`)**:
  - **Change-Driven + 100 ms Heartbeat:** `InputTransmitter` sends input immediately whenever effective input state changes (key press, key release, or edge-triggered kick) and emits a `100 ms` heartbeat while playing so held directions stay fresh without flooding the WebSocket.
  - **Monotonic Sequence Numbers (`seq`):** Every transmitted input packet carries a monotonically increasing positive integer `seq`.
  - **Safe Kick Semantics:** Heartbeats explicitly transmit `kick: false`, ensuring kicks remain strictly edge-triggered and are never re-activated by heartbeats.
  - **Focus-Loss & Visibility Flush:** `Input.ts` supports an `onClearKeys` callback (firing on `window` `blur` and `document` `visibilitychange` when hidden) so `GameClient` immediately transmits a neutral input packet without waiting for `requestAnimationFrame`, plus `Input.reset()` to clear local held keys on disconnect.
  - **WebSocket Backpressure Protection:** `SocketClient.sendInput()` skips redundant heartbeats when WebSocket `bufferedAmount > 4096` bytes so stale packets do not pile up in FIFO buffers (state changes and neutral flushes bypass this drop and are always sent).
- **Server (`server/src/match/MatchManager.ts`, `server/src/index.ts`)**:
  - Tracks per-player `lastInputAtMs` and `lastInputSeq` on each active match.
  - Rejects invalid, duplicate (`seq === prevSeq`), and out-of-order (`seq < prevSeq`) sequence numbers.
  - Independently neutralizes directional movement (`up`/`down`/`left`/`right = false`) for any player with no valid input for **750 ms** (configurable via `staleInputTimeoutMs`).
- **Code Review Fixes Implemented**:
  - *Fast reconnect / second-tab takeover:* `MatchManager.addPlayer()` now resets `lastInputSeq`, `lastInputAtMs`, `lastRawKickState`, and neutralizes `inputs` when an existing participant reconnects, preventing a fresh client starting at `seq = 1` from having its inputs silently rejected.
  - *Match transitions:* `GameClient` initializes `InputTransmitter` before Socket.IO listeners, calls `inputTransmitter.resetState()` in `onMatchJoined` and `onMatchStarted`, and calls `input.reset()` in `onDisconnect`.

### 6. M8 — Network Synchronisation, Snapshot Interpolation, Client Prediction, C-lite Reconciliation & M8.6 Performance / Proximity-Blended Ball Shadow

Building on M7 Part 1's reliable input transmission, **M8 (M8.1a – M8.6.5 + Approach D)** completes TBG's responsive multiplayer synchronisation pipeline while keeping physics, collisions, ball movement, goals, and scoring 100% server-authoritative:

- **M8.1a — Monotonic Server Simulation Timing (`server/src/match/MatchManager.ts`)**:
  - Decouples simulation scheduling, snapshot cadence, elapsed match clocks, and stale-input timeouts from wall-clock `Date.now()` by using Node's monotonic `performance.now()` (retaining `Date.now()` strictly for database timestamps).
  - Drives each active match with an independent fixed-timestep `1/60 s` accumulator (`advanceMatchClock`) capped at `maxCatchUpSteps = 5` per callback (resetting excess accumulated time to `0` on severe stalls to prevent spiral-of-death bursts), stamps every snapshot with a 1-based monotonic `tick` counter and `serverTimeMs`, and records per-match timing telemetry (`getMatchTimingTelemetry()`).
- **M8.2 — Client-Side Snapshot Interpolation (`client/src/network/SnapshotInterpolator.ts`)**:
  - Buffers authoritative server snapshots in strict `tick` order (rejecting duplicates and out-of-order packets without mutating inputs) and renders remote players (and the ball when far from the local player) smoothly behind the estimated server timeline (**75 ms** default delay after M8.6.4 tuning, down from the initial 100 ms).
  - Cancels unrelated client/server `performance.now()` epochs using a conservative min-filter `clockGap`, enforces a strictly non-decreasing `renderTimeMs`, snaps cleanly across phase transitions and teleports (`> 150` units), and caps forward extrapolation at `60 ms` with exact pitch and goal-pocket boundary clamping.
- **M8.3 — Server-Processed Input Acknowledgements (`server/src/match/MatchManager.ts`, `client/src/network/InputAckTracker.ts`)**:
  - Distinguishes the latest received sequence (`lastInputSeq`) from the latest simulation-processed sequence (`lastProcessedInputSeq`), advancing per-player acknowledgements only **after** `Game.update()` consumes non-stale inputs.
  - Stale-neutralized inputs discard latched kicks (`playerInput.kick = false`) without advancing `lastProcessedInputSeq`. `InputAckTracker` tracks local-player acknowledgements monotonically on the client.
- **M8.4 & M8.5 (C-lite) — Local-Player Prediction, Two-Dimensional Reconciliation & Smooth Visual Correction (`client/src/network/LocalPlayerPredictor.ts`, `server/src/match/MatchManager.ts`)**:
  - **Local Prediction:** `LocalPlayerPredictor` simulates only the local player's movement at fixed `dt = 1/60 s` using the shared `Player.update()` and `CollisionSystem.resolveBodyBoundaryCollision()` logic (never predicting kicks, ball physics, or remote players), composing a non-mutating display snapshot shared by both `MatchScene` and `PixiMatch`.
  - **C-lite Two-Dimensional Acknowledgement (`(lastProcessedInputSeq, lastProcessedInputTicks)`):** Because `InputTransmitter` sends change-driven packets plus `100 ms` heartbeats (rather than 60 Hz per-tick packets), sequence-only pruning (`entry.seq <= ackSeq`) would drop unsimulated steps or collapse on low-RTT links. Instead, the server tracks `lastProcessedInputTicks`—how many `PLAYING` simulation ticks have executed under `lastProcessedInputSeq` (starting at `1` on new sequences and post-kickoff ticks, freezing when stale, resetting to `0` during `GOAL_SCORED`/`RESETTING` and reconnects)—with **zero extra client→server packets**.
  - **Exact Per-Sequence Pruning & Oldest-First Replay:** Each client `PredictedStepEntry` records `(seq, stepIndexInSeq, input, timestampMs)`. On each valid newer `snapshot.tick`, the predictor discards only entries satisfying `entry.seq < ackSeq || (entry.seq === ackSeq && entry.stepIndexInSeq <= ackTicks)` (never discarding `entry.seq > ackSeq`), resets simulation state to authoritative `(x, y, vx, vy)` while preserving `accumulatorSec`, and replays oldest-first `inputHistory[0..maxReplaySteps)`.
  - **Clamped Decaying Visual Correction & Edge Safety:** Differences from dynamic collisions or network jitter are stored in a separate `visualOffset` anchored to the boundary-clamped prior rendered position (preventing phantom behind-the-wall offsets), decaying exponentially (`14 / s`) to exact `0` (or snapping immediately above `120` units). Hard snaps (initial sync, identity/team change, kickoff transitions) and browser tab suspensions seed `(lastRecordedSeq, lastRecordedStepIndexInSeq)` from the authoritative pair, malformed acks/ticks are rejected conservatively, and non-`PLAYING` kicks are cleared without triggering out-of-band broadcasts.
- **M8.6 (M8.6.1 – M8.6.5 + Approach D) — Performance Instrumentation, Server Hygiene, 30 Hz Cadence & Proximity-Blended Local Ball Shadow**:
  - **M8.6.2 — Performance Instrumentation (`shared/metrics/WindowedStats.ts`, `server/src/metrics/ServerPerfMonitor.ts`, `client/src/network/ClientPerfMonitor.ts`):** Added ring-buffer windowed p50/p95/p99 statistics for server tick duration, scheduling delay, `perf_hooks.monitorEventLoopDelay()`, actual broadcast intervals, snapshot emit duration, and RSS/heap memory, paired with epoch-independent client `perf:ping`/`perf:pong` RTT, input-to-acknowledgement delay, snapshot arrival jitter, predictor/interpolator/ball-shadow metrics, and dev/opt-in `window.__tbgDebugMetrics()` inspection.
  - **M8.6.3 — Server Performance Hygiene & Ownership-Safe Rooms (`server/src/room/RoomManager.ts`, `RoomSocketCoordinator.ts`, `server/src/match/MatchManager.ts`):** Replaced synchronous `scryptSync` with async `crypto.scrypt` so password hashing never stalls the 60 Hz simulation loop, made snapshot construction lazy (allocating only on broadcast ticks), switched periodic broadcasting to strict tick-count alignment, and introduced monotonic socket ownership tokens in `RoomSocketCoordinator` + `RoomManager` so stale async room operations and takeovers can never corrupt newer socket memberships or grace timers.
  - **M8.6.4 — 30 Hz Snapshot Cadence & 75 ms Interpolation Tuning (`MatchManager.ts`, `SnapshotInterpolator.ts`):** Upgraded server broadcasting from 20 Hz to **30 Hz** (every 2nd physics tick at 60 Hz, ~33.33 ms interval) with monotonic catch-up timestamp reconstruction, and tuned `SnapshotInterpolator` to a **75 ms** interpolation delay (`60 ms` extrapolation cap) with `PLAYING`-only `extrapolationRatio` telemetry.
  - **M8.6.5 + Approach D — `LocalBallShadow` & Proximity-Blended Ball Timeline (`client/src/network/LocalBallShadow.ts`):** Eliminated both local player-ball visual overlap (caused by comparing a predicted local player against a 75 ms-delayed ball) and remote-player "ghost touches" (caused by rendering a fresh ball while remote players remain on the 75 ms interpolated timeline):
    - *Fresh Snapshot-Relative Ball Shadow:* Syncs from the freshest authoritative server ball snapshot, advances via snapshot-relative elapsed time (`nowMs - lastSnapshotRecvAtMs`, capped at `maxPredictionMs = 100 ms`) using fixed `1/60 s` shared `Ball.update()` + `CollisionSystem.resolveBallBoundaryCollision()` steps plus non-mutating sub-step remainder preview (consistent across 60 Hz, 60.5 Hz, 120 Hz, and variable refresh rates), and separates authoritative `visualOffset` from bounded visual-only local contact de-penetration (`contactOffset <= 25` units, zero speculative velocity impulse, zero high-RTT ratcheting).
    - *Approach D Proximity-Blended Timeline:* Dynamically computes `shadowBlendAlpha` from the distance between the predicted local player and the fresh shadow ball (`simPreview`, excluding `contactOffset`) using C¹ Hermite `smoothstep` over `[blendInnerRadius = 100, blendOuterRadius = 220]` with slew-rate limiting (`blendMaxRatePerSec = 4.0`, 250 ms full ramp). At `dist >= 220` (`alpha = 0.0`), renders `interpolatedSnapshot.ball` verbatim so remote touches match remote players on the 75 ms timeline; at `dist <= 100` (`alpha = 1.0`), renders pure `LocalBallShadow` so local dribbling stays penetration-free; in between (`0 < alpha < 1`), smoothly blends position and velocity with `alpha`-independent goalpost-corner clamping, close-range `GOAL_SCORED` continuity, and cross-pitch teleport guards.

### 7. M9 — Multiplayer Bot Matches, Dynamic Triangle AI, Controller Switching & Core Stability

**M9** adds AI-controlled teammates and opponents across **1v1, 2v2, and 3v3** private rooms, live **Q-key** controller switching between a human's current body and eligible AI teammates, and two core server/physics stability fixes—all while preserving the existing server-authoritative simulation and requiring **zero database schema changes**:

- **Phase 1 — Room Bot Toggle, Runtime-Only Bot Identities & Persistence Isolation (`RoomManager.ts`, `RoomLobbyUI.ts`, `MatchManager.ts`, `MatchPersistenceService.ts`, `matchRepository.ts`, `shared/game/Game.ts`)**:
  - **Host-Controlled Lobby Setting:** Added `fillWithBots: boolean` (default `false`) to `MatchSettings` and `room:updateSettings`. Only the room host can toggle it while in `LOBBY` state; changes broadcast immediately via `room:state`, display `"Bot (joins on start)"` placeholders for guests and hosts, and lock when the match starts.
  - **Flexible Start Rules & Balanced Spawning:** When `fillWithBots` is enabled, a match can start with **1 or more ready connected humans** (including solo practice or co-op on one team). At match start, `MatchManager.fillRemainingSlotsWithBots()` populates every remaining open RED/BLUE slot up to `maxPlayers` (2, 4, or 6) with deterministic runtime-only entities (`bot:red:1`, `bot:blue:1`, etc.), and `Game.positionTeamForKickoff()` places 1v1, 2v2, and 3v3 squads in symmetric non-overlapping formations.
  - **Zero Database Footprint & Connected-Human Abandonment:** Bots are never created as auth or player records, never enter `playerToMatchId`, and are excluded from PostgreSQL at three independent layers (`index.ts`, `MatchPersistenceService.ts`, and `DrizzleMatchPersistenceStore`). Match abandonment depends strictly on **connected human count** (leaving a room of only bots immediately abandons the match).

- **Phase 2 — Geometric Dynamic Triangle Bot AI (`server/src/bot/BotManager.ts`)**:
  - Runs strictly on the server inside `MatchManager.stepMatch()` immediately before `Game.step()`, generating standard 8-directional `PlayerInput` objects (`up`, `down`, `left`, `right`, `kick`) exclusively for entities currently in `aiControlledEntityIds` (zero browser/PixiJS dependencies, ~0.02 ms/tick for 6 bots).
  - **Triangle of Defense (`(ownGoalTop, ownGoalBottom, Ball)`):** Defenders compute the triangle's exact geometric incenter (`computeTriangleIncenter`) biased toward own goal center (`defenseGoalBias = 0.30`) and clamped within `maxDefensiveRadius = 150`, naturally shading the near post while safely handling degenerate goal-line/goal-pocket ball positions.
  - **Triangle of Attack & Shooting Cones (`(oppGoalTop, oppGoalBottom, Ball)`):** Attackers position behind the ball along the goal vector (`computeAttackTarget`), evaluate the exact inset goalpost cone (`evaluateShootingAngle`, `shootingAlignmentToleranceRad = 0.35 rad`), shoot decisively when aligned forward, and strictly avoid own-goal kicks (`wouldShootTowardOwnGoal`). For balls pressed flush against a team's own endline outside the goal mouth, `canExecuteEndlineUnpinKick()` permits narrowly scoped lateral/inward unpin kicks away from the own goal mouth without weakening own-goal guards.
  - **Dynamic Role Allocation & 5-State FSM:** Allocates `PRESS_ATTACK`, `GOALKEEPER_SWEEPER`, `CLEAR_BALL`, `SUPPORT_SPACING`, and `RECOVER` dynamically across 1, 2, or 3 bots per team (no permanent goalkeeper lock) every `roleUpdateIntervalTicks = 10` ticks—plus immediate reallocation on the **rising edge** of entering `defensiveDangerRadius = 240` (`wasInDangerZone`), control-ownership changes, or corner recovery transitions—with `roleHysteresisDistance = 40`, human teammate attacking priority (`humanPriorityRadius = 240`), centerline flank hysteresis (`35` px band), and minimum teammate separation (`75` px).

- **Phase 2.1 — Congestion-Gated Corner Deadlock Recovery (`server/src/bot/BotManager.ts`)**:
  - **Four-Corner Detection & Congestion Gating:** Detects all four pitch corners (`TOP_LEFT`, `TOP_RIGHT`, `BOTTOM_LEFT`, `BOTTOM_RIGHT`) using `Field`, `Ball`, and `Player` constants (`cornerDangerMargin = 70`). Tracks trapped duration strictly on active `PLAYING` simulation ticks **only while corner congestion exists** (`>= 2` entities within `cornerCongestionRadius = 100`, including `>= 1` AI bot)—ensuring a stationary ball in an empty far corner never accumulates false deadlock ticks while players sprint toward it.
  - **Single-Bot Yield & Retreat:** When the ball remains within `1.5 × Ball.BALL_RADIUS` (`15` units) of its anchor for `180` continuous congested ticks (`3.0 s` at 60 Hz), `selectCornerYieldBot()` scores congested AI bots by unfavourability (distance, corner-pin alignment, wrong-side penalty, endline-pin bias, own-goal hazard) and assigns **exactly one** bot to the `RECOVER` role (`kick = false`, excluded from normal role reallocation, retreating toward an open-pitch inward waypoint `175` units away), while the remaining bot(s) stay free to challenge and clear (briefly stepping clear of the rebound path immediately after a corner wall-unpin kick).
  - **Clean Completion & Cooldown:** Recovery ends immediately when the ball leaves the corner danger region, moves `>= 40` units from the trapped anchor, a human switches control into the yielding bot, or the `120`-tick (`2.0 s`) timeout expires—resetting deadlock tracking, forcing immediate role reallocation, and starting a `150`-tick (`2.5 s`) re-trigger cooldown. Never triggers during `GOAL_SCORED`, `RESETTING`, `FINISHED`, or kickoff reaction delay.

- **Phase 3 — Server-Authoritative Controller Switching (`MatchManager.ts`, `matchSocketHandlers.ts`, `ClientControlSwitcher.ts`, `GameClient.ts`, `SocketClient.ts`, `LocalPlayerPredictor.ts`, `ClientPerfMonitor.ts`, `LocalBallShadow.ts`, `PlayerRenderer.ts`, `main.ts`)**:
  - **Explicit Ownership Architecture:** Every active simulation entity in `MatchManager` has an authoritative controller in `entityControllers` (`HUMAN` or `BOT`), kept strictly synchronized with `humanControlledEntity` (bijection per connected human), `aiControlledEntityIds` (strictly matching `type === "BOT"`), and a monotonic `humanControlEpoch`. Entities are never recreated, deleted, or teleported on switch—only controller ownership and per-entity input tracking change.
  - **Concurrency, Reservations & Strict Epochs:** Pressing **Q** (`KeyQ` edge-triggered) invokes `match:switchPlayer` (active-socket-gated in `matchSocketHandlers.ts`; any client-supplied entity IDs are ignored). The server acquires reservations in strict `Human → Entity` order (`humanSwitchReservations` → `entitySwitchReservations`, always released in `try / finally`), selects the closest eligible AI-controlled teammate to the ball, revalidates match phase/team/ownership, atomically swaps control, increments `humanControlEpoch`, and resets per-entity input/ack state (`150 ms` anti-spam cooldown). Once `currentEpoch > 0`, `updatePlayerInput()` rejects omitted or stale `controlEpoch` values.
  - **Disconnect, Reconnect & Cross-Switch Cleanup:** Disconnecting while controlling a bot immediately returns that bot to AI control and releases all reservations; with bots on, the computer temporarily plays a disconnected human's own entity during their 30-second reconnect grace window, while voluntarily leaving or letting the grace window expire removes that human's original entity cleanly (once no connected teammate is controlling it). Without bots, a departed human's entity leaves the pitch immediately upon release. A match with no connected human stays open while its room still holds a reconnect slot (30 seconds), and ends at once with `"All players left"` when the last player chooses to leave. Reconnecting validates entity availability atomically before marking a player connected and hydrates authoritative `controlledEntityId` and `controlEpoch` via `matchJoined` (cached by `SocketClient.getLastMatchJoined()` even when `GameClient` mounts asynchronously).
  - **Client Resync & Visual Feedback:** `ClientControlSwitcher` (shared by `GameClient.requestPlayerSwitch()` and automated tests) coordinates `InputTransmitter.resetState()`, `InputAckTracker.reset()`, `ClientPerfMonitor.resetInputAckTracking()` (clearing the ack sequence watermark while preserving RTT/jitter history), `LocalPlayerPredictor.switchEntity()` (immediately reseeding the new entity even on the exact same reconciled snapshot tick), and `LocalBallShadow.notifyLocalPlayerSwitched()`. Both WebGL `MatchScene` (`uMen.w === 1`) and PixiJS `PlayerRenderer` (white highlight ring) highlight the actively controlled entity, and the top-right HUD displays the `[Q] Switch` indicator strictly when the local player's team actually has an AI teammate slot.

- **Core Stability Hardening (`server/src/api/http.ts`, `index.ts`, `matches.ts`, `profile.ts`, `shared/game/objects/Ball.ts`, `Field.ts`, `CollisionSystem.ts`, `Game.ts`, `LocalBallShadow.ts`)**:
  - **Malformed HTTP URL Protection:** Added `parseRequestUrl()` across all HTTP entrypoints (`index.ts`, `matches.ts`, `profile.ts`) plus a top-level `try/catch` around Node's `createServer` callback so requests like `//` or invalid percent-encodings return clean **HTTP 400** responses instead of throwing uncaught `TypeError [ERR_INVALID_URL]` and shutting down the server.
  - **High-Speed Ball Wall-Tunneling Prevention & Out-of-Bounds Recovery:** Capped ball velocity at `Ball.MAX_SPEED = 750` (enforced on `Ball.update()`, `CollisionSystem.applyKick()`, and body collisions), added `CollisionSystem.advanceBallWithBoundaries()` (`MAX_BALL_SUBSTEP_DISTANCE = 7.5` units = `450 u/s` at 60 Hz, preserving single-step 400 u/s kicks while sub-stepping stacked shots below `Ball.BALL_RADIUS` in both `Game.step()` and `LocalBallShadow`), added player-wall pinch containment (`containBallInsidePitchOrGoal()`), and added an arena fail-safe (`Field.isPointInsideArena()` → `resetBallToCenter()`) so the ball can never leave the pitch permanently.

---

## 🔬 Physics & Mechanics Under the Hood

### 1. Ball Friction, Speed Cap & Decay
The ball clamps velocity to `Ball.MAX_SPEED = 750` and decelerates linearly across frames (`Ball.DECELERATION = 60`):

$$
\|\vec{v}_{\text{next}}\| = \max\!\big(0,\ \min(\|\vec{v}\|,\ v_{\max}) - a_{\text{drag}} \cdot dt\big)
$$

### 2. Circle-Circle Collision & Positional De-penetration
Distance squared is checked against $(r_1 + r_2)^2$ before taking square roots. On overlap, both bodies are separated along the collision normal $\hat{n}$ and resolved via momentum-conserving impulse:

$$
\vec{x}_{\text{correction}} = \hat{n} \cdot \frac{\text{overlap}}{2}, \qquad
J = \frac{-(1 + e)(\vec{u}_1 - \vec{u}_2) \cdot \hat{n}}{\frac{1}{m_1} + \frac{1}{m_2}}
$$

### 3. Kicking as an Instantaneous Impulse
Edge-triggered spacebar detection (latched and consumed once per server tick) applies a directional impulse when within kick range:

$$
\Delta \vec{v}_{\text{ball}} = \frac{\text{Impulse}}{m_{\text{ball}}}
$$

### 4. Accessible Goal Pockets, Sub-Stepped Wall Bouncing & Arena Containment
Field boundaries are decomposed into 12 `LineSegment` primitives enclosing the pitch and open left/right goal pockets. Both the ball (`WALL_RESTITUTION = 0.6`) and players (`PLAYER_WALL_RESTITUTION = 0.25`) resolve against the shared boundary via `CollisionSystem.resolveBodyBoundaryCollision()`, allowing players to enter and move freely inside either goal while bouncing cleanly off pitch walls, goal side walls, and goal back walls. High-speed shots (`> 450 u/s`, i.e., `> 0.75 × Ball.BALL_RADIUS` per tick) advance via `CollisionSystem.advanceBallWithBoundaries()` so the ball center can never tunnel through thin wall segments, backed by player-wall pinch containment and a `Field.isPointInsideArena()` center-spot fail-safe.

---

## ⏱️ Match Lifecycle & State Machines

### MatchManager Lifecycle (`server/src/match/MatchManager.ts`)
```mermaid
stateDiagram-v2
    [*] --> WAITING: createMatch(settings)
    WAITING --> PLAYING: startMatch()
    WAITING --> ABANDONED: All players leave
    PLAYING --> COMPLETED: Goal limit reached OR time expires
    PLAYING --> ABANDONED: All players disconnect
    COMPLETED --> [*]: Persist archive & release
    ABANDONED --> [*]: Persist archive & release
```

### In-Match Simulation State Machine (`shared/game/Game.ts`)
```mermaid
stateDiagram-v2
    [*] --> PLAYING
    PLAYING --> GOAL_SCORED: Goal scored (below goalLimit)
    PLAYING --> FINISHED: Goal limit reached OR matchTime >= matchDuration
    GOAL_SCORED --> RESETTING: goalPauseTime >= goalPauseDuration
    GOAL_SCORED --> FINISHED: matchTime >= matchDuration
    RESETTING --> PLAYING: Reset ball & players to team kickoff spots
    FINISHED --> [*]
```

---

## 📂 Project Structure

```
The-Ball-Game/
├── client/
│   ├── index.html
│   ├── .env.local                       # VITE_API_URL (gitignored)
│   ├── package.json                     # PixiJS v8, Socket.io-client, better-auth, Vite, TS
│   ├── tsconfig.json
│   └── src/
│       ├── main.ts                      # Bootstrap, routing (Auth/Profile/Dashboard/Lobby/Game/Results/Detail) & HUD
│       ├── style.css                    # Dark Chakra Petch UI, Dashboard, Lobby, Match History/Results & responsive HUD
│       ├── GameClient.ts                # Match loop wiring InputTransmitter, SnapshotInterpolator, LocalPlayerPredictor, LocalBallShadow & renderers
│       ├── frameLoop.ts                 # Once-a-frame update loop for a match
│       ├── api/
│       │   ├── profile.ts               # GET/POST /api/me client helpers & ProfileApiError
│       │   └── matches.ts               # GET /api/matches & GET /api/matches/:id client helpers
│       ├── auth/
│       │   ├── auth.ts                  # Better Auth client (better-auth/client), Bearer token & getSessionToken()
│       │   ├── AuthUI.ts                # Sign In / Sign Up (email+password), Email Verification & Password Reset UI
│       │   └── ProfileSetupUI.ts        # Post-verification one-time player profile creation screen
│       ├── dashboard/
│       │   └── DashboardUI.ts           # Clubhouse dashboard with RoomActionsPanel & MatchHistoryPanel
│       ├── lobby/
│       │   └── RoomLobbyUI.ts           # Private room lobby UI with host-configurable match rules
│       ├── matches/
│       │   ├── MatchHistoryPanel.ts     # Paginated Dashboard match history with Load More & retry
│       │   ├── MatchDetailUI.ts         # Match details view with full squads & timestamps
│       │   ├── MatchResultsUI.ts        # Post-match authoritative results screen
│       │   ├── matchEnd.ts              # Post-match win/draw pitch celebration overlay
│       │   └── matchSummary.ts          # Shared match result summary formatting helpers
│       ├── network/
│       │   ├── SocketClient.ts          # Persistent authenticated Socket.IO client, backpressure guard, switchPlayer(), cached matchJoined & perf:ping RTT
│       │   ├── ClientControlSwitcher.ts # Shared Q-key switch orchestration across transmitter, ack, perf, predictor & ball shadow (M9)
│       │   ├── ClientPerfMonitor.ts     # Client RTT, input-to-ack delay (with switch reset) & snapshot jitter monitor (M8.6.2 / M9)
│       │   ├── InputAckTracker.ts       # Monotonic local-player lastProcessedInputSeq tracker (M8.3)
│       │   ├── SnapshotInterpolator.ts  # 75 ms buffered snapshot interpolator with min-filter clockGap (M8.2 / M8.6.4)
│       │   ├── LocalPlayerPredictor.ts  # Fixed 60 Hz prediction, C-lite (seq, ticks) reconciliation, same-tick switchEntity & visual smoothing (M8.4/M8.5/M9)
│       │   └── LocalBallShadow.ts       # Snapshot-relative visual ball shadow, sub-stepped wall bounce & Approach D proximity-blended timeline (M8.6.5/M9)
│       ├── rooms/
│       │   ├── RoomActionsPanel.ts      # Create Room & Join Room (Name + Password) forms
│       │   ├── roomErrors.ts            # User-facing room/connection error formatting
│       │   └── roomTypes.ts             # Shared room protocol type re-exports
│       ├── scene/
│       │   ├── BallScene.ts             # Animated 3D WebGL ball & hexagon-wall menu backdrop
│       │   └── background.ts            # Persistent menu backdrop controller
│       ├── ui/
│       │   ├── focus.ts                 # Accessible keyboard focus management helpers
│       │   ├── form.ts                  # Shared accessible form primitives
│       │   ├── list.ts                  # Shared list/table layout primitives
│       │   └── page.ts                  # Shared page frame layout helpers
│       ├── input/
│       │   ├── Input.ts                 # DOM keyboard listener + onClearKeys blur/visibility flush + reset()
│       │   ├── InputTransmitter.ts      # Bounded change-driven + 100 ms heartbeat sequenced input transmitter
│       │   ├── PlayerInput.ts           # Re-export from shared protocol
│       │   └── PlayerInputReader.ts     # Samples Input into PlayerInput + neutral() helper
│       └── render/
│           ├── BallRenderer.ts          # PixiJS ball visual sync
│           ├── FieldRenderer.ts         # PixiJS pitch lines, markings & goal posts
│           ├── PlayerRenderer.ts        # PixiJS player visual sync
│           ├── PixiMatch.ts             # PixiJS 8 fallback match renderer
│           ├── teamColours.ts           # Shared RED/BLUE team colour definitions
│           ├── match/
│           │   ├── MatchScene.ts        # Primary WebGL 2 GLSL match renderer (pitch, trails, spin, waves, crowd)
│           │   ├── Crowd.ts             # Reactive WebGL crowd animation & celebration controller
│           │   ├── crowdMood.ts         # Match-state crowd excitement & goal-size calculator
│           │   ├── crowdSettings.ts     # Stadium crowd & timing constants
│           │   └── shaders/             # bake.glsl, crowd.glsl, floor.glsl, head.glsl, main.glsl
│           └── stadium/
│               ├── StadiumRenderer.ts           # Top-level PixiJS stadium layer orchestrator
│               ├── StadiumArchitectureRenderer.ts # Stadium bowl, tiers, aisles, apron, ad boards & towers
│               ├── CrowdRenderer.ts             # Batched procedural crowd (Mexican waves & jumps)
│               ├── StadiumLightingRenderer.ts   # Corner floodlight beams & depth vignette
│               └── StadiumEvents.ts             # Decoupled match event & intensity bus (future audio hook)
├── server/
│   ├── .env                             # DATABASE_URL, BETTER_AUTH_SECRET, BETTER_AUTH_URL, CLIENT_ORIGIN, SMTP_* (gitignored)
│   ├── .env.example                     # Environment variable template (DB, Better Auth & SMTP)
│   ├── drizzle.config.ts                # Drizzle Kit PostgreSQL configuration
│   ├── drizzle/                         # Version-controlled SQL migrations (0000, 0001, 0002_woozy_darwin.sql)
│   ├── package.json                     # better-auth, nodemailer, Socket.io, Drizzle ORM, pg, tsx, TS
│   ├── tsconfig.json
│   └── src/
│       ├── index.ts                     # HTTP (/api/auth/*, /api/me, /api/matches*) + Socket.IO server
│       ├── net/
│       │   ├── dnsResilience.ts         # Portable DNS cache/fallback, resilient socket, sslmode=verify-full & DB retries
│       │   └── dnsResilience.test.ts    # DNS/DB resilience & 503 unit tests (6 tests)
│       ├── api/
│       │   ├── http.ts                  # Shared CORS (credentials + set-auth-token), safe parseRequestUrl(), Bearer extraction & safe logging
│       │   ├── profile.ts               # GET/POST /api/me player profile endpoints
│       │   ├── profileErrors.ts         # PG 23505, JSON, and payload-size error helpers
│       │   ├── profileErrorHandling.test.ts
│       │   ├── matches.ts               # GET /api/matches & GET /api/matches/:id endpoints
│       │   └── matches.test.ts          # Match History & Detail API unit tests (7 tests)
│       ├── auth/
│       │   ├── authCore.ts              # Pure Better Auth config, error classes & testable session validator
│       │   ├── betterAuth.ts            # Self-hosted Better Auth instance (Drizzle adapter, bearer plugin, /api/auth/*)
│       │   ├── emailService.ts          # Nodemailer SMTP sender for verification & password-reset emails
│       │   ├── betterAuth.test.ts       # Better Auth config & session validation unit tests (9 tests)
│       │   └── emailService.test.ts     # SMTP config & callback-URL normalization unit tests (4 tests)
│       ├── bot/
│       │   ├── BotManager.ts            # Dynamic Triangle bot AI, role allocation, 5-state FSM, endline unpin & 4-corner deadlock recovery (M9)
│       │   ├── botManager.test.ts       # Triangle geometry, role hysteresis, FSM & 1v1/2v2/3v3 integration tests (21 tests)
│       │   └── cornerDeadlock.test.ts   # Four-corner deadlock detection, single-bot yield, escape/timeout & cooldown tests (9 tests)
│       ├── db/
│       │   ├── client.ts                # Bounded pg Pool with resilient socket & verify-full TLS
│       │   ├── health.ts                # DB connectivity check
│       │   ├── matchRepository.ts       # Idempotent transactional match/participant writes with defensive bot exclusion
│       │   ├── matchReadRepository.ts   # Match history & detail read queries with transient retries
│       │   └── schema.ts                # Better Auth (user, session, account, verification) & app (players, matches, match_players) schema
│       ├── match/
│       │   ├── MatchManager.ts          # Authoritative match lifecycle, 60 Hz accumulator, 30 Hz lazy snapshots, bot slots, controller ownership & Q-switching
│       │   ├── matchSocketHandlers.ts   # Active-socket-gated match:switchPlayer & strict controlEpoch message handlers (M9)
│       │   ├── MatchPersistenceService.ts # Per-match serialized async persistence (human-only filtering) + background retry scheduler
│       │   ├── MatchManager.test.ts     # MatchManager unit tests (12 tests)
│       │   ├── MatchPersistenceService.test.ts # Persistence & retry unit tests (7 tests)
│       │   ├── botPhase1.test.ts        # Lobby fillWithBots, bot spawning, kickoff spacing, abandonment & DB isolation tests (12 tests)
│       │   ├── controllerSwitching.test.ts # 12 ownership invariants, async reservations, disconnect/reconnect & client resync tests (6 tests)
│       │   ├── botAuditRemediation.test.ts # Same-tick switch resync, empty-corner gate, perf reset, cross-switch cleanup, live physics, Socket.IO & Drizzle tests (11 tests)
│       │   ├── coreStabilityFixes.test.ts # Malformed URL 400 safety, ball speed cap, sub-step wall containment & 10-match stress tests (7 tests)
│       │   ├── inputReliability.test.ts # Client InputTransmitter & server stale-input/seq unit tests (9 tests)
│       │   ├── serverTiming.test.ts     # M8.1a monotonic clock, tick counter & accumulator tests (7 tests)
│       │   ├── snapshotInterpolation.test.ts # M8.2 & M8.6.4 SnapshotInterpolator & 30 Hz/75 ms tuning tests (20 tests)
│       │   ├── inputAcknowledgements.test.ts # M8.3 server & client ack tests (9 tests)
│       │   ├── clientPrediction.test.ts # M8.4 local-player prediction tests (8 tests)
│       │   ├── serverReconciliation.test.ts # M8.5 C-lite two-dimensional reconciliation & 30 Hz integration tests (16 tests)
│       │   ├── serverHygiene.test.ts    # M8.6.3 & M8.6.4 lazy snapshot & tick-aligned 20/30 Hz cadence tests (8 tests)
│       │   ├── localBallShadow.test.ts  # M8.6.5 LocalBallShadow & Approach D proximity-blended timeline tests (19 tests)
│       │   ├── matchRulesAndTimer.test.ts # Lobby rules, server timer & goal-limit tests (6 tests)
│       │   └── playerPhysics.test.ts    # Goal accessibility & player wall-bounce physics tests (5 tests)
│       ├── metrics/
│       │   ├── ServerPerfMonitor.ts     # Event-loop delay, tick/broadcast p50/p95/p99 & memory monitor (M8.6.2)
│       │   └── perfMetrics.test.ts      # WindowedStats, ServerPerfMonitor & ClientPerfMonitor tests (6 tests)
│       └── room/
│           ├── RoomManager.ts           # Private rooms, async scrypt passwords, ownership tokens, settings, teams & 30s grace
│           ├── RoomSocketCoordinator.ts # Ownership-aware async socket room lifecycle & takeover coordinator (M8.6.3)
│           ├── RoomManager.test.ts      # RoomManager & async concurrency unit tests (10 tests)
│           └── RoomSocketCoordinator.test.ts # Socket takeover, disconnect & grace-timer concurrency tests (16 tests)
├── shared/
│   ├── package.json                     # ES module package definition
│   ├── protocol.ts                      # Shared network protocol & API DTOs (inputs, snapshots, perf:ping/pong, rooms, matches)
│   ├── metrics/
│   │   └── WindowedStats.ts             # Ring-buffer windowed p50/p95/p99 summary utility (M8.6.2)
│   └── game/                            # Headless multi-player simulation
│       ├── Game.ts                      # Match simulation, goal/time limits & physics orchestrator
│       ├── game/                        # GameState, GoalDetector, MatchState, PlayerData, SimulationSnapshot
│       ├── math/                        # Vector2
│       ├── objects/                     # Ball, Field, Player
│       └── physics/                     # PhysicsBody, Collision, CollisionSystem, boundary/, geometry/
└── docs/
    └── gameplay.png                     # In-game pitch screenshot
```

---

## 🎮 Controls

| Action | Key(s) |
|---|---|
| **Move** | `W`, `A`, `S`, `D` |
| **Kick** | `Spacebar` (when near the ball) |
| **Switch to AI Teammate** | `Q` (during bot matches when your team has an eligible AI teammate) |

---

## 🚀 Getting Started

### Prerequisites
- [Node.js](https://nodejs.org/) (v20+ recommended)
- `npm`
- A Neon PostgreSQL database

### 1. Configure Environment Variables

Create `server/.env` (see [`server/.env.example`](server/.env.example); never commit secrets to Git):
```env
DATABASE_URL=postgresql://...
BETTER_AUTH_SECRET=<strong-random-secret>
BETTER_AUTH_URL=http://localhost:3000
CLIENT_ORIGIN=http://localhost:5173
SMTP_HOST=smtp.gmail.com
SMTP_PORT=465
SMTP_USER=<sender-email>
SMTP_PASS=<app-password>
```

- `DATABASE_URL`: Neon PostgreSQL connection string.
- `BETTER_AUTH_SECRET`: Private random secret (≥ 32 characters; generate via `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`). Must never be exposed to the frontend.
- `BETTER_AUTH_URL`: Backend's public authentication base URL (`http://localhost:3000` locally; `https://api.roboskope.com` in production).
- `CLIENT_ORIGIN`: Trusted browser origin allowed for CORS and Better Auth (`http://localhost:5173` locally; `https://the-ball-game-client.vercel.app` in production).
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`: SMTP credentials used by `server/src/auth/emailService.ts` to send email verification and password reset emails (`port 465` uses implicit TLS).

Create `client/.env.local`:
```env
VITE_API_URL=http://localhost:3000
```

- `VITE_API_URL`: Points the frontend to the backend for `/api/auth/*`, `/api/me`, `/api/matches*`, and Socket.IO (`https://api.roboskope.com` in production).

### 2. Install Dependencies & Run Migrations

```bash
cd server
npm install
npm run db:migrate
```

In a second terminal:
```bash
cd client
npm install
```

### 3. Run Locally

Terminal 1 (`server/`):
```bash
npm run dev
```

Terminal 2 (`client/`):
```bash
npm run dev
```

Open `http://localhost:5173`, sign up or sign in, complete your player profile, and enter the Dashboard.

### 4. Two-Browser Local Multiplayer Test
1. **Browser 1 (Account A):** On the Dashboard, submit **Create a Room** with a Room Name, Room Password, and Max Players.
2. **Browser 2 (Incognito / Account B):** On the Dashboard, submit **Join a Room** using the exact Room Name and Room Password.
3. The host can adjust **Match Duration** and **Goal Limit** in the lobby (synced in real time to all players); both players switch teams if desired and click **Mark Ready**.
4. The host clicks **Start Match** — both browsers enter the full-viewport stadium with the live scoreboard and authoritative countdown clock.
5. When either team reaches the goal limit or time expires, both players transition to **Match Results** (backed by PostgreSQL) and the match appears in **Match History** on the Dashboard.

### 5. Run Verification Checks & Tests

```bash
# Server TypeScript check & production build
./server/node_modules/.bin/tsc --noEmit -p server/tsconfig.json
npm --prefix server run build

# Complete test suite — server, auth, email, rooms, networking, perf metrics, 30 Hz interpolation, prediction, reconciliation, proximity-blended ball shadow, bot AI, corner deadlock recovery, controller switching & core stability (252 tests across 42 suites)
node --test --experimental-strip-types server/src/api/matches.test.ts server/src/api/profileErrorHandling.test.ts server/src/auth/betterAuth.test.ts server/src/auth/emailService.test.ts server/src/bot/botManager.test.ts server/src/bot/cornerDeadlock.test.ts server/src/match/MatchManager.test.ts server/src/match/MatchPersistenceService.test.ts server/src/match/botAuditRemediation.test.ts server/src/match/botPhase1.test.ts server/src/match/clientPrediction.test.ts server/src/match/controllerSwitching.test.ts server/src/match/coreStabilityFixes.test.ts server/src/match/inputAcknowledgements.test.ts server/src/match/inputReliability.test.ts server/src/match/localBallShadow.test.ts server/src/match/matchRulesAndTimer.test.ts server/src/match/playerPhysics.test.ts server/src/match/serverHygiene.test.ts server/src/match/serverReconciliation.test.ts server/src/match/serverTiming.test.ts server/src/match/snapshotInterpolation.test.ts server/src/metrics/perfMetrics.test.ts server/src/net/dnsResilience.test.ts server/src/room/RoomManager.test.ts server/src/room/RoomSocketCoordinator.test.ts

# Client TypeScript check & production build (tsc + Vite)
npm --prefix client run build
```

---

## ☁️ Production Deployment (Vercel + OCI + Neon)

The Ball Game is deployed in production across **Vercel** (frontend), **Oracle Cloud Infrastructure (OCI)** (Node.js + Socket.IO + self-hosted Better Auth backend behind Caddy HTTPS/WSS, managed with PM2), and **Neon** (managed PostgreSQL).

### Production Architecture

```mermaid
flowchart LR
    Browser["Player Browsers (Multiple Devices)"]
    Vercel["Vercel Frontend\nhttps://the-ball-game-client.vercel.app"]
    Caddy["Caddy Reverse Proxy (OCI)\nhttps://api.roboskope.com\n(TCP 80/443, Auto-TLS, WSS)"]
    NodeServer["Node.js Backend (OCI / PM2)\n127.0.0.1:3000 (localhost only)\nBetter Auth (/api/auth/*)\nREST APIs & Socket.IO"]
    NeonDB["Neon PostgreSQL\nProject: the-ball-game\nDB: tbg_db (production branch)"]

    Browser -->|"Static SPA (HTTPS)"| Vercel
    Browser -->|"Auth (/api/auth/*), REST APIs & Socket.IO (HTTPS/WSS)"| Caddy
    Caddy -->|"Reverse Proxy"| NodeServer
    NodeServer -->|"Drizzle ORM (sslmode=verify-full)"| NeonDB
```

### Deployment Contents
1. [OCI Instance Creation and Initial Setup](#1-oci-instance-creation-and-initial-setup)
2. [Installing the Runtime and Preparing the Server](#2-installing-the-runtime-and-preparing-the-server)
3. [Production Environment Configuration](#3-production-environment-configuration)
4. [Neon PostgreSQL Production Database](#4-neon-postgresql-production-database)
5. [Backend Domain and DNS Configuration](#5-backend-domain-and-dns-configuration)
6. [Caddy Reverse Proxy and HTTPS](#6-caddy-reverse-proxy-and-https)
7. [OCI Firewall and Network Security](#7-oci-firewall-and-network-security)
8. [Vercel Frontend Production Configuration](#8-vercel-frontend-production-configuration)
9. [Self-Hosted Better Auth Production Configuration](#9-self-hosted-better-auth-production-configuration)
10. [Troubleshooting: Jio DNS Resolution Issue and Architectural Resolution](#10-troubleshooting-jio-dns-resolution-issue-and-architectural-resolution)
11. [Production Database Reset](#11-production-database-reset)
12. [Final End-to-End Verification](#12-final-end-to-end-verification)

---

### 1. OCI Instance Creation and Initial Setup

A compute instance was provisioned in the **OCI Console** to host the authoritative Node.js + Socket.IO backend:

| Property | Value |
|---|---|
| **Cloud Provider** | Oracle Cloud Infrastructure (OCI) |
| **Region** | India West (Mumbai) |
| **Instance Name** | `instance-20261105-1750` |
| **Operating System** | Ubuntu 24.04.5 LTS |
| **Shape & Resources** | `VM.Standard.E2.1.Micro` (1 OCPU, 1 GB RAM) |
| **Public IPv4** | `130.210.55.155` |
| **Private IPv4** | `10.0.0.163` |
| **VCN** | `ball-game-vcn` |
| **Subnet** | `ball-game-public-subnet` |
| **Access** | SSH key-based authentication (`ubuntu` user) |

Connect to the instance from **Windows PowerShell (local machine)**:

```powershell
ssh -i "<PRIVATE_KEY_PATH>" ubuntu@<PUBLIC_IP>
```

---

### 2. Installing the Runtime and Preparing the Server

On the **OCI Ubuntu SSH terminal**, update packages, install build tools and Node.js (`v22.24.0` / `npm 10.9.9`), clone the repository, install dependencies, and compile the TypeScript server:

```bash
# Update package lists and install prerequisites
sudo apt update
sudo apt install -y git curl build-essential

# Verify Node.js and npm versions (installed: Node.js 22.24.0, npm 10.9.9)
node -v
npm -v

# Clone the repository and build the server
git clone <TBG_GITHUB_REPO_URL>
cd The-Ball-Game/server
npm install
npm run build
```

- `npm run build` (`tsc`) compiled successfully and emitted the production entry point at **`server/dist/server/src/index.js`**.
- The compiled server is started via `npm start` (`node dist/server/src/index.js`).

---

### 3. Production Environment Configuration

On the **OCI Ubuntu SSH terminal**, create `server/.env` with the production values (never commit `.env` to Git):

```env
DATABASE_URL=postgresql://<USER>:<PASSWORD>@<NEON_PRODUCTION_HOST>/tbg_db?sslmode=verify-full
BETTER_AUTH_SECRET=<strong-random-secret>
BETTER_AUTH_URL=https://api.roboskope.com
CLIENT_ORIGIN=https://the-ball-game-client.vercel.app
SMTP_HOST=smtp.gmail.com
SMTP_PORT=465
SMTP_USER=<sender-email>
SMTP_PASS=<app-password>
```

Restrict file permissions so only the `ubuntu` user can read the secrets:

```bash
chmod 600 .env
```

- `BETTER_AUTH_SECRET` must remain private on the server and must never be exposed to the frontend or committed to Git.
- `BETTER_AUTH_URL` identifies the backend's public authentication base URL (`https://api.roboskope.com`).
- `CLIENT_ORIGIN` is read by HTTP CORS (`server/src/api/http.ts`), Socket.IO CORS (`server/src/index.ts`), and Better Auth `trustedOrigins` (`server/src/auth/authCore.ts`), allowing `https://the-ball-game-client.vercel.app` in production while preserving the `http://localhost:5173` fallback for local development.
- Local development `.env` / `.env.local` files remain completely separate from production configuration.

---

### 4. Neon PostgreSQL Production Database

| Property | Value |
|---|---|
| **Neon Project** | `the-ball-game` |
| **Database** | `tbg_db` |
| **Branch** | `production` |
| **ORM & Migrations** | Drizzle ORM (`server/drizzle/`) |

The `production` branch initially did not have the application tables. From the **OCI Ubuntu SSH terminal** (`server/`), Drizzle migrations were applied against the production `DATABASE_URL`:

```bash
npm run db:migrate
```

Migrations applied:
- `0000_tearful_harrier.sql`
- `0001_regular_fenris.sql`
- `0002_woozy_darwin.sql` (adds Better Auth tables and updates `players.user_id` FK to `public.user(id)`)

Resulting tables in `public`:
- **Better Auth tables:** `public.user`, `public.session`, `public.account`, `public.verification`
- **Application tables:** `public.players` (`user_id` → `public.user(id)`), `public.matches`, `public.match_players`
- **Migration history:** `drizzle.__drizzle_migrations`

*(Historical `neon_auth.*` tables created during the earlier Neon Managed Auth setup may remain in the database, but are no longer referenced or used by the application.)*

Database connectivity from the OCI VM to the Neon production branch was verified with a live PostgreSQL query.

---

### 5. Backend Domain and DNS Configuration

In the **GoDaddy DNS Dashboard** for the existing domain **`roboskope.com`**, an `A` record was added to map `api.roboskope.com` to the OCI instance:

| Type | Name | Value | TTL |
|---|---|---|---|
| `A` | `api` | `130.210.55.155` | 30 minutes |

Verify DNS propagation from **Windows PowerShell (local machine)**:

```powershell
nslookup api.roboskope.com
```

Confirmed output resolved `api.roboskope.com` to **`130.210.55.155`**. This hostname serves both the production HTTP API (`/api/me`, `/api/matches*`) and Socket.IO (`wss://api.roboskope.com`).

---

### 6. Caddy Reverse Proxy and HTTPS

On the **OCI Ubuntu SSH terminal**, install Caddy:

```bash
sudo apt install -y caddy
```

Configure `/etc/caddy/Caddyfile`:

```caddyfile
api.roboskope.com {
    reverse_proxy 127.0.0.1:3000
}
```

What this configuration handles automatically:
- Accepts incoming HTTPS traffic for `api.roboskope.com` and redirects HTTP (`:80`) to HTTPS (`:443`).
- Obtains and renews TLS certificates automatically.
- Proxies HTTP API requests and WebSocket upgrades (Socket.IO) to the local Node.js server on `127.0.0.1:3000`.

Validate, enable, and start Caddy on the **OCI Ubuntu SSH terminal**:

```bash
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl enable caddy
sudo systemctl restart caddy
sudo systemctl status caddy --no-pager
```

Caddy was confirmed active and obtained a valid TLS certificate for `api.roboskope.com`.

Verify HTTPS routing from **Windows PowerShell (local machine)**:

```powershell
curl.exe -i https://api.roboskope.com/
```

Observed response:
- Status: `HTTP 404 Not Found`
- Header: `Server: Caddy`
- Body: `{"error":"Not found"}`

*(Expected: `/` is not an application route, confirming end-to-end TLS termination at Caddy and forwarding to the Node.js backend.)*

---

### 7. OCI Firewall and Network Security

Both the OS-level firewall and the OCI cloud security list must allow HTTP/HTTPS traffic.

#### Instance-Level Firewall (OCI Ubuntu SSH terminal)
- UFW was **not** installed on the Ubuntu image; the instance used `iptables`.
- The default `INPUT` chain allowed SSH (`TCP 22`) and rejected other new inbound connections.
- Rules were inserted to allow **`TCP 80` (HTTP)** and **`TCP 443` (HTTPS)**.
- **Port `3000` is intentionally NOT exposed publicly** — the Node.js server is only reachable locally through Caddy (`127.0.0.1:3000`).

#### OCI VCN Security List (OCI Console)
In the default security list attached to **`ball-game-vcn`**, inbound ingress rules were added while retaining the existing SSH (`TCP 22`) rule:

| Source CIDR | IP Protocol | Destination Port | Purpose |
|---|---|---|---|
| `0.0.0.0/0` | TCP | `80` | HTTP (ACME / HTTPS redirect) |
| `0.0.0.0/0` | TCP | `443` | HTTPS & WSS via Caddy |

---

### 8. Vercel Frontend Production Configuration

The Vite + TypeScript frontend is hosted on **Vercel** under project **`the-ball-game-client`** at **`https://the-ball-game-client.vercel.app`**.

All four backend-facing client modules read `VITE_API_URL` (falling back to `http://localhost:3000` locally):
- `client/src/auth/auth.ts`
- `client/src/api/profile.ts`
- `client/src/api/matches.ts`
- `client/src/network/SocketClient.ts`

In the **Vercel Dashboard → Project Settings → Environment Variables**, configure:

```env
VITE_API_URL=https://api.roboskope.com
```

*(Do not include a trailing slash. Obsolete `VITE_NEON_AUTH_URL` is no longer needed.)* Trigger a **production redeployment** so Vite embeds the value at build time.

---

### 9. Self-Hosted Better Auth Production Configuration

Initially, TBG used Neon Managed Auth (`@neondatabase/auth`), where browsers contacted `*.neonauth.*.aws.neon.tech` directly via `VITE_NEON_AUTH_URL` and the backend validated JWTs via remote JWKS (`jose`). After encountering recurring DNS failures on tested Jio networks (see Section 10), authentication was migrated to **self-hosted Better Auth** inside the OCI Node.js backend:

1. **OCI `server/.env`:** Configured `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL=https://api.roboskope.com`, and `CLIENT_ORIGIN=https://the-ball-game-client.vercel.app`, and removed `NEON_AUTH_URL`.
2. **Database Migration:** Applied `0002_woozy_darwin.sql` (`npm run db:migrate`) against the Neon `production` branch, creating `public.user`, `public.session`, `public.account`, and `public.verification` and updating `players.user_id` to reference `public.user(id)`.
3. **Cross-Origin Auth & Cookies:** Better Auth automatically configures `useSecureCookies: true`, `SameSite=none; Secure; HttpOnly` cookies, and the `bearer()` plugin (`set-auth-token` header exposed via CORS) for cross-origin requests from `https://the-ball-game-client.vercel.app` to `https://api.roboskope.com/api/auth/*`.
4. **Verification:** Confirmed `https://api.roboskope.com/api/auth/get-session` responds cleanly over HTTPS, then redeployed Vercel with `VITE_API_URL=https://api.roboskope.com`.

---

### 10. Troubleshooting: Jio DNS Resolution Issue and Architectural Resolution

#### What Happened (Under Previous Neon Managed Auth Architecture)
During production testing under the original Neon Auth architecture, authentication consistently failed on our tested **Jio** connections (both **JioAirFiber** home Wi-Fi and **Jio mobile hotspot**), with browser requests failing with `Failed to fetch` / `net::ERR_NAME_NOT_RESOLVED` for the Neon Auth hostname.

#### Diagnostics (Windows PowerShell — local machine)

- **On JioAirFiber Wi-Fi (default router resolver `192.168.31.1`):**
  ```powershell
  nslookup <NEON_AUTH_HOSTNAME>
  ```
  Returned **`Query refused`** from `192.168.31.1`.
- **Querying Cloudflare DNS (`1.1.1.1`) or Google DNS (`8.8.8.8`):**
  The same hostname resolved cleanly to multiple IPv4 addresses (including `18.143.106.233`, `54.151.170.67`, and `18.139.249.144`).
- **Node.js outbound resolution on Windows:**
  Default Windows DNS resolution also failed with `ENOTFOUND` for the Neon Auth hostname.

*(Note: This was a DNS resolution/connectivity issue encountered on our tested Jio connections—not a claim that Jio universally blocks Neon Auth.)*

| Symptom | Likely Investigation |
|---|---|
| `Failed to fetch` / `ERR_NAME_NOT_RESOLVED` for an external auth host | Check DNS resolution for the external hostname |
| `nslookup` returns `Query refused` | Inspect the local network/router DNS resolver (`192.168.31.1`) |
| Same hostname resolves on `1.1.1.1` or `8.8.8.8` | Compare ISP/router DNS behavior against an alternate resolver |
| App works with alternate DNS but not default home Wi-Fi | Eliminate third-party browser DNS dependencies rather than asking users to change DNS |

#### Why We Changed the Architecture
Even though our own backend (`api.roboskope.com`) and PostgreSQL database were working, relying on an external Neon Auth hostname in the browser meant authentication failed whenever a user's ISP/router DNS resolver refused that hostname. Asking public players to configure Cloudflare DNS or WARP was not an acceptable permanent solution.

#### Architectural Resolution & Verification
We migrated to **self-hosted Better Auth** inside the OCI backend (`Browser → Vercel frontend → api.roboskope.com/api/auth/* → Better Auth inside OCI backend → Neon PostgreSQL`), removing both the browser's dependency on `*.neonauth.tech` and the backend's remote JWKS fetch.

**The Jio connectivity obstacle was resolved architecturally by self-hosting Better Auth in our backend, rather than relying on users to change their DNS settings.**

Production verification confirmed registration, login, session persistence, logout, and gameplay working on **Jio Home Wi-Fi with Cloudflare DNS/WARP disabled**.

---

### 11. Production Database Reset

Before applying the Better Auth migration (`0002_woozy_darwin.sql`), existing test application data on the Neon `production` branch (`tbg_db`) was deliberately cleared so `players.user_id` could safely switch its foreign key from `neon_auth.user(id)` to the newly created `public.user(id)` table (retaining all schema structure and Drizzle migration history):

```sql
BEGIN;

TRUNCATE TABLE
    public.match_players,
    public.matches,
    public.players
RESTART IDENTITY CASCADE;

COMMIT;
```

Post-reset verification confirmed zero rows across the application tables before applying `0002_woozy_darwin.sql`:

| Table | Rows After Reset |
|---|---:|
| `public.players` | `0` |
| `public.matches` | `0` |
| `public.match_players` | `0` |

*(Old `neon_auth.*` tables may remain in the database from the earlier setup, but are no longer used by the application.)*

---

### 12. Final End-to-End Verification

1. Confirmed `public.user`, `public.session`, `public.account`, and `public.verification` exist in the Neon `production` database and `players.user_id` references `public.user(id)`.
2. Verified `https://api.roboskope.com/api/auth/get-session` responds cleanly from the OCI backend.
3. Opened **`https://the-ball-game-client.vercel.app`** on **Jio Home Wi-Fi with Cloudflare DNS/WARP disabled**, registered a fresh account, verified sign-in, session persistence across page reload, and sign-out.
4. Connected from **two separate devices** simultaneously, joined the same private room, and played a match—confirming:
   - Vercel production frontend build with `VITE_API_URL=https://api.roboskope.com`.
   - Self-hosted Better Auth (`/api/auth/*`), Bearer + cookie auth, and player profiles (`/api/me`).
   - Caddy HTTPS/WSS reverse proxying at `https://api.roboskope.com`.
   - OCI firewall and VCN ingress rules (`TCP 80/443`, port `3000` kept internal).
   - Authenticated Socket.IO connectivity, reliable input transmission, and cross-device multiplayer gameplay.

---

## 💡 Engineering Insights & Lessons Learned

- **Self-Hosting Authentication for Network Portability**: Relying on an external managed auth domain (`*.neonauth.tech`) meant an ISP/router DNS resolver refusing that hostname could lock players out even when our own backend and database were healthy. Self-hosting Better Auth inside the OCI backend (`api.roboskope.com/api/auth/*`) consolidated all browser traffic onto our own domain, eliminated remote JWKS fetches, and resolved the Jio DNS obstacle without asking users to alter DNS settings.
- **Never Assume Uniform ISP DNS Behaviour**: Consumer router DNS resolvers can refuse or drop specific third-party hostnames or dual-stack (`A + AAAA`) `getaddrinfo` lookups. Combining first-party auth hosting with a portable short-TTL DNS cache, `dns.resolve4` + dual-stack fallback, `sslmode=verify-full` normalization, and HTTP `503` separation keeps PostgreSQL connections reliable across Windows and Linux/OCI.
- **Server-Side Stale-Input Protection & Input Sequencing**: Sending inputs on every render frame (`60–144+ Hz`) floods TCP/WebSocket buffers under jitter, causing key-release packets to stall behind queued movement packets, while retaining directional input indefinitely on the server leaves stalled players running. Switching to change-driven + `100 ms` heartbeat transmission (`InputTransmitter`), monotonically increasing `seq` rejection of stale/duplicate packets, and an independent `750 ms` server-side stale-input timeout eliminates stuck movement.
- **Resetting Per-Player Input State on Reconnect**: If a player refreshes or takes over via a new socket before the old socket disconnects, retaining the previous connection's `lastInputSeq` causes the new client's `seq = 1` inputs to be silently rejected. Explicitly resetting `lastInputSeq`, `lastInputAtMs`, `lastRawKickState`, and neutral inputs in `MatchManager.addPlayer()` (and resetting `InputTransmitter` on match transitions) keeps reconnects seamless.
- **Non-Blocking Serialized Match Persistence**: Database I/O never runs inside the 60 Hz simulation loop. `MatchPersistenceService` chains writes per `matchId`, uses idempotent upserts guarded by `WHERE status IN ('WAITING', 'PLAYING')`, and only releases `MatchManager`'s frozen archive once PostgreSQL commits finalization.
- **Batched Procedural Crowd Rendering**: Instead of thousands of animated PixiJS display objects, spectators are baked once into spatial stand sections and independent jump clusters. Per-frame updates touch only section transforms for spatially propagating Mexican waves and celebrations at minimal CPU cost.
- **Kick Latching & Snapshot Reconciliation**: Latching rising-edge kicks on the server and bypassing the 20 Hz broadcast throttle on kick and goal ticks eliminates dropped kicks and makes scoreboard updates instantaneous, while reconciling sprites strictly against `latestSnapshot.players` eliminates ghost players across all departure paths.
- **Monotonic Server Timing vs. Wall Clocks**: Driving simulation loops and timeouts from `Date.now()` exposes gameplay physics to NTP clock jumps and event-loop jitter. Using Node's monotonic `performance.now()` with a fixed-timestep `1/60 s` accumulator and bounded `maxCatchUpSteps = 5` keeps match pacing deterministic while preserving wall-clock `Date` records solely for PostgreSQL persistence.
- **Why Two-Dimensional C-lite Acknowledgements (`(seq, ticks)`) Beat Sequence-Only Reconciliation**: Under change-driven + `100 ms` heartbeat input transmission, one `seq` spans ~6 client `1/60 s` prediction steps (or more during WebSocket backpressure). Pruning history strictly by `entry.seq <= lastProcessedInputSeq` drops unsimulated steps as soon as the server runs tick 1 of `seq`—causing a 50 ms sawtooth at moderate latency and collapsing replay to 0 steps whenever `RTT < 100 ms`. Adding a single server-counted `lastProcessedInputTicks` integer per player and tagging client entries with `stepIndexInSeq` aligns replay accurately with zero extra client→server packets and no clock-epoch assumptions.
- **Anchoring Smooth Visual Correction to Clamped Rendered Coordinates**: Keeping `visualOffset` strictly separate from simulation state prevents smoothing from feeding back into physics or replay, while capturing `prevRender` through the same pitch/goal-pocket boundary clamper used by rendering ensures players never accumulate invisible behind-the-wall offsets when pushed near walls.
- **Tick-Based 30 Hz Lazy Snapshots & Async `scrypt` on Constrained VMs (1 OCPU / 1 GB RAM)**: Wall-clock broadcast thresholds at 60 Hz (`>= 50 ms`) slip to 4 ticks (`66.7 ms` / 15 Hz) due to floating-point sub-millisecond jitter, while constructing snapshots on non-broadcast ticks and running synchronous `scryptSync` during room creation/joins wastes CPU and stalls the event loop. Switching to async `crypto.scrypt`, lazy snapshot construction, and strict tick-aligned 30 Hz broadcasting (every 2 physics ticks) keeps server tick timing steady while allowing `SnapshotInterpolator` to tighten from `100 ms` to `75 ms`.
- **Ownership-Token Concurrency Control Across Async Socket Operations**: Making room password hashing asynchronous introduces real concurrency windows where a player can disconnect or take over via a newer socket before `scrypt` or `socket.join()` settles. Coordinating room operations through monotonic socket ownership tokens (`RoomSocketCoordinator` + ownership-aware `RoomManager`) prevents stale sockets from ever removing newer memberships or cancelling active reconnect grace timers.
- **Proximity-Blended Ball Timeline (`LocalBallShadow` Approach D)**: Rendering the ball strictly on the 75 ms interpolated timeline causes the predicted local player to visually penetrate the ball during dribbling, whereas rendering the ball unconditionally from fresh authoritative snapshots causes remote players (still on the 75 ms timeline) to produce visible "ghost touches" from afar. Blending smoothly between `interpolatedSnapshot.ball` (`alpha = 0` at `dist >= 220`) and a snapshot-relative `LocalBallShadow` (`alpha = 1` at `dist <= 100`) via C¹ `smoothstep` and `4.0/s` slew-rate limiting (keeping effective rendered velocity strictly positive at `[0.70v, 1.30v]`) resolves both artifacts simultaneously without altering server authority or extrapolating remote players.
- **Separating Entity Identity from Controller Ownership for Live Bot Switching**: Treating every player on the pitch as a persistent simulation entity whose controller (`HUMAN` vs `BOT`) can swap atomically—without recreating or teleporting bodies—keeps physics, snapshots, interpolation, and persistence completely untouched. Enforcing monotonic `controlEpoch` values (mandatory once `epoch > 0`), `Human → Entity` reservations, same-tick `LocalPlayerPredictor.switchEntity()` reseeding (avoiding `snapshot.tick <= lastReconciledTick` no-ops on the switch frame), and `ClientPerfMonitor.resetInputAckTracking()` guarantees clean transitions with zero stale input bleed.
- **Congestion-Gated Corner Deadlock Recovery & Thin-Wall Tunneling Prevention**: Advancing a corner deadlock timer without first confirming active player congestion causes false-positive yields whenever players sprint across the pitch toward a loose corner ball. Simultaneously, testing live physics under corner battles exposed that uncapped stacked kicks (`> 600 u/s` at 60 Hz) could push the ball's center across thin `LineSegment` boundaries in a single tick so boundary de-penetration ejected the ball outward. Capping `Ball.MAX_SPEED = 750`, sub-stepping high-speed ball movement (`<= 0.75 × Ball.BALL_RADIUS` per sub-step), guarding player-wall pinches, and adding an arena out-of-bounds fail-safe keeps the ball inside play without altering normal single-kick feel.
- **Hardening Raw HTTP Target Parsing**: Calling `new URL(req.url, "http://localhost")` directly inside Node's `http.createServer` callback crashes the entire server process on malformed request targets like `//`. Centralizing safe URL parsing (`parseRequestUrl()`) with `400 Bad request` responses and a top-level request `try/catch` ensures malformed HTTP probes can never disrupt live WebSocket matches.

---

## 🗺️ Roadmap & Upcoming Milestones

### Completed
- [x] **Core 2D Physics & Pitch Rules (Checkpoints 1–2)**: Kinematics, elastic collisions, directional kicks, goal detection, and match state machine.
- [x] **Headless Shared Simulation & Authoritative 60 Hz Server (Checkpoints 3–4)**: `shared/game/`, `shared/protocol.ts`, 60 Hz server tick, 20 Hz snapshots, and browser focus input flush.
- [x] **Accounts, PostgreSQL Schema & Player Profiles (Checkpoints 5–6)**: Drizzle schema & migrations (`players`, `matches`, `match_players`), `GET/POST /api/me`, and `AuthUI` / `ProfileSetupUI`.
- [x] **Authenticated Socket.IO & `MatchManager` (Checkpoint 7)**: Verified `players.id` bound to sockets, explicit match lifecycle, immutable archives, kick latching, and authoritative sprite reconciliation.
- [x] **Private Rooms & Graceful Departure (Checkpoint 8)**: `RoomManager` (name + salted `scrypt` password, host transfer, ready/team sync, 30s reconnect grace), persistent `SocketClient`, and unified **Leave Match** teardown.
- [x] **M5 — Durable Matches, Results, History, Stadium & Match Rules**: Async `MatchPersistenceService` with background retries, `GET /api/matches` & `GET /api/matches/:id`, Dashboard Match History, Match Details & Match Results screens, top-down PixiJS stadium with dynamic Mexican-wave crowd & floodlights, player goal-pocket accessibility & wall bouncing, host-configurable duration/goal limits, live scoreboard & server-authoritative countdown clock, and portable DNS/DB resilience.
- [x] **M6 — Production Deployment & Self-Hosted Better Auth**: Deployed backend on OCI Ubuntu (`api.roboskope.com` via Caddy HTTPS/WSS + PM2), configured Vercel frontend (`https://the-ball-game-client.vercel.app`), migrated from Neon Managed Auth to self-hosted Better Auth (`/api/auth/*`, `0002_woozy_darwin.sql`), resolved the Jio DNS obstacle, and verified live two-device multiplayer on Jio Home Wi-Fi.
- [x] **M7 Part 1 — Reliable Input Transmission**: Change-driven + 100 ms heartbeat `InputTransmitter`, monotonic `seq` ordering and duplicate/out-of-order rejection, 4096-byte WebSocket backpressure guard, blur/visibility neutral flush, configurable 750 ms per-player server stale-input neutralization, reconnect/transition bug fixes, and **71 passing unit tests across 13 suites**.
- [x] **Email Verification, Password Recovery & Onboarding Redesign**: Gmail SMTP via Nodemailer (`server/src/auth/emailService.ts`), Better Auth verification & password-reset flows, and separated account signup (email + password) from post-verification one-time `ProfileSetupUI`.
- [x] **UI & WebGL 2 Match Arena Redesign**: Animated 3D `BallScene` backdrop, Chakra Petch UI across all screens, primary WebGL 2 GLSL `MatchScene` (reactive crowd mood, rolling ball spin, trails, goal waves, post-match celebration), and `PixiMatch` fallback renderer.
- [x] **M8 (M8.1a – M8.5) — Network Synchronisation, Client Prediction & C-lite Server Reconciliation**:
  - **M8.1a:** Monotonic server timing (`performance.now()`), per-match `tick` counter, fixed-timestep accumulator with bounded catch-up, and timing telemetry.
  - **M8.2:** `SnapshotInterpolator` (~100 ms buffer, conservative min-filter `clockGap`, monotonic render timeline, teleport/phase snaps, bounded extrapolation with goal-pocket clamping).
  - **M8.3:** Post-tick server input acknowledgements (`lastProcessedInputSeq` + `InputAckTracker`, stale-kick discard).
  - **M8.4:** Fixed 60 Hz local-player movement prediction (`LocalPlayerPredictor` + dual-renderer `composeSnapshot`).
  - **M8.5 (C-lite):** Two-dimensional `(lastProcessedInputSeq, lastProcessedInputTicks)` reconciliation with `stepIndexInSeq` pruning, wall-clamped decaying `visualOffset`, kickoff/browser-stall seeding, explicit truncation resync, and non-`PLAYING` kick broadcast gating.
- [x] **M8.6 (M8.6.1 – M8.6.5 + Approach D) — Performance Instrumentation, Server Hygiene, 30 Hz Cadence & Proximity-Blended Ball Shadow**:
  - **M8.6.1 & M8.6.2:** Multiplayer performance audit + windowed p50/p95/p99 `ServerPerfMonitor` & `ClientPerfMonitor` (`perf:ping`/`perf:pong` RTT, input-to-ack delay, snapshot jitter, event-loop delay, memory, and dev/opt-in `__tbgDebugMetrics()`).
  - **M8.6.3:** Async `crypto.scrypt` room password hashing, lazy snapshot construction, tick-aligned broadcast cadence, and ownership-token `RoomSocketCoordinator` concurrency hardening.
  - **M8.6.4:** 30 Hz server snapshot broadcasting (every 2 ticks at 60 Hz physics) with monotonic catch-up timestamps and 75 ms `SnapshotInterpolator` tuning (`60 ms` extrapolation cap).
  - **M8.6.5 + Approach D:** Snapshot-relative `LocalBallShadow` with bounded local contact de-penetration (`<= 25` units) and C¹ smoothstep + slew-limited (`4.0/s`) proximity blending (`100–220` units) eliminating both local ball penetration and remote ghost touches, verified by **186 passing tests across 26 suites**.
- [x] **M9 — Multiplayer Bot Matches, Dynamic Triangle AI, Controller Switching & Core Stability**:
  - **Phase 1 (Lobby Toggle & Bot Spawning):** Host-only `fillWithBots` lobby setting, relaxed 1+ human start conditions, symmetric 1v1/2v2/3v3 kickoff formations, runtime-only `bot:red:N`/`bot:blue:N` entities, connected-human abandonment rules, and 3-layer PostgreSQL bot exclusion.
  - **Phase 2 (Dynamic Triangle Bot AI):** Server-side `BotManager` with Triangle of Defense incenter positioning, Triangle of Attack shooting cones, own-goal prevention, narrowly scoped endline-pinned unpin kicks, rising-edge `urgentDanger` dynamic role allocation, 5-state FSM, and human teammate priority.
  - **Phase 2.1 (Corner Deadlock Recovery):** Four-corner danger detection, congestion-gated 3-second tick deadlock tracking (`<= 1.5 × Ball.BALL_RADIUS`), least-favourable single-bot yield & open-pitch retreat, rebound clearance step, and 2.5 s re-trigger cooldown.
  - **Phase 3 (Server-Authoritative Controller Switching):** Explicit `entityControllers`/`humanControlledEntity`/`humanControlEpoch`/`aiControlledEntityIds` ownership, `Human → Entity` reservations, Q-key switching (`match:switchPlayer`), strict post-switch `controlEpoch` enforcement, cross-switch departed-entity cleanup, `ClientControlSwitcher`, same-tick `LocalPlayerPredictor.switchEntity()`, `ClientPerfMonitor.resetInputAckTracking()`, `SocketClient` reconnect join hydration, dual-renderer highlight rings, and team-bot-aware HUD.
  - **Core Stability Fixes:** Safe `parseRequestUrl()` HTTP `400` handling against malformed targets (`//`), `Ball.MAX_SPEED = 750`, sub-stepped wall collision (`CollisionSystem.advanceBallWithBoundaries`), player-wall pinch containment, and out-of-bounds fail-safe recovery, verified by **252 passing tests across 42 suites**.

### Up Next — Overlap Polish, Audio & End-to-End Verification
- [ ] **Player-to-Player Visual Overlap Refinement**: Evaluate and refine close-quarters player-to-player visual overlap between the predicted local player and 75 ms-interpolated remote players without compromising server authority.
- [ ] **Audio, Half-Time & End-to-End Tests**: Crowd and match audio wired to `StadiumEventBus`, optional half-time/side-swap support, and automated end-to-end browser tests.

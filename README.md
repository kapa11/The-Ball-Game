# ⚽ The Ball Game

> A fast-paced, top-down 2D physics soccer game built from scratch in TypeScript, powered by PixiJS 8 (with a full top-down stadium environment, dynamic crowd & floodlights), a headless zero-dependency physics engine, self-hosted Better Auth + Neon PostgreSQL (Drizzle ORM) durable match history, and a server-authoritative Node.js / Socket.IO multiplayer backend with private rooms.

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
| **M7 Part 2+ & M8** | 🎯 *(Up Next)* | **Snapshot Interpolation (next), Input Acknowledgement & Reconciliation, Local-Player Prediction, Latency/Jitter Testing, Future Half-Time & Crowd Audio Integration, and End-to-End Browser Tests**. |

---

## 🏗️ Architecture & Simulation Pipeline

The application cleanly separates responsibilities across **Authentication & Profiles**, **Persistent SocketClient**, **Private Room Management (`RoomManager`)**, **Match Lifecycle & Persistence (`MatchManager` + `MatchPersistenceService`)**, **Headless Simulation (`shared/game/`)**, and **Layered PixiJS Stadium & Gameplay Rendering (`GameClient`)**.

```
  [Browser Client]
  ┌─────────────────────────────────────────────────────────────────────┐
  │ 1. Bootstrap (main.ts)                                              │
  │    auth.getSession() ──► GET /api/me ──► AuthUI / ProfileSetupUI    │
  │                                  │ (Verified PlayerProfile)         │
  │                                  ▼                                  │
  │ 2. DashboardUI ──► Persistent SocketClient (Better Auth Bearer/Cookie)│
  │      ├── Create / Join Private Room (Room Name + Room Password)     │
  │      └── MatchHistoryPanel (GET /api/matches) ──► MatchDetailUI     │
  │      │                                                              │
  │      ▼                                                              │
  │ 3. RoomLobbyUI (Roster, RED/BLUE teams, Ready, Host Match Rules)    │
  │      │ Host clicks Start Match (room:startMatch, settings locked)   │
  │      ▼                                                              │
  │ 4. GameClient (Full-viewport PixiJS 8 Stadium + Pitch + Entities +  │
  │      Lighting + Non-overlapping Live Scoreboard & Top-Right HUD +   │
  │      InputTransmitter bounded/sequenced inputs)                     │
  │      │ Match completes / abandoned                                  │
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
  │   - In-process session validation       │      │ verification      │
  │                                         │      ├───────────────────┤
  │ HTTP API (/api/me, /api/matches/:id?)   │─────►│ players           │
  │   - Better Auth Bearer/Cookie auth      │      │ matches           │
  │   - Bounded DB retries & HTTP 503       │      │ match_players     │
  │                                         │      └───────────────────┘
  │ Portable DNS/DB Layer (dnsResilience)   │               ▲
  │   - 45s TTL DNS cache + resolve4        │               │ Async
  │   - Explicit sslmode=verify-full        │               │ serialized
  │                                         │               │ writes
  │ RoomManager (room:<roomId> channels)    │               │
  │   - Private rooms, scrypt passwords     │      ┌────────┴──────────┐
  │   - Host-only duration & goal settings  │      │ MatchPersistence  │
  │   - Teams, ready, 30s reconnect grace   │      │ Service (retries  │
  │                                         │      │ + bg recovery)    │
  │ MatchManager (<matchId> channels)       │──────┘
  │   - Per-match 60 Hz Game.update()       │
  │   - Seq validation & 750ms stale timeout│
  │   - Server-timestamp countdown clock    │
  │   - Goal limit & time expiry completion │
  │   - Kick latching & immediate broadcast │
  └─────────────────────────────────────────┘
```

### 1. Authentication, Profiles & Network Resilience (`server/src/auth/`, `server/src/net/`, `server/src/api/`)
- **Self-Hosted Better Auth (`server/src/auth/authCore.ts`, `server/src/auth/betterAuth.ts`, `client/src/auth/auth.ts`)**:
  - Previously, TBG used Neon Managed Auth (`@neondatabase/auth`), where browsers contacted `*.neonauth.*.aws.neon.tech` directly and the backend verified JWTs against a remote JWKS endpoint via `jose`. Following persistent DNS resolution failures on tested Jio networks (see [Section 10](#10-troubleshooting-jio-dns-resolution-issue-and-architectural-resolution)), authentication was migrated to **self-hosted Better Auth** running inside the existing Node.js backend at `/api/auth/*` (`https://api.roboskope.com/api/auth/*` in production).
  - Uses Better Auth's PostgreSQL Drizzle adapter (`drizzleAdapter(db, { provider: "pg" })`), UUID primary keys (`crypto.randomUUID()`), default `scrypt` password hashing, and the `bearer()` plugin alongside `HttpOnly` cookies (`SameSite=none; Secure` for cross-origin HTTPS production; `SameSite=lax` for local HTTP).
  - `validateSession()` validates Bearer tokens and session cookies **locally in-process** through Better Auth—no remote JWKS requests remain. Distinguishes invalid/expired/missing sessions (`401`) from transient database outages (`AuthServiceUnavailableError` → `503`) and missing config (`AuthConfigurationError`).
- **Portable DNS & PostgreSQL Resilience (`server/src/net/dnsResilience.ts`, `server/src/db/client.ts`)**: Uses a portable short-TTL DNS cache (45s, zero hardcoded IPs) with `dns.resolve4` and dual-stack `lookupAny` fallback, immediate cache invalidation on socket errors, a custom resilient `net.Socket` stream for `pg.Pool`, explicit `sslmode=verify-full` normalization (eliminating `pg-connection-string` deprecation warnings without weakening TLS), and bounded retries for idempotent DB reads (returning `503` if persistently unavailable).
- **Profile & Match APIs (`server/src/api/profile.ts`, `server/src/api/matches.ts`)**:
  - `GET/POST /api/me`: Derives `userId` strictly from the verified Better Auth session (Bearer token or cookie) with full validation (`400`, `401`, `404`, `409` for PG `23505`, `413`, `503`).
  - `GET /api/matches?limit=&offset=`: Paginated newest-first match history for the authenticated player (no N+1 queries).
  - `GET /api/matches/:id`: Authoritative match detail with participant roster, teams, and join/leave timestamps (UUID validation `400`, missing `404`, non-participant `403`).

### 2. Private Room Management & Host-Configurable Match Rules (`server/src/room/RoomManager.ts`)
- **Private Rooms Only**: Created and joined strictly by unique **Room Name** and salted `scrypt` **Room Password** (`timingSafeEqual`).
- **Host-Configurable Match Limits**: Rooms default to **5 minutes** (`300s`) and **5 goals**. The host can adjust duration (`1–30 min`) and goal limit (`1–20` goals) in the lobby via `room:updateSettings`; settings are validated server-side, synced to all room members via `room:state`, preserved on reconnect, and locked once the match starts.
- **Disconnect Grace Window vs. Voluntary Departure**:
  - Unexpected disconnects preserve membership, team, and ready state for **30 seconds**, automatically restoring the player (and current match clock/score) on reconnect.
  - Clicking **Leave Match** (in the lobby or during gameplay) or signing out sends `room:leave`, immediately removing room and match membership without invoking the grace window.

### 3. Authoritative `MatchManager` & Durable `MatchPersistenceService` (`server/src/match/`)
- **Server-Authoritative Clock & Dual End Conditions**: `MatchManager` tracks elapsed time directly from server timestamps (`startedAt`), broadcasting `remainingSeconds`, `durationSeconds`, and `goalLimit` inside existing snapshots. A match ends deterministically as soon as **RED reaches the goal limit**, **BLUE reaches the goal limit**, or **time expires**—emitting the final `FINISHED` snapshot once and finalizing exactly once.
- **Kick & Goal Immediate Broadcasts**: Rising-edge kicks are latched per tick, consumed once, and both kick and goal events bypass the 20 Hz broadcast throttle so gameplay and live scores respond immediately.
- **Non-Blocking Durable Persistence (`MatchPersistenceService.ts`)**: Serializes DB writes per `matchId` asynchronously off the 60 Hz tick loop (`recordMatchStart`, `recordParticipantLeft`, `recordParticipantRejoined`, idempotent `finalizeMatch`). Retains immutable `MatchArchiveRecord`s in `MatchManager` until DB finalization succeeds, with bounded exponential retries and a periodic background recovery timer.

### 4. Top-Down Stadium Environment & Responsive Gameplay UI (`client/src/render/stadium/`, `client/src/GameClient.ts`, `client/src/main.ts`)
- **Layered PixiJS 8 Stadium**: Renders a top-down stadium bowl surrounding the existing `FieldRenderer` (`backgroundLayer` → `fieldRenderer` → `entitiesLayer` → `lightingOverlay`) inside a responsive full-viewport container (`resizeTo: gameViewport`) that dynamically scales and centers the pitch across any browser window size.
- **Dynamic Procedural Crowd (`CrowdRenderer.ts`)**: Bakes spectators once into spatial stand sections (lower & upper tiers across all four stands and corners) plus independent jump clusters, animating spatially propagating **Mexican waves**, occasional individual/group jumps, and goal celebrations with zero per-frame geometry rebuilds.
- **Floodlights & Future Audio Hooks (`StadiumLightingRenderer.ts`, `StadiumEvents.ts`)**: Pre-baked corner floodlight beams and outer-stand vignette keep players and the ball crisp, while `StadiumEventBus` exposes decoupled `GOAL_SCORED`, `MATCH_KICKOFF`, `HIGH_DANGER_ATTACK`, `MATCH_FINISHED`, and continuous `ballGoalProximity` / `crowdExcitement` hooks for future audio integration.
- **Non-Overlapping Live Scoreboard & HUD**: A unified fixed `.tbg-game-topbar` keeps the live scoreboard (RED score, authoritative `MM:SS` countdown, goal limit, BLUE score) centered and the player HUD (`Room`, user, `Leave Match`, `Sign Out`) anchored top-right with responsive 2-row stacking on narrow viewports.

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

> **Note:** Input sequence numbers currently provide packet ordering and duplicate/out-of-order rejection. Full server input acknowledgements (`lastProcessedInputSeq`), snapshot interpolation, and client-side prediction/reconciliation are planned for **M7 Part 2+**.

---

## 🔬 Physics & Mechanics Under the Hood

### 1. Ball Friction & Decay
The ball maintains velocity across frames with exponential velocity decay and an $\epsilon$-threshold to zero micro-drift:

$$
\vec{v}_{\text{next}} = \vec{v} \cdot (1 - \mu \cdot dt)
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

### 4. Accessible Goal Pockets & Wall Bouncing
Field boundaries are decomposed into 12 `LineSegment` primitives enclosing the pitch and open left/right goal pockets. Both the ball (`WALL_RESTITUTION = 0.6`) and players (`PLAYER_WALL_RESTITUTION = 0.25`) resolve against the shared boundary via `CollisionSystem.resolveBodyBoundaryCollision()`, allowing players to enter and move freely inside either goal while bouncing cleanly off pitch walls, goal side walls, and goal back walls.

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
│       ├── style.css                    # Dark pitch UI, Dashboard, Lobby, Match History/Results & responsive HUD
│       ├── GameClient.ts                # Full-viewport PixiJS world container, stadium sync & sprite reconciliation
│       ├── api/
│       │   ├── profile.ts               # GET/POST /api/me client helpers & ProfileApiError
│       │   └── matches.ts               # GET /api/matches & GET /api/matches/:id client helpers
│       ├── auth/
│       │   ├── auth.ts                  # Better Auth client (better-auth/client), Bearer token & getSessionToken()
│       │   ├── AuthUI.ts                # Sign In / Sign Up UI with backend profile integration
│       │   └── ProfileSetupUI.ts        # Post-auth player profile creation screen
│       ├── dashboard/
│       │   └── DashboardUI.ts           # Clubhouse dashboard with RoomActionsPanel & MatchHistoryPanel
│       ├── lobby/
│       │   └── RoomLobbyUI.ts           # Private room lobby UI with host-configurable match rules
│       ├── matches/
│       │   ├── MatchHistoryPanel.ts     # Paginated Dashboard match history with Load More & retry
│       │   ├── MatchDetailUI.ts         # Match details view with full squads & timestamps
│       │   └── MatchResultsUI.ts        # Post-match authoritative results screen
│       ├── network/
│       │   └── SocketClient.ts          # Persistent authenticated Socket.IO client + backpressure guard
│       ├── rooms/
│       │   ├── RoomActionsPanel.ts      # Create Room & Join Room (Name + Password) forms
│       │   └── roomTypes.ts             # Shared room protocol type re-exports
│       ├── input/
│       │   ├── Input.ts                 # DOM keyboard listener + onClearKeys blur/visibility flush + reset()
│       │   ├── InputTransmitter.ts      # Bounded change-driven + 100 ms heartbeat sequenced input transmitter
│       │   ├── PlayerInput.ts           # Re-export from shared protocol
│       │   └── PlayerInputReader.ts     # Samples Input into PlayerInput + neutral() helper
│       └── render/
│           ├── BallRenderer.ts          # PixiJS ball visual sync
│           ├── FieldRenderer.ts         # PixiJS pitch lines, markings & goal posts
│           ├── PlayerRenderer.ts        # PixiJS player visual sync
│           └── stadium/
│               ├── StadiumRenderer.ts           # Top-level stadium layer orchestrator
│               ├── StadiumArchitectureRenderer.ts # Stadium bowl, tiers, aisles, apron, ad boards & towers
│               ├── CrowdRenderer.ts             # Batched procedural crowd (Mexican waves & jumps)
│               ├── StadiumLightingRenderer.ts   # Corner floodlight beams & depth vignette
│               └── StadiumEvents.ts             # Decoupled match event & intensity bus (future audio hook)
├── server/
│   ├── .env                             # DATABASE_URL, BETTER_AUTH_SECRET, BETTER_AUTH_URL, CLIENT_ORIGIN (gitignored)
│   ├── drizzle.config.ts                # Drizzle Kit PostgreSQL configuration
│   ├── drizzle/                         # Version-controlled SQL migrations (0000, 0001, 0002_woozy_darwin.sql)
│   ├── package.json                     # better-auth, Socket.io, Drizzle ORM, pg, tsx, TS
│   ├── tsconfig.json
│   └── src/
│       ├── index.ts                     # HTTP (/api/auth/*, /api/me, /api/matches*) + Socket.IO server
│       ├── net/
│       │   ├── dnsResilience.ts         # Portable DNS cache/fallback, resilient socket, sslmode=verify-full & DB retries
│       │   └── dnsResilience.test.ts    # DNS/DB resilience & 503 unit tests (6 tests)
│       ├── api/
│       │   ├── http.ts                  # Shared CORS (credentials + set-auth-token), Bearer extraction & safe logging
│       │   ├── profile.ts               # GET/POST /api/me player profile endpoints
│       │   ├── profileErrors.ts         # PG 23505, JSON, and payload-size error helpers
│       │   ├── profileErrorHandling.test.ts
│       │   ├── matches.ts               # GET /api/matches & GET /api/matches/:id endpoints
│       │   └── matches.test.ts          # Match History & Detail API unit tests (7 tests)
│       ├── auth/
│       │   ├── authCore.ts              # Pure Better Auth config, error classes & testable session validator
│       │   ├── betterAuth.ts            # Self-hosted Better Auth instance (Drizzle adapter, bearer plugin, /api/auth/*)
│       │   └── betterAuth.test.ts       # Better Auth config & session validation unit tests (9 tests)
│       ├── db/
│       │   ├── client.ts                # Bounded pg Pool with resilient socket & verify-full TLS
│       │   ├── health.ts                # DB connectivity check
│       │   ├── matchRepository.ts       # Idempotent transactional match/participant writes
│       │   ├── matchReadRepository.ts   # Match history & detail read queries with transient retries
│       │   └── schema.ts                # Better Auth (user, session, account, verification) & app (players, matches, match_players) schema
│       ├── match/
│       │   ├── MatchManager.ts          # Authoritative match lifecycle, server clock, seq/stale-input protection & archives
│       │   ├── MatchPersistenceService.ts # Per-match serialized async persistence + background retry scheduler
│       │   ├── MatchManager.test.ts     # MatchManager unit tests (12 tests)
│       │   ├── MatchPersistenceService.test.ts # Persistence & retry unit tests (7 tests)
│       │   ├── inputReliability.test.ts # Client InputTransmitter & server stale-input/seq unit tests (9 tests)
│       │   ├── matchRulesAndTimer.test.ts # Lobby rules, server timer & goal-limit tests (6 tests)
│       │   └── playerPhysics.test.ts    # Goal accessibility & player wall-bounce physics tests (5 tests)
│       └── room/
│           ├── RoomManager.ts           # Private rooms, scrypt passwords, match settings, teams, ready & 30s grace
│           └── RoomManager.test.ts      # RoomManager unit tests (8 tests)
├── shared/
│   ├── package.json                     # ES module package definition
│   ├── protocol.ts                      # Shared network protocol & API DTOs (inputs, snapshots, rooms, matches)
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

---

## 🚀 Getting Started

### Prerequisites
- [Node.js](https://nodejs.org/) (v20+ recommended)
- `npm`
- A Neon PostgreSQL database

### 1. Configure Environment Variables

Create `server/.env` (never commit secrets to Git):
```env
DATABASE_URL=postgresql://...
BETTER_AUTH_SECRET=<strong-random-secret>
BETTER_AUTH_URL=http://localhost:3000
CLIENT_ORIGIN=http://localhost:5173
```

- `DATABASE_URL`: Neon PostgreSQL connection string.
- `BETTER_AUTH_SECRET`: Private random secret (≥ 32 characters; generate via `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`). Must never be exposed to the frontend.
- `BETTER_AUTH_URL`: Backend's public authentication base URL (`http://localhost:3000` locally; `https://api.roboskope.com` in production).
- `CLIENT_ORIGIN`: Trusted browser origin allowed for CORS and Better Auth (`http://localhost:5173` locally; `https://the-ball-game-client.vercel.app` in production).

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

# Complete server, auth & input reliability test suite (71 tests across 13 suites)
node ./server/node_modules/tsx/dist/cli.mjs --test server/src/auth/betterAuth.test.ts server/src/match/inputReliability.test.ts server/src/net/dnsResilience.test.ts server/src/match/matchRulesAndTimer.test.ts server/src/match/playerPhysics.test.ts server/src/api/matches.test.ts server/src/api/profileErrorHandling.test.ts server/src/match/MatchPersistenceService.test.ts server/src/match/MatchManager.test.ts server/src/room/RoomManager.test.ts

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

### Up Next — M7 Part 2+ (Networking & Responsiveness)
- [ ] **Snapshot Interpolation *(Next)***:
  - Buffer incoming authoritative server snapshots.
  - Use server timestamps to establish a smooth render timeline slightly behind server time.
  - Interpolate player and ball positions between snapshots (with hard snaps on goal/kickoff resets).
  - Tune interpolation delay based on measured latency and jitter.
- [ ] **Input Acknowledgement & Reconciliation**: Build on the existing `seq` infrastructure (which currently provides ordering and stale/out-of-order rejection only) so snapshots acknowledge `lastProcessedInputSeq` per player and clients can reconcile against authoritative state.
- [ ] **Client-Side Prediction (Local Player)**: Predict local player movement at fixed 60 Hz using the shared simulation with smooth reconciliation error correction (deferring ball prediction unless empirically needed).
- [ ] **Empirical Latency & Jitter Testing**: Measure real-world network latency and jitter across networks and tune interpolation delay and `staleInputTimeoutMs`.

### Future (M8+)
- [ ] **Audio, Half-Time & End-to-End Tests**: Crowd audio wired to `StadiumEventBus`, optional half-time/side-swap support, and automated end-to-end browser tests.

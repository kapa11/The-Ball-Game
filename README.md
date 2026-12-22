# ⚽ The Ball Game

> A fast-paced, top-down 2D physics soccer game built from scratch in TypeScript, powered by PixiJS 8 (with a full top-down stadium environment, dynamic crowd & floodlights), a headless zero-dependency physics engine, Neon Auth + PostgreSQL (Drizzle ORM) durable match history, and a server-authoritative Node.js / Socket.IO multiplayer backend with private rooms.

![The Ball Game Pitch](docs/gameplay.png)

---

## 🎯 What is This?

**The Ball Game (TBG)** is an arcade-style, physics-driven 2D soccer game inspired by classic multiplayer browser games like HaxBall.

Instead of slapping together a quick prototype inside a monolithic rendering loop, this project is built from first principles:
- **Custom 2D Vector Math & Physics**: Circle-circle elastic collisions, player-player body collisions, momentum conservation with restitution, directional impulse kicking, goal-pocket accessibility, and air-hockey-like wall reflections (`PLAYER_WALL_RESTITUTION = 0.25`, `WALL_RESTITUTION = 0.6`).
- **Strict Separation of Concerns**: Game logic and physics know **nothing** about PixiJS, canvases, or the DOM. The entire simulation runs headless inside [`shared/game/`](shared/game/) and communicates via flat state snapshots.
- **Server-Authoritative Rooms, Matches & Clock**: `RoomManager` manages private password-protected lobbies (team switching, ready states, host-configurable duration & goal limits, host ownership, 30-second disconnect grace windows), while `MatchManager` owns per-match UUIDs, 60 Hz physics ticks, server-timestamp countdown clocks, kick latching, immediate kick/goal broadcasts, and immutable match archives.
- **End-to-End Accounts, Durable Persistence & Match History**: Powered by **Neon Auth** (`@neondatabase/auth` / Better Auth) with resilient server-side JWKS JWT verification (`jose`), **Neon PostgreSQL**, and **Drizzle ORM**. Match starts, participant joins/leaves, and idempotent final results are persisted asynchronously without ever blocking the 60 Hz simulation loop.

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
| **M6 — OCI Deployment** | 🎯 *(Up Next)* | Deploy the Node.js + Socket.IO backend behind TLS/WSS on Oracle Cloud Infrastructure and verify cross-network multiplayer. |
| **M7–M8** | 📋 *(Planned)* | **Netcode Tuning (Snapshot Interpolation / Latency Tuning), Future Half-Time & Crowd Audio Integration, and End-to-End Browser Tests**. |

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
  │ 2. DashboardUI ──► Persistent SocketClient (Neon Auth Bearer JWT)   │
  │      ├── Create / Join Private Room (Room Name + Room Password)     │
  │      └── MatchHistoryPanel (GET /api/matches) ──► MatchDetailUI     │
  │      │                                                              │
  │      ▼                                                              │
  │ 3. RoomLobbyUI (Roster, RED/BLUE teams, Ready, Host Match Rules)    │
  │      │ Host clicks Start Match (room:startMatch, settings locked)   │
  │      ▼                                                              │
  │ 4. GameClient (Full-viewport PixiJS 8 Stadium + Pitch + Entities +  │
  │      Lighting + Non-overlapping Live Scoreboard & Top-Right HUD)    │
  │      │ Match completes / abandoned                                  │
  │      ▼                                                              │
  │ 5. MatchResultsUI (GET /api/matches/:id authoritative summary)      │
  └──────────────────────────┬──────────────────────────────────────────┘
                             │ Persistent Authenticated Socket.IO & HTTP
                             ▼
  [Node.js Authoritative Server]                   [Neon PostgreSQL]
  ┌─────────────────────────────────────────┐      ┌───────────────────┐
  │ HTTP API (/api/me, /api/matches/:id?)   │─────►│ players           │
  │   - Resilient JWKS validation (jose)    │      │ matches           │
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
  │   - Server-timestamp countdown clock    │
  │   - Goal limit & time expiry completion │
  │   - Kick latching & immediate broadcast │
  └─────────────────────────────────────────┘
```

### 1. Authentication, Profiles & Network Resilience (`server/src/auth/`, `server/src/net/`, `server/src/api/`)
- **Resilient JWKS Validation (`server/src/auth/neonAuth.ts`)**: Verifies Neon Auth `EdDSA` JWTs against `${NEON_AUTH_URL}/.well-known/jwks.json` using `jose` (`createRemoteJWKSet` with 10-minute cache, 30-second cooldown, 8-second timeout, and non-blocking startup warmup via `warmUpJwks()`). Distinguishes token rejections (`401`) from auth-service outages/timeouts (`AuthServiceUnavailableError` → `503`) and missing config (`AuthConfigurationError`).
- **Portable DNS & PostgreSQL Resilience (`server/src/net/dnsResilience.ts`, `server/src/db/client.ts`)**: Uses a portable short-TTL DNS cache (45s, zero hardcoded IPs) with `dns.resolve4` and dual-stack `lookupAny` fallback, immediate cache invalidation on socket errors, a custom resilient `net.Socket` stream for `pg.Pool`, explicit `sslmode=verify-full` normalization (eliminating `pg-connection-string` deprecation warnings without weakening TLS), and bounded retries for idempotent DB reads (returning `503` if persistently unavailable).
- **Profile & Match APIs (`server/src/api/profile.ts`, `server/src/api/matches.ts`)**:
  - `GET/POST /api/me`: Derives `userId` strictly from the verified JWT with full validation (`400`, `401`, `404`, `409` for PG `23505`, `413`, `503`).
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
│   ├── .env.local                       # VITE_NEON_AUTH_URL, optional VITE_API_URL (gitignored)
│   ├── package.json                     # PixiJS v8, Socket.io-client, @neondatabase/auth, Vite, TS
│   ├── tsconfig.json
│   └── src/
│       ├── main.ts                      # Bootstrap, routing (Auth/Profile/Dashboard/Lobby/Game/Results/Detail) & HUD
│       ├── style.css                    # Dark pitch UI, Dashboard, Lobby, Match History/Results & responsive HUD
│       ├── GameClient.ts                # Full-viewport PixiJS world container, stadium sync & sprite reconciliation
│       ├── api/
│       │   ├── profile.ts               # GET/POST /api/me client helpers & ProfileApiError
│       │   └── matches.ts               # GET /api/matches & GET /api/matches/:id client helpers
│       ├── auth/
│       │   ├── auth.ts                  # Neon Auth client & getSessionToken()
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
│       │   └── SocketClient.ts          # Persistent authenticated Socket.IO client wrapper
│       ├── rooms/
│       │   ├── RoomActionsPanel.ts      # Create Room & Join Room (Name + Password) forms
│       │   └── roomTypes.ts             # Shared room protocol type re-exports
│       ├── input/
│       │   ├── Input.ts                 # DOM keyboard listener + blur/visibility flush + destroy()
│       │   ├── PlayerInput.ts           # Re-export from shared protocol
│       │   └── PlayerInputReader.ts     # Samples Input into PlayerInput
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
│   ├── .env                             # DATABASE_URL, NEON_AUTH_URL (gitignored)
│   ├── drizzle.config.ts                # Drizzle Kit PostgreSQL configuration
│   ├── drizzle/                         # Version-controlled SQL migrations
│   ├── package.json                     # Socket.io, Drizzle ORM, pg, jose, @neondatabase/auth, tsx, TS
│   ├── tsconfig.json
│   └── src/
│       ├── index.ts                     # HTTP + authenticated Socket.IO server, RoomManager, MatchManager & persistence
│       ├── net/
│       │   ├── dnsResilience.ts         # Portable DNS cache/fallback, resilient socket, sslmode=verify-full & DB retries
│       │   └── dnsResilience.test.ts    # DNS/DB resilience & 503 unit tests (6 tests)
│       ├── api/
│       │   ├── http.ts                  # Shared CORS, Bearer extraction, JSON response & safe error logging
│       │   ├── profile.ts               # GET/POST /api/me player profile endpoints
│       │   ├── profileErrors.ts         # PG 23505, JSON, and payload-size error helpers
│       │   ├── profileErrorHandling.test.ts
│       │   ├── matches.ts               # GET /api/matches & GET /api/matches/:id endpoints
│       │   └── matches.test.ts          # Match History & Detail API unit tests (7 tests)
│       ├── auth/
│       │   ├── neonAuth.ts              # Resilient JWKS JWT session validation (jose) + startup warmup
│       │   └── neonAuth.test.ts         # Auth & JWKS resilience unit tests (8 tests)
│       ├── db/
│       │   ├── client.ts                # Bounded pg Pool with resilient socket & verify-full TLS
│       │   ├── health.ts                # DB connectivity check
│       │   ├── matchRepository.ts       # Idempotent transactional match/participant writes
│       │   ├── matchReadRepository.ts   # Match history & detail read queries with transient retries
│       │   └── schema.ts                # players, matches, match_players Drizzle schema
│       ├── match/
│       │   ├── MatchManager.ts          # Authoritative match lifecycle, server clock, kick latching & archives
│       │   ├── MatchPersistenceService.ts # Per-match serialized async persistence + background retry scheduler
│       │   ├── MatchManager.test.ts     # MatchManager unit tests (12 tests)
│       │   ├── MatchPersistenceService.test.ts # Persistence & retry unit tests (7 tests)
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
- A Neon PostgreSQL database with Neon Auth enabled

### 1. Configure Environment Variables

Create `server/.env`:
```env
DATABASE_URL=postgresql://...
NEON_AUTH_URL=https://your-neon-auth-endpoint/neondb/auth
```

Create `client/.env.local`:
```env
VITE_NEON_AUTH_URL=https://your-neon-auth-endpoint/neondb/auth
VITE_API_URL=http://localhost:3000
```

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
# Server TypeScript check
./server/node_modules/.bin/tsc --noEmit -p server/tsconfig.json

# Complete server & physics test suite (61 tests across 10 suites)
node ./server/node_modules/tsx/dist/cli.mjs --test server/src/net/dnsResilience.test.ts server/src/match/matchRulesAndTimer.test.ts server/src/auth/neonAuth.test.ts server/src/match/playerPhysics.test.ts server/src/api/matches.test.ts server/src/api/profileErrorHandling.test.ts server/src/match/MatchPersistenceService.test.ts server/src/match/MatchManager.test.ts server/src/room/RoomManager.test.ts

# Client TypeScript check & production build (tsc + Vite)
npm --prefix client run build
```

---

## 💡 Engineering Insights & Lessons Learned

- **JWKS Verification vs. Cookie Proxying**: Neon Auth's client adapter replaces `session.data.session.token` with a signed `EdDSA` JWT (`set-auth-jwt`). Verifying that JWT locally against `${NEON_AUTH_URL}/.well-known/jwks.json` via `jose` eliminates per-request round-trips to the auth server and works seamlessly across both HTTP APIs and Socket.IO handshakes.
- **Portable DNS & TLS Resilience**: Dual-stack OS `getaddrinfo` (`A + AAAA`) can intermittently return `ENOTFOUND` on local routers even when IPv4 `A` records resolve cleanly. Combining a short-TTL DNS cache, `dns.resolve4` + dual-stack fallback, `sslmode=verify-full` normalization, and HTTP `503` separation keeps both Neon Auth JWKS and PostgreSQL connections reliable on Windows and portable for Linux/OCI.
- **Non-Blocking Serialized Match Persistence**: Database I/O never runs inside the 60 Hz simulation loop. `MatchPersistenceService` chains writes per `matchId`, uses idempotent upserts guarded by `WHERE status IN ('WAITING', 'PLAYING')`, and only releases `MatchManager`'s frozen archive once PostgreSQL commits finalization.
- **Batched Procedural Crowd Rendering**: Instead of thousands of animated PixiJS display objects, spectators are baked once into spatial stand sections and independent jump clusters. Per-frame updates touch only section transforms for spatially propagating Mexican waves and celebrations at minimal CPU cost.
- **Kick Latching & Snapshot Reconciliation**: Latching rising-edge kicks on the server and bypassing the 20 Hz broadcast throttle on kick and goal ticks eliminates dropped kicks and makes scoreboard updates instantaneous, while reconciling sprites strictly against `latestSnapshot.players` eliminates ghost players across all departure paths.

---

## 🗺️ Roadmap & Upcoming Milestones

### Completed
- [x] **Core 2D Physics & Pitch Rules (Checkpoints 1–2)**: Kinematics, elastic collisions, directional kicks, goal detection, and match state machine.
- [x] **Headless Shared Simulation & Authoritative 60 Hz Server (Checkpoints 3–4)**: `shared/game/`, `shared/protocol.ts`, 60 Hz server tick, 20 Hz snapshots, and browser focus input flush.
- [x] **Neon Auth, PostgreSQL Schema & Player Profiles (Checkpoints 5–6)**: Drizzle schema & migrations (`players`, `matches`, `match_players`), JWKS validation, `GET/POST /api/me`, and `AuthUI` / `ProfileSetupUI`.
- [x] **Authenticated Socket.IO & `MatchManager` (Checkpoint 7)**: Verified `players.id` bound to sockets, explicit match lifecycle, immutable archives, kick latching, and authoritative sprite reconciliation.
- [x] **Private Rooms & Graceful Departure (Checkpoint 8)**: `RoomManager` (name + salted `scrypt` password, host transfer, ready/team sync, 30s reconnect grace), persistent `SocketClient`, and unified **Leave Match** teardown.
- [x] **M5 — Durable Matches, Results, History, Stadium & Match Rules**: Async `MatchPersistenceService` with background retries, `GET /api/matches` & `GET /api/matches/:id`, Dashboard Match History, Match Details & Match Results screens, top-down PixiJS stadium with dynamic Mexican-wave crowd & floodlights, player goal-pocket accessibility & wall bouncing, host-configurable duration/goal limits, live scoreboard & server-authoritative countdown clock, portable DNS/DB resilience, and 61 passing unit tests.

### Up Next
- [ ] **M6 — OCI Deployment & Real-Network Verification**: Deploy the Node.js + Socket.IO backend behind TLS/WSS on Oracle Cloud Infrastructure and verify cross-network multiplayer.
- [ ] **M7–M8 — Netcode, Audio & Gameplay Extensions**: Snapshot interpolation, empirical latency tuning, crowd audio wired to `StadiumEventBus`, optional half-time/side-swap support, and end-to-end browser tests.

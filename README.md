# ⚽ The Ball Game

> A fast-paced, top-down 2D physics soccer game built from scratch in TypeScript, powered by PixiJS for rendering, a headless zero-dependency physics engine, Neon Auth + PostgreSQL (Drizzle ORM) player profiles, and a server-authoritative Node.js / Socket.IO multiplayer backend with private rooms.

![The Ball Game Pitch](docs/gameplay.png)

---

## 🎯 What is This?

**The Ball Game (TBG)** is an arcade-style, physics-driven 2D soccer game inspired by classic multiplayer browser games like HaxBall.

Instead of slapping together a quick prototype inside a monolithic rendering loop, this project is built from first principles:
- **Custom 2D Vector Math & Physics**: Circle-circle elastic collisions, player-player body collisions, momentum conservation with restitution, directional impulse kicking, and line-segment pitch boundary reflections.
- **Strict Separation of Concerns**: Game logic and physics know **nothing** about PixiJS, canvases, or the DOM. The entire simulation runs headless inside [`shared/game/`](shared/game/) and communicates via flat state snapshots.
- **Server-Authoritative Rooms & Matches**: `RoomManager` manages private password-protected lobbies (team switching, ready states, host ownership, 30-second disconnect grace windows), while `MatchManager` owns per-match UUIDs, 60 Hz physics ticks, kick latching, 20 Hz + immediate kick snapshot broadcasts, and immutable match archives.
- **End-to-End Accounts & Player Profiles**: Powered by **Neon Auth** (`@neondatabase/auth` / Better Auth) with server-side JWKS JWT verification (`jose`), **Neon PostgreSQL**, and **Drizzle ORM**. Stable database `players.id` UUIDs are bound to both HTTP APIs and Socket.IO connections.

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
| **Checkpoint 8** | ✅ | **Private Room Management & Graceful Departure**: Server-authoritative `RoomManager` (Room Name + salted `scrypt` password, team switching, ready states, host-only start, 30s reconnect grace), persistent `SocketClient` across Dashboard → Lobby → Game, unified **Leave Match** teardown, and 22 automated server unit tests. |
| **M5 — Durable Matches & History** | 🎯 *(Up Next)* | Persist match creation, participants, and idempotent final scores to PostgreSQL; add match history/detail APIs and end-of-match results UI. |
| **M6–M8** | 📋 *(Planned)* | **OCI Deployment & Real-Network Verification, Netcode Tuning (Interpolation/Prediction), and Frontend Polish**. |

---

## 🏗️ Architecture & Simulation Pipeline

The application cleanly separates responsibilities across **Authentication & Profiles**, **Persistent SocketClient**, **Private Room Management (`RoomManager`)**, **Match Lifecycle (`MatchManager`)**, **Headless Simulation (`shared/game/`)**, and **PixiJS Rendering (`GameClient`)**.

```
  [Browser Client]
  ┌─────────────────────────────────────────────────────────────────────┐
  │ 1. Bootstrap (main.ts)                                              │
  │    auth.getSession() ──► GET /api/me ──► AuthUI / ProfileSetupUI    │
  │                                  │ (Verified PlayerProfile)         │
  │                                  ▼                                  │
  │ 2. DashboardUI ──► Persistent SocketClient (Neon Auth Bearer JWT)   │
  │      │ Create / Join Private Room (Room Name + Room Password)       │
  │      ▼                                                              │
  │ 3. RoomLobbyUI (Real-time roster, RED/BLUE teams, Ready, Host)      │
  │      │ Host clicks Start Match (room:startMatch)                    │
  │      ▼                                                              │
  │ 4. GameClient (PixiJS 8 renderer + Input + Leave Match teardown)    │
  └──────────────────────────┬──────────────────────────────────────────┘
                             │ Persistent Authenticated Socket.IO
                             ▼
  [Node.js Authoritative Server]                   [Neon PostgreSQL]
  ┌─────────────────────────────────────────┐      ┌───────────────────┐
  │ HTTP API (/api/me)                      │─────►│ players           │
  │   - JWKS JWT validation (jose)          │      │ matches           │
  │                                         │      │ match_players     │
  │ Socket.IO Handshake (io.use)            │      └───────────────────┘
  │   - Verifies JWT & binds players.id     │
  │                                         │
  │ RoomManager (room:<roomId> channels)    │
  │   - Private rooms, scrypt passwords     │
  │   - Host, teams, ready, 30s grace       │
  │                                         │
  │ MatchManager (<matchId> channels)       │
  │   - Per-match 60 Hz Game.update()       │
  │   - Kick latching & immediate broadcast │
  │   - 20 Hz state snapshots & archives    │
  └─────────────────────────────────────────┘
```

### 1. Authentication & Player Profiles (`server/src/auth/`, `server/src/api/`, `client/src/auth/`)
- **Server-Side JWKS Validation (`server/src/auth/neonAuth.ts`)**: Verifies Neon Auth `EdDSA` JWTs against `${NEON_AUTH_URL}/.well-known/jwks.json` using `jose` (`createRemoteJWKSet` + `jwtVerify`) with strict issuer and audience checks.
- **Profile API (`server/src/api/profile.ts`)**: `GET /api/me` and `POST /api/me` derive `userId` strictly from the verified JWT (never trusting client-supplied IDs), enforce username/display name validation, and return proper HTTP status codes (`400` invalid JSON, `401` unauthorized, `404` missing profile, `409` duplicate username including Drizzle-wrapped `23505`, `413` oversized body).
- **Client Flow (`AuthUI.ts`, `ProfileSetupUI.ts`, `main.ts`)**: Supports Sign Up (auto-creating the player profile), Sign In (loading the database profile or prompting `ProfileSetupUI` on `404`), and session restoration on page load.

### 2. Private Room Management (`server/src/room/RoomManager.ts`)
- **Private Rooms Only**: Rooms are created and joined strictly by **Room Name** (unique, case-insensitive) and **Room Password** (hashed with salted `scrypt` and verified with `timingSafeEqual`). There is no public matchmaking or separate room code.
- **Real-Time Lobby Synchronization**: Server broadcasts authoritative `room:state` updates to `room:<roomId>` on join, leave, team switch (`RED`/`BLUE`), ready toggle, host reassignment, and disconnect/reconnect.
- **Host-Only Start Validation**: Only the room host can start a match, and only when at least 2 players are connected, all players are ready, and both `RED` and `BLUE` teams have at least one player.
- **Disconnect Grace Window vs. Voluntary Departure**:
  - Unexpected disconnects preserve room membership, team, and ready state for **30 seconds** (`reconnectGraceMs`), automatically restoring the player on reconnect.
  - Clicking **Leave Match** (available in both the lobby and active gameplay) or signing out sends `room:leave`, immediately removing room and match membership without invoking the grace window.

### 3. Authoritative `MatchManager` (`server/src/match/MatchManager.ts`)
- **Explicit Match Lifecycle**: Each match has a UUID (`crypto.randomUUID()`), tracks `WAITING` → `PLAYING` → `COMPLETED` / `ABANDONED`, records `createdAt`/`startedAt`/`endedAt` and final `redScore`/`blueScore`, and runs its 60 Hz tick loop **only** while `PLAYING`.
- **Kick Latching & Immediate Broadcast**: Rising-edge kick inputs are latched in `updatePlayerInput()` so subsequent `kick: false` packets cannot overwrite an unconsumed kick before the next physics tick, consumed exactly once per tick, and broadcast immediately (bypassing the 50 ms throttle without duplicate snapshots).
- **M5-Ready Immutable Archives**: Completed and abandoned matches are stored as runtime-frozen `MatchArchiveRecord` snapshots (with isolated `Date` clones) in `finishedMatches` until released via `releaseFinishedMatch(matchId)`.

### 4. Persistent `SocketClient` & Thin `GameClient` (`client/src/network/`, `client/src/GameClient.ts`)
- **Single Authenticated Connection**: `SocketClient` connects with `getSessionToken()` upon entering the Dashboard and stays alive across **Dashboard → Lobby → Game**, disconnecting cleanly on Sign Out.
- **Authoritative Sprite Reconciliation**: On every frame, `GameClient.update()` reconciles `playerRenderers` against `latestSnapshot.players` using stable database player IDs—creating sprites for new players, syncing active players, and destroying sprites absent from the authoritative snapshot (preventing ghost players).
- **Clean Teardown**: Leaving a match or receiving `matchCompleted` / `matchAbandoned` runs an idempotent teardown that removes the PixiJS ticker, destroys `GameClient`, `Input` DOM listeners, and the PixiJS `Application`, and returns cleanly to the Dashboard or Lobby.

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

### 4. Wall & Goal Boundary Physics
Field boundaries are decomposed into `LineSegment` primitives with closest-point reflection $\vec{v}' = \vec{v} - 2(\vec{v} \cdot \hat{n})\hat{n}$ scaled by wall restitution, and circular goal posts for natural deflections.

---

## ⏱️ Match Lifecycle & State Machines

### MatchManager Lifecycle (`server/src/match/MatchManager.ts`)
```mermaid
stateDiagram-v2
    [*] --> WAITING: createMatch()
    WAITING --> PLAYING: startMatch()
    WAITING --> ABANDONED: All players leave
    PLAYING --> COMPLETED: matchTime >= matchDuration
    PLAYING --> ABANDONED: All players disconnect
    COMPLETED --> [*]: Archive & cleanup
    ABANDONED --> [*]: Archive & cleanup
```

### In-Match Simulation State Machine (`shared/game/Game.ts`)
```mermaid
stateDiagram-v2
    [*] --> PLAYING
    PLAYING --> GOAL_SCORED: Ball crosses goal line
    PLAYING --> FINISHED: matchTime >= matchDuration
    GOAL_SCORED --> RESETTING: goalPauseTime >= goalPauseDuration
    RESETTING --> PLAYING: Reset ball & players to team kickoff spots
    FINISHED --> [*]
```

---

## 📂 Project Structure

```
The-Ball-Game/
├── client/
│   ├── index.html
│   ├── .env.local                     # VITE_NEON_AUTH_URL, optional VITE_API_URL (gitignored)
│   ├── package.json                   # PixiJS v8, Socket.io-client, @neondatabase/auth, Vite, TS
│   ├── tsconfig.json
│   └── src/
│       ├── main.ts                    # Bootstrap, routing (Auth/Profile/Dashboard/Lobby/Game) & teardown
│       ├── style.css                  # Dark football-pitch UI, Dashboard, Lobby & HUD styles
│       ├── GameClient.ts              # Thin PixiJS renderer + authoritative sprite reconciliation
│       ├── api/
│       │   └── profile.ts             # GET/POST /api/me client helpers & ProfileApiError
│       ├── auth/
│       │   ├── auth.ts                # Neon Auth client & getSessionToken()
│       │   ├── AuthUI.ts              # Sign In / Sign Up UI with backend profile integration
│       │   └── ProfileSetupUI.ts      # Post-auth player profile creation screen & helpers
│       ├── dashboard/
│       │   └── DashboardUI.ts         # Clubhouse dashboard header & room actions container
│       ├── lobby/
│       │   └── RoomLobbyUI.ts         # Server-authoritative private room lobby UI
│       ├── network/
│       │   └── SocketClient.ts        # Persistent authenticated Socket.IO client wrapper
│       ├── rooms/
│       │   ├── RoomActionsPanel.ts    # Create Room & Join Room (Name + Password) forms
│       │   └── roomTypes.ts           # Shared room protocol type re-exports
│       ├── input/
│       │   ├── Input.ts               # DOM keyboard listener + blur/visibility flush + destroy()
│       │   ├── PlayerInput.ts         # Re-export from shared protocol
│       │   └── PlayerInputReader.ts   # Samples Input into PlayerInput
│       └── render/
│           ├── BallRenderer.ts        # PixiJS ball visual sync
│           ├── FieldRenderer.ts       # PixiJS pitch lines, markings & goal nets
│           └── PlayerRenderer.ts      # PixiJS player visual sync
├── server/
│   ├── .env                           # DATABASE_URL, NEON_AUTH_URL (gitignored)
│   ├── drizzle.config.ts              # Drizzle Kit PostgreSQL configuration
│   ├── drizzle/                       # Version-controlled SQL migrations
│   ├── package.json                   # Socket.io, Drizzle ORM, pg, jose, @neondatabase/auth, tsx, TS
│   ├── tsconfig.json
│   └── src/
│       ├── index.ts                   # HTTP + authenticated Socket.IO server, RoomManager & MatchManager wiring
│       ├── api/
│       │   ├── profile.ts             # GET/POST /api/me player profile endpoints
│       │   ├── profileErrors.ts       # PG 23505, JSON, and payload-size error helpers
│       │   └── profileErrorHandling.test.ts
│       ├── auth/
│       │   └── neonAuth.ts            # JWKS JWT session validation (jose)
│       ├── db/
│       │   ├── client.ts              # Bounded pg Pool (Neon scale-to-zero tuned) & Drizzle client
│       │   ├── health.ts              # DB connectivity check
│       │   └── schema.ts              # players, matches, match_players Drizzle schema
│       ├── match/
│       │   ├── MatchManager.ts        # Authoritative match lifecycle, kick latching & immutable archives
│       │   └── MatchManager.test.ts   # MatchManager unit tests (12 tests)
│       └── room/
│           ├── RoomManager.ts         # Private rooms, scrypt passwords, teams, ready & 30s grace window
│           └── RoomManager.test.ts    # RoomManager unit tests (8 tests)
├── shared/
│   ├── package.json                   # ES module package definition
│   ├── protocol.ts                    # Shared network protocol DTOs (inputs, snapshots, rooms, matches)
│   └── game/                          # Headless multi-player simulation
│       ├── Game.ts                    # Match simulation & physics orchestrator
│       ├── game/                      # GameState, GoalDetector, MatchState, PlayerData, SimulationSnapshot
│       ├── math/                      # Vector2
│       ├── objects/                   # Ball, Field, Player
│       └── physics/                   # PhysicsBody, Collision, CollisionSystem, boundary/, geometry/
└── docs/
    └── gameplay.png                   # In-game pitch screenshot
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
3. Both players switch teams if desired and click **Mark Ready**.
4. The host clicks **Start Match** — both browsers transition into the same authoritative PixiJS match.
5. Clicking **Leave Match** cleanly removes the departing player from both the room and simulation and returns them to the Dashboard while the other player remains unaffected.

### 5. Run Verification Checks & Tests

```bash
# Server TypeScript check
./server/node_modules/.bin/tsc --noEmit -p server/tsconfig.json

# Server unit tests (RoomManager, MatchManager, Profile error handling)
node ./server/node_modules/tsx/dist/cli.mjs --test server/src/room/RoomManager.test.ts server/src/match/MatchManager.test.ts server/src/api/profileErrorHandling.test.ts

# Client production build (tsc + Vite)
npm --prefix client run build
```

---

## 💡 Engineering Insights & Lessons Learned

- **JWKS Verification vs. Cookie Proxying**: Neon Auth's client adapter replaces `session.data.session.token` with a signed `EdDSA` JWT (`set-auth-jwt`). Verifying that JWT locally against `${NEON_AUTH_URL}/.well-known/jwks.json` via `jose` eliminates unnecessary per-request round-trips to the auth server and works seamlessly for both HTTP APIs and Socket.IO handshakes.
- **Separating `RoomManager` from `MatchManager`**: Keeping lobby/room ownership (passwords, host transfer, ready states, 30s reconnect grace) decoupled from live simulation (`MatchManager` ticks, physics, and immutable archives) makes both layers independently testable and prepares clean lifecycle hooks for M5 database persistence.
- **Kick Latching & Immediate Broadcasts**: Edge-triggered 1-frame kicks from high-refresh-rate clients can be overwritten by the next frame's `kick: false` before a 60 Hz server tick fires. Latching rising-edge kicks on the server, consuming them once per tick, and bypassing the 20 Hz broadcast throttle on kick ticks eliminates dropped kicks and cuts visual kick latency.
- **Snapshot-Authoritative Sprite Reconciliation**: Relying on a separate `playerLeft` event to delete PixiJS sprites created a race condition where the next `requestAnimationFrame` re-spawned the departed player from the cached `latestSnapshot`. Reconciling `playerRenderers` strictly against `latestSnapshot.players` on every frame eliminates ghost sprites across all departure paths.

---

## 🗺️ Roadmap & Upcoming Milestones

### Completed
- [x] **Core 2D Physics & Pitch Rules (Checkpoints 1–2)**: Kinematics, elastic collisions, directional kicks, goal detection, and match state machine.
- [x] **Headless Shared Simulation & Authoritative 60 Hz Server (Checkpoints 3–4)**: `shared/game/`, `shared/protocol.ts`, 60 Hz server tick, 20 Hz snapshots, and browser focus input flush.
- [x] **Neon Auth, PostgreSQL Schema & Player Profiles (Checkpoints 5–6)**: Drizzle schema & migrations (`players`, `matches`, `match_players`), JWKS validation, `GET/POST /api/me`, and `AuthUI` / `ProfileSetupUI`.
- [x] **Authenticated Socket.IO & `MatchManager` (Checkpoint 7)**: Verified `players.id` bound to sockets, explicit match lifecycle, immutable archives, kick latching, and authoritative sprite reconciliation.
- [x] **Private Rooms & Graceful Departure (Checkpoint 8)**: `RoomManager` (name + salted `scrypt` password, host transfer, ready/team sync, 30s reconnect grace), persistent `SocketClient`, unified **Leave Match** teardown, and 22 passing unit tests.

### Up Next
- [ ] **M5 — Durable Matches, Results, and History**: Persist match creation, participants, and idempotent final scores to Neon PostgreSQL via `MatchManager` hooks; expose paginated match history and match detail endpoints; add in-game score/timer HUD, end-of-match results screen, and profile match history UI.
- [ ] **M6 — OCI Deployment & Real-Network Verification**: Deploy the Node.js + Socket.IO backend behind TLS/WSS on Oracle Cloud Infrastructure and verify cross-network multiplayer.
- [ ] **M8 — Netcode, UX & Operational Hardening**: Snapshot interpolation, empirical latency tuning, input rate/size hardening, and end-to-end browser tests.

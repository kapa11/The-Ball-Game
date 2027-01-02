import { randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import type { Team } from "../../../shared/game/game/PlayerData.ts";
import {
    DEFAULT_FIELD_ID,
    isValidFieldId,
} from "../../../shared/game/objects/createField.ts";
import {
    DEFAULT_FILL_WITH_BOTS,
    DEFAULT_GOAL_LIMIT,
    DEFAULT_MATCH_DURATION_SECONDS,
    MAX_GOAL_LIMIT,
    MAX_MATCH_DURATION_SECONDS,
    MIN_GOAL_LIMIT,
    MIN_MATCH_DURATION_SECONDS,
    type FieldId,
    type MatchSettings,
    type MaxPlayersOption,
    type RoomPlayerPayload,
    type RoomStatePayload,
    type RoomStatus,
} from "../../../shared/protocol.ts";
import { AttemptLimiter } from "../net/attemptLimiter.ts";
import type { AuthenticatedPlayerIdentity } from "../match/MatchManager.ts";

export interface MembershipOwnership {
    readonly playerId: string;
    readonly roomId: string;
    readonly ownerSocketId: string | null;
    readonly ownershipToken: number;
}

export interface MembershipOwnershipFilter {
    roomId?: string;
    ownerSocketId?: string | null;
    ownershipToken?: number;
}

export interface RoomPasswordHasher {
    hash(password: string, salt: Buffer): Promise<Buffer>;
    verify(
        password: string,
        salt: Buffer,
        expectedHash: Buffer
    ): Promise<boolean>;
}

export interface RoomTimerScheduler {
    setTimeout(
        callback: () => void,
        delayMs: number
    ): ReturnType<typeof setTimeout>;
    clearTimeout(timer: ReturnType<typeof setTimeout>): void;
}

export interface RoomMember {
    playerId: string;
    userId: string;
    username: string;
    displayName: string;
    team: Team;
    isReady: boolean;
    connected: boolean;
    ownerSocketId: string | null;
    ownershipToken: number;
    disconnectTimer: ReturnType<typeof setTimeout> | null;
}

interface PrivateRoom {
    roomId: string;
    name: string;
    normalizedName: string;
    passwordSalt: Buffer;
    passwordHash: Buffer;
    maxPlayers: MaxPlayersOption;
    hostPlayerId: string;
    status: RoomStatus;
    matchId: string | null;
    settings: MatchSettings;
    members: Map<string, RoomMember>;
    createdAt: Date;
}

export interface RoomLifecycleHooks {
    onRoomUpdated?: (room: RoomStatePayload) => void;
    /** `matchId` is the match the room was still playing, if any. */
    onRoomDeleted?: (roomId: string, matchId: string | null) => void;
    /** Fires when a disconnected member's grace period expires while the room still has other members. */
    onPlayerGraceExpired?: (playerId: string, matchId: string | null) => void;
}

export interface RoomManagerOptions {
    minPlayersToStart?: number;
    reconnectGraceMs?: number;
    hooks?: RoomLifecycleHooks;
    passwordHasher?: RoomPasswordHasher;
    scheduler?: RoomTimerScheduler;
}

export interface PreparedMatchStart {
    roomId: string;
    roomName: string;
    maxPlayers: MaxPlayersOption;
    settings: MatchSettings;
    participants: readonly (AuthenticatedPlayerIdentity & { team: Team })[];
}

const ALLOWED_MAX_PLAYERS: readonly MaxPlayersOption[] = [2, 4, 6];
const MIN_ROOM_NAME_LENGTH = 3;
const MAX_ROOM_NAME_LENGTH = 36;
const MIN_PASSWORD_LENGTH = 3;
const MAX_PASSWORD_LENGTH = 32;
const DEFAULT_MIN_PLAYERS_TO_START = 2;
const DEFAULT_RECONNECT_GRACE_MS = 30_000;
const MAX_WRONG_PASSWORDS = 10;
const WRONG_PASSWORD_WINDOW_MS = 60_000;

function hashPassword(password: string, salt: Buffer): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        scrypt(password, salt, 32, (err, derivedKey) => {
            if (err) {
                reject(err);
                return;
            }
            resolve(derivedKey);
        });
    });
}

async function verifyPassword(
    password: string,
    salt: Buffer,
    expectedHash: Buffer
): Promise<boolean> {
    const candidate = await hashPassword(password, salt);
    if (candidate.length !== expectedHash.length) {
        return false;
    }
    return timingSafeEqual(candidate, expectedHash);
}

function normalizeRoomName(rawName: string): string {
    return rawName.trim().toLowerCase();
}

export interface RoomCommitOptions {
    ownerSocketId?: string;
    shouldCommit?: () => boolean;
    onCommitted?: (
        ownership: MembershipOwnership,
        meta: { reconnectedExistingMember: boolean }
    ) => void;
}

export interface ReconnectPlayerOptions {
    ownerSocketId?: string;
}

export interface ReconnectPlayerResult {
    room: RoomStatePayload;
    ownership: MembershipOwnership;
}

const DEFAULT_PASSWORD_HASHER: RoomPasswordHasher = {
    hash: hashPassword,
    verify: verifyPassword,
};

const DEFAULT_TIMER_SCHEDULER: RoomTimerScheduler = {
    setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
    clearTimeout: (timer) => clearTimeout(timer),
};

export class RoomManager {
    private readonly rooms = new Map<string, PrivateRoom>();
    private readonly roomNameToId = new Map<string, string>();
    private readonly playerToRoomId = new Map<string, string>();
    private readonly matchIdToRoomId = new Map<string, string>();
    private readonly passwordAttempts = new AttemptLimiter(
        MAX_WRONG_PASSWORDS,
        WRONG_PASSWORD_WINDOW_MS
    );
    private nextOwnershipToken = 0;

    private readonly minPlayersToStart: number;
    private readonly reconnectGraceMs: number;
    private readonly hooks: RoomLifecycleHooks;
    private readonly passwordHasher: RoomPasswordHasher;
    private readonly scheduler: RoomTimerScheduler;

    constructor(options: RoomManagerOptions = {}) {
        this.minPlayersToStart =
            options.minPlayersToStart ?? DEFAULT_MIN_PLAYERS_TO_START;
        this.reconnectGraceMs =
            options.reconnectGraceMs ?? DEFAULT_RECONNECT_GRACE_MS;
        this.hooks = options.hooks ?? {};
        this.passwordHasher = options.passwordHasher ?? DEFAULT_PASSWORD_HASHER;
        this.scheduler = options.scheduler ?? DEFAULT_TIMER_SCHEDULER;
    }

    public async createRoom(
        host: AuthenticatedPlayerIdentity,
        input: {
            roomName: string;
            password: string;
            maxPlayers: number;
            fieldId?: unknown;
        },
        options?: RoomCommitOptions
    ): Promise<RoomStatePayload> {
        if (this.playerToRoomId.has(host.playerId)) {
            throw new Error("You are already in an active room");
        }

        const roomName = this.validateRoomName(input.roomName);
        const password = this.validatePassword(input.password);
        const maxPlayers = this.validateMaxPlayers(input.maxPlayers);
        const fieldId =
            input.fieldId !== undefined
                ? this.validateFieldId(input.fieldId)
                : DEFAULT_FIELD_ID;
        const normalizedName = normalizeRoomName(roomName);

        if (this.roomNameToId.has(normalizedName)) {
            throw new Error("A room with that name already exists");
        }

        const roomId = randomUUID();
        const passwordSalt = randomBytes(16);
        const passwordHash = await this.passwordHasher.hash(
            password,
            passwordSalt
        );

        // Abort before mutating state or notifying anyone if the caller became stale while hashing.
        if (options?.shouldCommit && !options.shouldCommit()) {
            throw new Error("Stale connection");
        }

        // Re-check invariants after async scrypt so concurrent requests cannot race.
        if (this.playerToRoomId.has(host.playerId)) {
            throw new Error("You are already in an active room");
        }

        if (this.roomNameToId.has(normalizedName)) {
            throw new Error("A room with that name already exists");
        }

        const ownershipToken = this.allocateOwnershipToken();
        const ownerSocketId = options?.ownerSocketId ?? null;
        const hostMember: RoomMember = {
            playerId: host.playerId,
            userId: host.userId,
            username: host.username,
            displayName: host.displayName,
            team: "RED",
            isReady: false,
            connected: true,
            ownerSocketId,
            ownershipToken,
            disconnectTimer: null,
        };

        const room: PrivateRoom = {
            roomId,
            name: roomName,
            normalizedName,
            passwordSalt,
            passwordHash,
            maxPlayers,
            hostPlayerId: host.playerId,
            status: "LOBBY",
            matchId: null,
            settings: {
                durationSeconds: DEFAULT_MATCH_DURATION_SECONDS,
                goalLimit: DEFAULT_GOAL_LIMIT,
                fillWithBots: DEFAULT_FILL_WITH_BOTS,
                fieldId,
            },
            members: new Map([[host.playerId, hostMember]]),
            createdAt: new Date(),
        };

        this.rooms.set(roomId, room);
        this.roomNameToId.set(normalizedName, roomId);
        this.playerToRoomId.set(host.playerId, roomId);

        const ownership: MembershipOwnership = {
            playerId: host.playerId,
            roomId,
            ownerSocketId,
            ownershipToken,
        };
        options?.onCommitted?.(ownership, { reconnectedExistingMember: false });

        const state = this.toPayload(room);
        this.hooks.onRoomUpdated?.(state);
        return state;
    }

    public async joinRoom(
        player: AuthenticatedPlayerIdentity,
        input: {
            roomName: string;
            password: string;
        },
        options?: RoomCommitOptions
    ): Promise<RoomStatePayload> {
        const roomName =
            typeof input.roomName === "string" ? input.roomName.trim() : "";
        const password =
            typeof input.password === "string" ? input.password.trim() : "";

        if (!roomName) {
            throw new Error("Room name is required");
        }

        if (!password) {
            throw new Error("Room password is required");
        }

        const normalizedName = normalizeRoomName(roomName);
        const roomId = this.roomNameToId.get(normalizedName);
        if (!roomId) {
            throw new Error("Room not found");
        }

        const room = this.rooms.get(roomId);
        if (!room) {
            throw new Error("Room not found");
        }

        const existingRoomId = this.playerToRoomId.get(player.playerId);
        if (existingRoomId && existingRoomId !== roomId) {
            throw new Error("You are already in another room");
        }

        // Counted before checking, so guesses sent all at once are limited too.
        if (!this.passwordAttempts.tryAttempt(player.playerId)) {
            throw new Error("Too many wrong passwords. Please wait a minute.");
        }

        const isValidPassword = await this.passwordHasher.verify(
            password,
            room.passwordSalt,
            room.passwordHash
        );
        if (isValidPassword) {
            this.passwordAttempts.giveBack(player.playerId);
        }

        // Abort before mutating membership or firing onRoomUpdated if the caller became stale while verifying.
        if (options?.shouldCommit && !options.shouldCommit()) {
            throw new Error("Stale connection");
        }

        if (!isValidPassword) {
            throw new Error("Incorrect room password");
        }

        // Re-check room existence and player membership after async scrypt.
        if (this.rooms.get(roomId) !== room) {
            throw new Error("Room not found");
        }

        const currentPlayerRoomId = this.playerToRoomId.get(player.playerId);
        if (currentPlayerRoomId && currentPlayerRoomId !== roomId) {
            throw new Error("You are already in another room");
        }

        const ownerSocketId = options?.ownerSocketId ?? null;
        const existingMember = room.members.get(player.playerId);
        if (existingMember) {
            if (existingMember.connected) {
                throw new Error("You are already in this room");
            }

            // Reconnect existing member within grace window and transfer ownership.
            this.clearDisconnectTimer(existingMember);
            const ownershipToken = this.allocateOwnershipToken();
            existingMember.connected = true;
            existingMember.username = player.username;
            existingMember.displayName = player.displayName;
            existingMember.ownerSocketId = ownerSocketId;
            existingMember.ownershipToken = ownershipToken;

            const ownership: MembershipOwnership = {
                playerId: player.playerId,
                roomId,
                ownerSocketId,
                ownershipToken,
            };
            options?.onCommitted?.(ownership, {
                reconnectedExistingMember: true,
            });

            const state = this.toPayload(room);
            this.hooks.onRoomUpdated?.(state);
            return state;
        }

        if (room.status !== "LOBBY") {
            throw new Error("Match has already started in this room");
        }

        if (room.members.size >= room.maxPlayers) {
            throw new Error("Room is full");
        }

        const team = this.assignBalancedTeam(room);
        const ownershipToken = this.allocateOwnershipToken();
        const member: RoomMember = {
            playerId: player.playerId,
            userId: player.userId,
            username: player.username,
            displayName: player.displayName,
            team,
            isReady: false,
            connected: true,
            ownerSocketId,
            ownershipToken,
            disconnectTimer: null,
        };

        room.members.set(player.playerId, member);
        this.playerToRoomId.set(player.playerId, roomId);

        const ownership: MembershipOwnership = {
            playerId: player.playerId,
            roomId,
            ownerSocketId,
            ownershipToken,
        };
        options?.onCommitted?.(ownership, { reconnectedExistingMember: false });

        const state = this.toPayload(room);
        this.hooks.onRoomUpdated?.(state);
        return state;
    }

    public setReady(playerId: string, isReady: boolean): RoomStatePayload {
        const room = this.requirePlayerRoom(playerId);

        if (room.status !== "LOBBY") {
            throw new Error("Cannot change ready state while match is in progress");
        }

        const member = room.members.get(playerId);
        if (!member) {
            throw new Error("Player is not a member of this room");
        }

        member.isReady = isReady === true;

        const state = this.toPayload(room);
        this.hooks.onRoomUpdated?.(state);
        return state;
    }

    public switchTeam(playerId: string, targetTeam: Team): RoomStatePayload {
        if (targetTeam !== "RED" && targetTeam !== "BLUE") {
            throw new Error("Invalid team");
        }

        const room = this.requirePlayerRoom(playerId);

        if (room.status !== "LOBBY") {
            throw new Error("Cannot switch teams while match is in progress");
        }

        const member = room.members.get(playerId);
        if (!member) {
            throw new Error("Player is not a member of this room");
        }

        if (member.team === targetTeam) {
            return this.toPayload(room);
        }

        const maxPerTeam = room.maxPlayers / 2;
        const targetCount = this.countTeamMembers(room, targetTeam);
        if (targetCount >= maxPerTeam) {
            throw new Error(`${targetTeam} team is full`);
        }

        member.team = targetTeam;

        const state = this.toPayload(room);
        this.hooks.onRoomUpdated?.(state);
        return state;
    }

    public updateSettings(
        requesterPlayerId: string,
        input: {
            durationSeconds?: unknown;
            goalLimit?: unknown;
            fillWithBots?: unknown;
            fieldId?: unknown;
        }
    ): RoomStatePayload {
        const room = this.requirePlayerRoom(requesterPlayerId);

        if (room.hostPlayerId !== requesterPlayerId) {
            throw new Error("Only the room host can change match settings");
        }

        if (room.status !== "LOBBY" || room.matchId !== null) {
            throw new Error(
                "Match settings are locked while a match is in progress"
            );
        }

        const nextDuration =
            input.durationSeconds !== undefined
                ? this.validateDurationSeconds(input.durationSeconds)
                : room.settings.durationSeconds;

        const nextGoalLimit =
            input.goalLimit !== undefined
                ? this.validateGoalLimit(input.goalLimit)
                : room.settings.goalLimit;

        const nextFillWithBots =
            input.fillWithBots !== undefined
                ? this.validateFillWithBots(input.fillWithBots)
                : room.settings.fillWithBots;

        const nextFieldId =
            input.fieldId !== undefined
                ? this.validateFieldId(input.fieldId)
                : room.settings.fieldId;

        room.settings = {
            durationSeconds: nextDuration,
            goalLimit: nextGoalLimit,
            fillWithBots: nextFillWithBots,
            fieldId: nextFieldId,
        };

        const state = this.toPayload(room);
        this.hooks.onRoomUpdated?.(state);
        return state;
    }

    public leaveRoom(
        playerId: string,
        expectedOwner?: MembershipOwnershipFilter
    ): {
        roomId: string;
        remainingRoom: RoomStatePayload | null;
    } | null {
        const roomId = this.playerToRoomId.get(playerId);
        if (!roomId) {
            return null;
        }

        const room = this.rooms.get(roomId);
        if (!room) {
            this.playerToRoomId.delete(playerId);
            return null;
        }

        const member = room.members.get(playerId);
        if (expectedOwner && !this.matchesOwnership(roomId, member, expectedOwner)) {
            return null;
        }

        this.playerToRoomId.delete(playerId);

        if (member) {
            this.clearDisconnectTimer(member);
            room.members.delete(playerId);
        }

        if (room.members.size === 0) {
            this.deleteRoom(room);
            return { roomId, remainingRoom: null };
        }

        if (room.hostPlayerId === playerId) {
            this.reassignHost(room);
        }

        const state = this.toPayload(room);
        this.hooks.onRoomUpdated?.(state);
        return { roomId, remainingRoom: state };
    }

    public handlePlayerDisconnect(
        playerId: string,
        expectedOwner?: MembershipOwnershipFilter
    ): RoomStatePayload | null {
        const roomId = this.playerToRoomId.get(playerId);
        if (!roomId) {
            return null;
        }

        const room = this.rooms.get(roomId);
        if (!room) {
            this.playerToRoomId.delete(playerId);
            return null;
        }

        const member = room.members.get(playerId);
        if (!member) {
            this.playerToRoomId.delete(playerId);
            return null;
        }

        if (expectedOwner && !this.matchesOwnership(roomId, member, expectedOwner)) {
            return null;
        }

        // Idempotent disconnect: a member already in the disconnected grace
        // state must not restart its timer or emit duplicate updates.
        if (!member.connected) {
            return null;
        }

        member.connected = false;
        this.clearDisconnectTimer(member);

        const scheduledToken = member.ownershipToken;
        member.disconnectTimer = this.scheduler.setTimeout(() => {
            this.expireDisconnectedMember(roomId, playerId, scheduledToken);
        }, this.reconnectGraceMs);

        const state = this.toPayload(room);
        this.hooks.onRoomUpdated?.(state);
        return state;
    }

    public reconnectPlayer(
        player: AuthenticatedPlayerIdentity,
        options?: ReconnectPlayerOptions
    ): ReconnectPlayerResult | null {
        const roomId = this.playerToRoomId.get(player.playerId);
        if (!roomId) {
            return null;
        }

        const room = this.rooms.get(roomId);
        if (!room) {
            this.playerToRoomId.delete(player.playerId);
            return null;
        }

        const member = room.members.get(player.playerId);
        if (!member) {
            this.playerToRoomId.delete(player.playerId);
            return null;
        }

        this.clearDisconnectTimer(member);
        const ownerSocketId = options?.ownerSocketId ?? null;
        const ownershipToken = this.allocateOwnershipToken();

        member.connected = true;
        member.username = player.username;
        member.displayName = player.displayName;
        member.ownerSocketId = ownerSocketId;
        member.ownershipToken = ownershipToken;

        const ownership: MembershipOwnership = {
            playerId: player.playerId,
            roomId,
            ownerSocketId,
            ownershipToken,
        };

        const state = this.toPayload(room);
        this.hooks.onRoomUpdated?.(state);
        return { room: state, ownership };
    }

    public handlePlayerReconnect(
        player: AuthenticatedPlayerIdentity,
        options?: ReconnectPlayerOptions
    ): RoomStatePayload | null {
        return this.reconnectPlayer(player, options)?.room ?? null;
    }

    public getMemberOwnership(playerId: string): MembershipOwnership | null {
        const roomId = this.playerToRoomId.get(playerId);
        if (!roomId) {
            return null;
        }

        const room = this.rooms.get(roomId);
        if (!room) {
            return null;
        }

        const member = room.members.get(playerId);
        if (!member) {
            return null;
        }

        return {
            playerId: member.playerId,
            roomId,
            ownerSocketId: member.ownerSocketId,
            ownershipToken: member.ownershipToken,
        };
    }

    public isOwnedBy(ownership: MembershipOwnership): boolean {
        const roomId = this.playerToRoomId.get(ownership.playerId);
        if (roomId !== ownership.roomId) {
            return false;
        }

        const room = this.rooms.get(ownership.roomId);
        if (!room) {
            return false;
        }

        const member = room.members.get(ownership.playerId);
        if (!member) {
            return false;
        }

        return (
            member.ownerSocketId === ownership.ownerSocketId &&
            member.ownershipToken === ownership.ownershipToken
        );
    }

    public prepareMatchStart(requesterPlayerId: string): PreparedMatchStart {
        const room = this.requirePlayerRoom(requesterPlayerId);

        if (room.hostPlayerId !== requesterPlayerId) {
            throw new Error("Only the room host can start the match");
        }

        if (room.status !== "LOBBY" || room.matchId !== null) {
            throw new Error("Match has already started");
        }

        const members = Array.from(room.members.values());
        const fillWithBots = room.settings.fillWithBots === true;

        if (fillWithBots) {
            if (members.length < 1) {
                throw new Error(
                    "At least 1 player is required to start the match"
                );
            }
        } else if (members.length < this.minPlayersToStart) {
            throw new Error(
                `At least ${this.minPlayersToStart} players are required to start the match`
            );
        }

        if (members.some((m) => !m.connected)) {
            throw new Error("All players must be connected before starting");
        }

        if (members.some((m) => !m.isReady)) {
            throw new Error("All players must be ready before starting");
        }

        const maxPerTeam = room.maxPlayers / 2;
        const redCount = this.countTeamMembers(room, "RED");
        const blueCount = this.countTeamMembers(room, "BLUE");

        if (!fillWithBots && (redCount < 1 || blueCount < 1)) {
            throw new Error("Both RED and BLUE teams must have at least one player");
        }

        if (redCount > maxPerTeam || blueCount > maxPerTeam) {
            throw new Error("Team capacity exceeded");
        }

        return {
            roomId: room.roomId,
            roomName: room.name,
            maxPlayers: room.maxPlayers,
            settings: { ...room.settings },
            participants: members.map((m) => ({
                playerId: m.playerId,
                userId: m.userId,
                username: m.username,
                displayName: m.displayName,
                team: m.team,
            })),
        };
    }

    public markMatchStarted(roomId: string, matchId: string): RoomStatePayload {
        const room = this.rooms.get(roomId);
        if (!room) {
            throw new Error(`Room not found: ${roomId}`);
        }

        room.status = "IN_MATCH";
        room.matchId = matchId;
        this.matchIdToRoomId.set(matchId, roomId);

        const state = this.toPayload(room);
        this.hooks.onRoomUpdated?.(state);
        return state;
    }

    public handleMatchEnded(matchId: string): RoomStatePayload | null {
        const roomId = this.matchIdToRoomId.get(matchId);
        if (!roomId) {
            return null;
        }

        this.matchIdToRoomId.delete(matchId);

        const room = this.rooms.get(roomId);
        if (!room) {
            return null;
        }

        room.status = "LOBBY";
        room.matchId = null;

        for (const member of room.members.values()) {
            member.isReady = false;
        }

        const state = this.toPayload(room);
        this.hooks.onRoomUpdated?.(state);
        return state;
    }

    /** True while a room, and so a player who may still come back, holds the match. */
    public hasRoomForMatch(matchId: string): boolean {
        return this.matchIdToRoomId.has(matchId);
    }

    /** True when another member (connected or in reconnect grace) remains in the room for `matchId`. */
    public hasOtherMembersInMatch(
        matchId: string,
        excludingPlayerId: string
    ): boolean {
        const roomId = this.matchIdToRoomId.get(matchId);
        if (!roomId) {
            return false;
        }
        const room = this.rooms.get(roomId);
        if (!room) {
            return false;
        }
        for (const memberId of room.members.keys()) {
            if (memberId !== excludingPlayerId) {
                return true;
            }
        }
        return false;
    }

    public getPlayerRoom(playerId: string): RoomStatePayload | null {
        const roomId = this.playerToRoomId.get(playerId);
        if (!roomId) {
            return null;
        }
        const room = this.rooms.get(roomId);
        return room ? this.toPayload(room) : null;
    }

    public getRoomById(roomId: string): RoomStatePayload | null {
        const room = this.rooms.get(roomId);
        return room ? this.toPayload(room) : null;
    }

    public getRoomCount(): number {
        return this.rooms.size;
    }

    public shutdown(): void {
        for (const room of this.rooms.values()) {
            for (const member of room.members.values()) {
                this.clearDisconnectTimer(member);
            }
        }
        this.rooms.clear();
        this.roomNameToId.clear();
        this.playerToRoomId.clear();
        this.matchIdToRoomId.clear();
    }

    private expireDisconnectedMember(
        roomId: string,
        playerId: string,
        expectedOwnershipToken: number
    ): void {
        const room = this.rooms.get(roomId);
        if (!room) {
            return;
        }

        const member = room.members.get(playerId);
        if (
            !member ||
            member.connected ||
            member.ownershipToken !== expectedOwnershipToken
        ) {
            return;
        }

        member.disconnectTimer = null;
        room.members.delete(playerId);

        if (this.playerToRoomId.get(playerId) === roomId) {
            this.playerToRoomId.delete(playerId);
        }

        if (room.members.size === 0) {
            this.deleteRoom(room);
            return;
        }

        if (room.hostPlayerId === playerId) {
            this.reassignHost(room);
        }

        const state = this.toPayload(room);
        this.hooks.onPlayerGraceExpired?.(playerId, room.matchId);
        this.hooks.onRoomUpdated?.(state);
    }

    private allocateOwnershipToken(): number {
        this.nextOwnershipToken += 1;
        return this.nextOwnershipToken;
    }

    private matchesOwnership(
        actualRoomId: string,
        member: RoomMember | undefined,
        expected: MembershipOwnershipFilter
    ): boolean {
        if (expected.roomId !== undefined && actualRoomId !== expected.roomId) {
            return false;
        }
        if (expected.ownerSocketId !== undefined) {
            if (!member || member.ownerSocketId !== expected.ownerSocketId) {
                return false;
            }
        }
        if (expected.ownershipToken !== undefined) {
            if (!member || member.ownershipToken !== expected.ownershipToken) {
                return false;
            }
        }
        return true;
    }

    private deleteRoom(room: PrivateRoom): void {
        for (const member of room.members.values()) {
            this.clearDisconnectTimer(member);
            if (this.playerToRoomId.get(member.playerId) === room.roomId) {
                this.playerToRoomId.delete(member.playerId);
            }
        }

        if (room.matchId) {
            this.matchIdToRoomId.delete(room.matchId);
        }

        this.rooms.delete(room.roomId);
        this.roomNameToId.delete(room.normalizedName);
        this.hooks.onRoomDeleted?.(room.roomId, room.matchId);
    }

    private reassignHost(room: PrivateRoom): void {
        // Prefer a connected member; fall back to the first remaining member.
        for (const member of room.members.values()) {
            if (member.connected) {
                room.hostPlayerId = member.playerId;
                return;
            }
        }

        const firstRemaining = room.members.values().next().value;
        if (firstRemaining) {
            room.hostPlayerId = firstRemaining.playerId;
        }
    }

    private clearDisconnectTimer(member: RoomMember): void {
        if (member.disconnectTimer !== null) {
            this.scheduler.clearTimeout(member.disconnectTimer);
            member.disconnectTimer = null;
        }
    }

    private requirePlayerRoom(playerId: string): PrivateRoom {
        const roomId = this.playerToRoomId.get(playerId);
        if (!roomId) {
            throw new Error("You are not in a room");
        }
        const room = this.rooms.get(roomId);
        if (!room) {
            this.playerToRoomId.delete(playerId);
            throw new Error("Room not found");
        }
        return room;
    }

    private countTeamMembers(room: PrivateRoom, team: Team): number {
        let count = 0;
        for (const member of room.members.values()) {
            if (member.team === team) {
                count++;
            }
        }
        return count;
    }

    private assignBalancedTeam(room: PrivateRoom): Team {
        const maxPerTeam = room.maxPlayers / 2;
        const redCount = this.countTeamMembers(room, "RED");
        const blueCount = this.countTeamMembers(room, "BLUE");

        if (redCount <= blueCount && redCount < maxPerTeam) {
            return "RED";
        }
        return "BLUE";
    }

    private validateRoomName(rawName: unknown): string {
        if (typeof rawName !== "string") {
            throw new Error("Room name is required");
        }
        const trimmed = rawName.trim();
        if (
            trimmed.length < MIN_ROOM_NAME_LENGTH ||
            trimmed.length > MAX_ROOM_NAME_LENGTH
        ) {
            throw new Error(
                `Room name must be between ${MIN_ROOM_NAME_LENGTH} and ${MAX_ROOM_NAME_LENGTH} characters`
            );
        }
        return trimmed;
    }

    private validatePassword(rawPassword: unknown): string {
        if (typeof rawPassword !== "string") {
            throw new Error("Room password is required");
        }
        const trimmed = rawPassword.trim();
        if (
            trimmed.length < MIN_PASSWORD_LENGTH ||
            trimmed.length > MAX_PASSWORD_LENGTH
        ) {
            throw new Error(
                `Room password must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters`
            );
        }
        return trimmed;
    }

    private validateMaxPlayers(rawMax: unknown): MaxPlayersOption {
        if (
            typeof rawMax !== "number" ||
            !ALLOWED_MAX_PLAYERS.includes(rawMax as MaxPlayersOption)
        ) {
            throw new Error("Max players must be 2, 4, or 6");
        }
        return rawMax as MaxPlayersOption;
    }

    private validateDurationSeconds(rawDuration: unknown): number {
        if (
            typeof rawDuration !== "number" ||
            !Number.isInteger(rawDuration) ||
            rawDuration < MIN_MATCH_DURATION_SECONDS ||
            rawDuration > MAX_MATCH_DURATION_SECONDS
        ) {
            throw new Error(
                `Match duration must be an integer between ${MIN_MATCH_DURATION_SECONDS} and ${MAX_MATCH_DURATION_SECONDS} seconds`
            );
        }
        return rawDuration;
    }

    private validateGoalLimit(rawGoalLimit: unknown): number {
        if (
            typeof rawGoalLimit !== "number" ||
            !Number.isInteger(rawGoalLimit) ||
            rawGoalLimit < MIN_GOAL_LIMIT ||
            rawGoalLimit > MAX_GOAL_LIMIT
        ) {
            throw new Error(
                `Goal limit must be an integer between ${MIN_GOAL_LIMIT} and ${MAX_GOAL_LIMIT}`
            );
        }
        return rawGoalLimit;
    }

    private validateFillWithBots(rawValue: unknown): boolean {
        if (typeof rawValue !== "boolean") {
            throw new Error("fillWithBots must be a boolean");
        }
        return rawValue;
    }

    private validateFieldId(rawValue: unknown): FieldId {
        if (!isValidFieldId(rawValue)) {
            throw new Error("Unsupported field");
        }
        return rawValue;
    }

    private toPayload(room: PrivateRoom): RoomStatePayload {
        const players: RoomPlayerPayload[] = Array.from(
            room.members.values(),
            (m) => ({
                playerId: m.playerId,
                username: m.username,
                displayName: m.displayName,
                team: m.team,
                isReady: m.isReady,
                isHost: m.playerId === room.hostPlayerId,
                connected: m.connected,
            })
        );

        return {
            roomId: room.roomId,
            name: room.name,
            maxPlayers: room.maxPlayers,
            hostPlayerId: room.hostPlayerId,
            status: room.status,
            matchId: room.matchId,
            settings: { ...room.settings },
            players,
        };
    }
}

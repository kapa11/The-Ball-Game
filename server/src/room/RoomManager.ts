import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import type { Team } from "../../../shared/game/game/PlayerData.ts";
import {
    DEFAULT_GOAL_LIMIT,
    DEFAULT_MATCH_DURATION_SECONDS,
    MAX_GOAL_LIMIT,
    MAX_MATCH_DURATION_SECONDS,
    MIN_GOAL_LIMIT,
    MIN_MATCH_DURATION_SECONDS,
    type MatchSettings,
    type MaxPlayersOption,
    type RoomPlayerPayload,
    type RoomStatePayload,
    type RoomStatus,
} from "../../../shared/protocol.ts";
import type { AuthenticatedPlayerIdentity } from "../match/MatchManager.ts";

export interface RoomMember {
    playerId: string;
    userId: string;
    username: string;
    displayName: string;
    team: Team;
    isReady: boolean;
    connected: boolean;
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
    onRoomDeleted?: (roomId: string) => void;
}

export interface RoomManagerOptions {
    minPlayersToStart?: number;
    reconnectGraceMs?: number;
    hooks?: RoomLifecycleHooks;
}

export interface PreparedMatchStart {
    roomId: string;
    roomName: string;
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

function hashPassword(password: string, salt: Buffer): Buffer {
    return scryptSync(password, salt, 32);
}

function verifyPassword(password: string, salt: Buffer, expectedHash: Buffer): boolean {
    const candidate = hashPassword(password, salt);
    if (candidate.length !== expectedHash.length) {
        return false;
    }
    return timingSafeEqual(candidate, expectedHash);
}

function normalizeRoomName(rawName: string): string {
    return rawName.trim().toLowerCase();
}

export class RoomManager {
    private readonly rooms = new Map<string, PrivateRoom>();
    private readonly roomNameToId = new Map<string, string>();
    private readonly playerToRoomId = new Map<string, string>();
    private readonly matchIdToRoomId = new Map<string, string>();

    private readonly minPlayersToStart: number;
    private readonly reconnectGraceMs: number;
    private readonly hooks: RoomLifecycleHooks;

    constructor(options: RoomManagerOptions = {}) {
        this.minPlayersToStart =
            options.minPlayersToStart ?? DEFAULT_MIN_PLAYERS_TO_START;
        this.reconnectGraceMs =
            options.reconnectGraceMs ?? DEFAULT_RECONNECT_GRACE_MS;
        this.hooks = options.hooks ?? {};
    }

    public createRoom(
        host: AuthenticatedPlayerIdentity,
        input: {
            roomName: string;
            password: string;
            maxPlayers: number;
        }
    ): RoomStatePayload {
        if (this.playerToRoomId.has(host.playerId)) {
            throw new Error("You are already in an active room");
        }

        const roomName = this.validateRoomName(input.roomName);
        const password = this.validatePassword(input.password);
        const maxPlayers = this.validateMaxPlayers(input.maxPlayers);
        const normalizedName = normalizeRoomName(roomName);

        if (this.roomNameToId.has(normalizedName)) {
            throw new Error("A room with that name already exists");
        }

        const roomId = randomUUID();
        const passwordSalt = randomBytes(16);
        const passwordHash = hashPassword(password, passwordSalt);

        const hostMember: RoomMember = {
            playerId: host.playerId,
            userId: host.userId,
            username: host.username,
            displayName: host.displayName,
            team: "RED",
            isReady: false,
            connected: true,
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
            },
            members: new Map([[host.playerId, hostMember]]),
            createdAt: new Date(),
        };

        this.rooms.set(roomId, room);
        this.roomNameToId.set(normalizedName, roomId);
        this.playerToRoomId.set(host.playerId, roomId);

        const state = this.toPayload(room);
        this.hooks.onRoomUpdated?.(state);
        return state;
    }

    public joinRoom(
        player: AuthenticatedPlayerIdentity,
        input: {
            roomName: string;
            password: string;
        }
    ): RoomStatePayload {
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

        if (!verifyPassword(password, room.passwordSalt, room.passwordHash)) {
            throw new Error("Incorrect room password");
        }

        const existingMember = room.members.get(player.playerId);
        if (existingMember) {
            if (existingMember.connected) {
                throw new Error("You are already in this room");
            }

            // Reconnect existing member within grace window
            this.clearDisconnectTimer(existingMember);
            existingMember.connected = true;
            existingMember.username = player.username;
            existingMember.displayName = player.displayName;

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
        const member: RoomMember = {
            playerId: player.playerId,
            userId: player.userId,
            username: player.username,
            displayName: player.displayName,
            team,
            isReady: false,
            connected: true,
            disconnectTimer: null,
        };

        room.members.set(player.playerId, member);
        this.playerToRoomId.set(player.playerId, roomId);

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

        room.settings = {
            durationSeconds: nextDuration,
            goalLimit: nextGoalLimit,
        };

        const state = this.toPayload(room);
        this.hooks.onRoomUpdated?.(state);
        return state;
    }

    public leaveRoom(playerId: string): {
        roomId: string;
        remainingRoom: RoomStatePayload | null;
    } | null {
        const roomId = this.playerToRoomId.get(playerId);
        if (!roomId) {
            return null;
        }

        const room = this.rooms.get(roomId);
        this.playerToRoomId.delete(playerId);

        if (!room) {
            return null;
        }

        const member = room.members.get(playerId);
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

    public handlePlayerDisconnect(playerId: string): RoomStatePayload | null {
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

        member.connected = false;
        this.clearDisconnectTimer(member);

        member.disconnectTimer = setTimeout(() => {
            this.expireDisconnectedMember(roomId, playerId);
        }, this.reconnectGraceMs);

        const state = this.toPayload(room);
        this.hooks.onRoomUpdated?.(state);
        return state;
    }

    public handlePlayerReconnect(
        player: AuthenticatedPlayerIdentity
    ): RoomStatePayload | null {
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
        member.connected = true;
        member.username = player.username;
        member.displayName = player.displayName;

        const state = this.toPayload(room);
        this.hooks.onRoomUpdated?.(state);
        return state;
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

        if (members.length < this.minPlayersToStart) {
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

        if (redCount < 1 || blueCount < 1) {
            throw new Error("Both RED and BLUE teams must have at least one player");
        }

        if (redCount > maxPerTeam || blueCount > maxPerTeam) {
            throw new Error("Team capacity exceeded");
        }

        return {
            roomId: room.roomId,
            roomName: room.name,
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

    private expireDisconnectedMember(roomId: string, playerId: string): void {
        const room = this.rooms.get(roomId);
        if (!room) {
            return;
        }

        const member = room.members.get(playerId);
        if (!member || member.connected) {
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
        this.hooks.onRoomUpdated?.(state);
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
        this.hooks.onRoomDeleted?.(room.roomId);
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
            clearTimeout(member.disconnectTimer);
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

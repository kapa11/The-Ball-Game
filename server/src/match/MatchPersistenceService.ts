import { normalizeFieldId } from "../../../shared/game/objects/createField.ts";
import type { MatchSummaryPayload } from "../../../shared/protocol.ts";
import {
    isBotPlayerId,
    type MatchArchiveRecord,
    type MatchParticipant,
} from "./MatchManager.ts";
import type {
    MatchPersistenceStore,
    MatchStartWriteInput,
} from "../db/matchRepository.ts";

export interface FailedFinalizationRecord {
    archive: MatchArchiveRecord;
    attempts: number;
    backgroundCycles: number;
    permanentlyFailed: boolean;
    lastError: string;
    failedAt: Date;
}

export interface MatchPersistenceStats {
    pendingQueues: number;
    failedFinalizations: number;
    permanentlyFailedFinalizations: number;
    failedStartCount: number;
    failedParticipantWriteCount: number;
    recoveredFinalizations: number;
}

export interface MatchPersistenceOptions {
    store: MatchPersistenceStore;
    maxRetries?: number;
    baseDelayMs?: number;
    maxDelayMs?: number;
    retryIntervalMs?: number;
    maxBackgroundRetryCycles?: number;
    maxRetainedFailures?: number;
    sleep?: (ms: number) => Promise<void>;
    onArchivePersisted?: (matchId: string) => void;
    logger?: {
        info?: (message: string, meta?: Record<string, unknown>) => void;
        error: (message: string, meta?: Record<string, unknown>) => void;
        warn: (message: string, meta?: Record<string, unknown>) => void;
    };
}

const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_BASE_DELAY_MS = 250;
const DEFAULT_MAX_DELAY_MS = 4_000;
const DEFAULT_RETRY_INTERVAL_MS = 30_000;
const DEFAULT_MAX_BACKGROUND_RETRY_CYCLES = 20;
const DEFAULT_MAX_RETAINED_FAILURES = 500;

// PostgreSQL SQLSTATE codes that indicate permanent data/schema errors (do not retry).
const NON_RETRYABLE_PG_CODES = new Set([
    "22P02", // invalid_text_representation
    "23502", // not_null_violation
    "23503", // foreign_key_violation
    "23514", // check_violation
    "42601", // syntax_error
    "42P01", // undefined_table
    "42703", // undefined_column
]);

function defaultSleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractSafeErrorMeta(error: unknown): {
    name: string;
    code: string | null;
    message: string;
    causeCode: string | null;
    causeMessage: string | null;
} {
    const err = error as Error & {
        code?: string;
        cause?: Error & { code?: string };
    };

    return {
        name: err?.name ?? "UnknownError",
        code: typeof err?.code === "string" ? err.code : null,
        message: err instanceof Error ? err.message : String(error),
        causeCode:
            typeof err?.cause?.code === "string" ? err.cause.code : null,
        causeMessage:
            err?.cause instanceof Error ? err.cause.message : null,
    };
}

function isRetryableError(error: unknown): boolean {
    const meta = extractSafeErrorMeta(error);
    if (meta.code && NON_RETRYABLE_PG_CODES.has(meta.code)) {
        return false;
    }
    if (meta.causeCode && NON_RETRYABLE_PG_CODES.has(meta.causeCode)) {
        return false;
    }
    return true;
}

export class MatchPersistenceService {
    private readonly store: MatchPersistenceStore;
    private readonly maxRetries: number;
    private readonly baseDelayMs: number;
    private readonly maxDelayMs: number;
    private readonly retryIntervalMs: number;
    private readonly maxBackgroundRetryCycles: number;
    private readonly maxRetainedFailures: number;
    private readonly sleep: (ms: number) => Promise<void>;
    private readonly onArchivePersisted?: (matchId: string) => void;
    private readonly logger: {
        info: (message: string, meta?: Record<string, unknown>) => void;
        error: (message: string, meta?: Record<string, unknown>) => void;
        warn: (message: string, meta?: Record<string, unknown>) => void;
    };

    private readonly matchQueues = new Map<string, Promise<void>>();
    private readonly finalizedMatchIds = new Set<string>();
    private readonly failedFinalizations = new Map<
        string,
        FailedFinalizationRecord
    >();
    private readonly retryingMatchIds = new Set<string>();

    private retryTimer: ReturnType<typeof setInterval> | null = null;
    private isBackgroundRetryRunning = false;

    private failedStartCount = 0;
    private failedParticipantWriteCount = 0;
    private recoveredFinalizations = 0;

    constructor(options: MatchPersistenceOptions) {
        this.store = options.store;
        this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
        this.baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
        this.maxDelayMs = options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
        this.retryIntervalMs =
            options.retryIntervalMs ?? DEFAULT_RETRY_INTERVAL_MS;
        this.maxBackgroundRetryCycles =
            options.maxBackgroundRetryCycles ??
            DEFAULT_MAX_BACKGROUND_RETRY_CYCLES;
        this.maxRetainedFailures =
            options.maxRetainedFailures ?? DEFAULT_MAX_RETAINED_FAILURES;
        this.sleep = options.sleep ?? defaultSleep;
        this.onArchivePersisted = options.onArchivePersisted;
        this.logger = {
            info:
                options.logger?.info ??
                ((msg, meta) => console.log(msg, meta ?? "")),
            error:
                options.logger?.error ??
                ((msg, meta) => console.error(msg, meta ?? "")),
            warn:
                options.logger?.warn ??
                ((msg, meta) => console.warn(msg, meta ?? "")),
        };
    }

    public startBackgroundRetry(): void {
        if (this.retryTimer !== null) {
            return;
        }

        this.retryTimer = setInterval(() => {
            void this.runBackgroundRetryCycle();
        }, this.retryIntervalMs);

        // Allow Node to exit cleanly even if stopBackgroundRetry was not called.
        if (typeof this.retryTimer.unref === "function") {
            this.retryTimer.unref();
        }
    }

    public stopBackgroundRetry(): void {
        if (this.retryTimer !== null) {
            clearInterval(this.retryTimer);
            this.retryTimer = null;
        }
    }

    public recordMatchStart(summary: MatchSummaryPayload): Promise<boolean> {
        const createdAt = new Date(summary.createdAt);
        const startedAt = summary.startedAt
            ? new Date(summary.startedAt)
            : new Date();

        // Runtime bot entities have no database user/player rows and must never
        // be written to match_players.
        const humanParticipants = summary.players.filter(
            (p) => !p.isBot && !isBotPlayerId(p.playerId)
        );

        const input: MatchStartWriteInput = {
            matchId: summary.matchId,
            fieldId: normalizeFieldId(summary.settings?.fieldId),
            createdAt,
            startedAt,
            redScore: summary.redScore,
            blueScore: summary.blueScore,
            participants: humanParticipants.map((p) => ({
                playerId: p.playerId,
                team: p.team,
                joinedAt: startedAt,
            })),
        };

        return this.enqueue(
            summary.matchId,
            "recordMatchStart",
            () => this.store.writeMatchStart(input),
            () => {
                this.failedStartCount++;
                this.logger.warn(
                    "Match start persistence failed; finalization will reconcile match and participants from archive",
                    { matchId: summary.matchId }
                );
            }
        );
    }

    public recordParticipantLeft(
        matchId: string,
        playerId: string,
        leftAt: Date
    ): Promise<boolean> {
        if (isBotPlayerId(playerId)) {
            return Promise.resolve(true);
        }

        const leftAtClone = new Date(leftAt.getTime());
        return this.enqueue(
            matchId,
            "recordParticipantLeft",
            () => this.store.writeParticipantLeft(matchId, playerId, leftAtClone),
            () => {
                this.failedParticipantWriteCount++;
                this.logger.warn(
                    "Participant departure persistence failed; finalization will reconcile participant left_at from archive",
                    { matchId, playerId }
                );
            }
        );
    }

    public recordParticipantRejoined(
        matchId: string,
        participant: MatchParticipant
    ): Promise<boolean> {
        if (participant.isBot || isBotPlayerId(participant.playerId)) {
            return Promise.resolve(true);
        }

        const rejoinInput = {
            playerId: participant.playerId,
            team: participant.team,
            joinedAt: new Date(participant.joinedAt.getTime()),
        };

        return this.enqueue(
            matchId,
            "recordParticipantRejoined",
            () => this.store.writeParticipantRejoined(matchId, rejoinInput),
            () => {
                this.failedParticipantWriteCount++;
                this.logger.warn(
                    "Participant rejoin persistence failed; finalization will reconcile participant state from archive",
                    { matchId, playerId: participant.playerId }
                );
            }
        );
    }

    public finalizeMatch(archive: MatchArchiveRecord): Promise<boolean> {
        const matchId = archive.matchId;

        if (this.finalizedMatchIds.has(matchId)) {
            return Promise.resolve(true);
        }

        // Explicitly strip runtime bot participants and normalize authoritative
        // fieldId before reaching the DB layer.
        const persistableArchive: MatchArchiveRecord = {
            ...archive,
            settings: {
                ...archive.settings,
                fieldId: normalizeFieldId(archive.settings?.fieldId),
            },
            participants: archive.participants.filter(
                (p) => !p.isBot && !isBotPlayerId(p.playerId)
            ),
        };

        const wasPreviouslyFailed = this.failedFinalizations.has(matchId);

        return this.enqueue(
            matchId,
            "finalizeMatch",
            async () => {
                if (this.finalizedMatchIds.has(matchId)) {
                    return;
                }

                await this.store.writeMatchFinalized(persistableArchive);
                this.finalizedMatchIds.add(matchId);

                const priorFailure = this.failedFinalizations.get(matchId);
                if (priorFailure || wasPreviouslyFailed) {
                    this.failedFinalizations.delete(matchId);
                    this.recoveredFinalizations++;
                    this.logger.info(
                        "Match persistence recovered previously failed finalization",
                        {
                            matchId,
                            backgroundCycles: priorFailure?.backgroundCycles ?? 0,
                        }
                    );
                }

                this.onArchivePersisted?.(matchId);
            },
            (lastError, attempts) => {
                // Preserve unfinished finalization for later retry; do NOT release archive.
                const existing = this.failedFinalizations.get(matchId);
                if (
                    !existing &&
                    this.failedFinalizations.size >= this.maxRetainedFailures
                ) {
                    this.logger.error(
                        "Match persistence failed-finalization retention cap reached",
                        {
                            matchId,
                            cap: this.maxRetainedFailures,
                        }
                    );
                    return;
                }

                this.failedFinalizations.set(matchId, {
                    archive,
                    attempts: (existing?.attempts ?? 0) + attempts,
                    backgroundCycles: existing?.backgroundCycles ?? 0,
                    permanentlyFailed: existing?.permanentlyFailed ?? false,
                    lastError,
                    failedAt: new Date(),
                });
            }
        );
    }

    public async retryFailedFinalizations(): Promise<{
        succeeded: string[];
        stillFailed: string[];
        skipped: string[];
    }> {
        const pending = Array.from(this.failedFinalizations.values());
        const succeeded: string[] = [];
        const stillFailed: string[] = [];
        const skipped: string[] = [];

        for (const record of pending) {
            const matchId = record.archive.matchId;

            if (
                record.permanentlyFailed ||
                this.retryingMatchIds.has(matchId) ||
                this.matchQueues.has(matchId)
            ) {
                skipped.push(matchId);
                continue;
            }

            this.retryingMatchIds.add(matchId);
            try {
                const ok = await this.finalizeMatch(record.archive);
                if (ok) {
                    succeeded.push(matchId);
                } else {
                    const updated = this.failedFinalizations.get(matchId);
                    if (updated) {
                        updated.backgroundCycles += 1;
                        if (
                            updated.backgroundCycles >=
                            this.maxBackgroundRetryCycles
                        ) {
                            updated.permanentlyFailed = true;
                            this.logger.error(
                                "Match persistence reached max background retry cycles; archive retained for manual recovery",
                                {
                                    matchId,
                                    backgroundCycles: updated.backgroundCycles,
                                    totalAttempts: updated.attempts,
                                    lastError: updated.lastError,
                                }
                            );
                        }
                    }
                    stillFailed.push(matchId);
                }
            } finally {
                this.retryingMatchIds.delete(matchId);
            }
        }

        return { succeeded, stillFailed, skipped };
    }

    public async runBackgroundRetryCycle(): Promise<boolean> {
        if (this.isBackgroundRetryRunning) {
            return false;
        }

        if (this.failedFinalizations.size === 0) {
            return false;
        }

        this.isBackgroundRetryRunning = true;
        try {
            await this.retryFailedFinalizations();
            return true;
        } finally {
            this.isBackgroundRetryRunning = false;
        }
    }

    public getFailedFinalizations(): readonly FailedFinalizationRecord[] {
        return Array.from(this.failedFinalizations.values());
    }

    public getStats(): MatchPersistenceStats {
        let permanentlyFailedFinalizations = 0;
        for (const record of this.failedFinalizations.values()) {
            if (record.permanentlyFailed) {
                permanentlyFailedFinalizations++;
            }
        }

        return {
            pendingQueues: this.matchQueues.size,
            failedFinalizations: this.failedFinalizations.size,
            permanentlyFailedFinalizations,
            failedStartCount: this.failedStartCount,
            failedParticipantWriteCount: this.failedParticipantWriteCount,
            recoveredFinalizations: this.recoveredFinalizations,
        };
    }

    public getPendingQueueCount(): number {
        return this.matchQueues.size;
    }

    /** Waits for the writes in progress, up to `timeoutMs`. Returns false if some are left. */
    public async waitForWrites(timeoutMs: number): Promise<boolean> {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<void>((resolve) => {
            timer = setTimeout(resolve, timeoutMs);
        });
        await Promise.race([Promise.allSettled(this.matchQueues.values()), timeout]);
        clearTimeout(timer);
        return this.matchQueues.size === 0;
    }

    private enqueue(
        matchId: string,
        operationName: string,
        task: () => Promise<void>,
        onExhausted?: (lastErrorMessage: string, attempts: number) => void
    ): Promise<boolean> {
        const previous = this.matchQueues.get(matchId) ?? Promise.resolve();

        let succeeded = false;

        const next = previous
            .catch(() => {
                // Keep per-match chain alive even if an earlier write failed.
            })
            .then(async () => {
                succeeded = await this.executeWithRetry(
                    matchId,
                    operationName,
                    task,
                    onExhausted
                );
            });

        const tracked = next.finally(() => {
            if (this.matchQueues.get(matchId) === tracked) {
                this.matchQueues.delete(matchId);
            }
        });

        this.matchQueues.set(matchId, tracked);

        return tracked.then(() => succeeded);
    }

    private async executeWithRetry(
        matchId: string,
        operationName: string,
        task: () => Promise<void>,
        onExhausted?: (lastErrorMessage: string, attempts: number) => void
    ): Promise<boolean> {
        const maxAttempts = this.maxRetries + 1;
        let lastErrorMessage = "Unknown persistence error";

        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            try {
                await task();
                return true;
            } catch (error) {
                const meta = extractSafeErrorMeta(error);
                lastErrorMessage = meta.causeMessage ?? meta.message;

                const canRetry =
                    attempt < maxAttempts && isRetryableError(error);

                if (canRetry) {
                    const delayMs = Math.min(
                        this.baseDelayMs * Math.pow(2, attempt - 1),
                        this.maxDelayMs
                    );
                    this.logger.warn(
                        `Match persistence ${operationName} failed; retrying`,
                        {
                            matchId,
                            attempt,
                            maxAttempts,
                            delayMs,
                            ...meta,
                        }
                    );
                    await this.sleep(delayMs);
                    continue;
                }

                this.logger.error(
                    `Match persistence ${operationName} failed permanently after ${attempt} attempt(s)`,
                    {
                        matchId,
                        attempt,
                        maxAttempts,
                        ...meta,
                    }
                );
                onExhausted?.(lastErrorMessage, attempt);
                return false;
            }
        }

        return false;
    }
}

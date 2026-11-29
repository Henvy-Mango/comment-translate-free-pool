import { FREE_TRANSLATION_TOTAL_TIMEOUT_MS } from './config';
import { abortErrorFromSignal } from './http';
import {
    classifyFreeFailure,
    getDynamicFreeProviderWeight,
    getFreeFailureCooldown,
    getFreeFailureStatus,
    getFreeHedgeDelayMs,
    MAX_FREE_COOLDOWN_MS,
    observeFreeProviderPerformance,
    selectWeightedFreeCandidate,
    type FreeFailureCategory,
    type FreeProviderPerformance,
} from './routingPolicy';

export interface FreeFallbackLease {
    holdUntil(settlement: PromiseLike<unknown>): void;
}

export interface FreeFallbackCandidate {
    readonly identity: string;
    readonly label: string;
    readonly weight?: number;
    readonly maxConcurrency?: number;
    readonly minIntervalMs?: number;
    readonly translate: (signal: AbortSignal, lease: FreeFallbackLease) => Promise<unknown>;
}

export type FreeFallbackAttemptOutcome = 'success' | 'error' | 'timeout' | 'cancelled';

export interface FreeFallbackAttempt {
    readonly identity: string;
    readonly outcome: FreeFallbackAttemptOutcome;
    readonly durationMs: number;
    readonly error?: string;
}

export interface FreeFallbackOptions {
    readonly signal?: AbortSignal;
    readonly lease?: FreeFallbackLease;
    readonly onAttempt?: (attempt: FreeFallbackAttempt) => void;
    readonly timeoutMs: number;
    readonly cooldownMs: number;
    readonly mode?: 'balanced' | 'sequential';
    readonly deadline?: number;
}

export interface PersistedFreeHealth {
    identity: string;
    retryAt: number;
    failures: number;
    category: FreeFailureCategory;
    performance?: FreeProviderPerformance;
}

export interface FreeHealthPersistence {
    load(): Promise<unknown>;
    save(entries: readonly PersistedFreeHealth[]): Promise<void>;
}

export interface FreeFallbackDependencies {
    readonly random?: () => number;
    readonly persistence?: FreeHealthPersistence;
}

export interface FreeFallbackRunner {
    (candidates: readonly FreeFallbackCandidate[], options: FreeFallbackOptions): Promise<string>;
    getHealthSnapshot(): Promise<readonly PersistedFreeHealth[]>;
    resetHealth(): Promise<void>;
}

interface Health {
    retryAt: number;
    generation: number;
    probing: boolean;
    failures: number;
    category: FreeFailureCategory;
    active: number;
    nextAttemptAt: number;
    performance?: FreeProviderPerformance;
}

class AttemptTimeoutError extends Error {
    readonly kind = 'timeout';
    readonly retryable = false;
    constructor() {
        super('请求超时');
    }
}

class FreePoolExhaustedError extends Error {
    readonly kind = 'provider';
    readonly retryable = false;
}

export class UntranslatedFreeResultError extends Error {
    readonly freeFailure = 'request';
    constructor() {
        super('返回未翻译原文');
    }
}

export class WrongLanguageFreeResultError extends Error {
    readonly freeFailure = 'request';
    constructor() {
        super('返回的译文语言与目标语言不符');
    }
}

class InvalidTranslationError extends Error {
    constructor() {
        super('未返回有效译文');
    }
}

function attemptOutcome(error: unknown, signal?: AbortSignal): FreeFallbackAttemptOutcome {
    if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
        return 'cancelled';
    }
    return error instanceof AttemptTimeoutError ? 'timeout' : 'error';
}

function safeFailure(error: unknown): string {
    const status = getFreeFailureStatus(error);
    if (status !== undefined) {
        return `HTTP ${status}`;
    }
    if (
        error instanceof AttemptTimeoutError
        || error instanceof InvalidTranslationError
        || error instanceof UntranslatedFreeResultError
        || error instanceof WrongLanguageFreeResultError
    ) {
        return error.message;
    }
    if (error instanceof Error && error.message) {
        return error.message;
    }
    return '请求失败';
}

function runAttempt(
    candidate: FreeFallbackCandidate,
    timeoutMs: number,
    signal?: AbortSignal,
): {
    result: Promise<string>;
    settlement: Promise<void>;
} {
    const controller = new AbortController();
    const heldSettlements: Promise<void>[] = [];
    let acceptsHolds = true;
    const lease: FreeFallbackLease = {
        holdUntil(settlement) {
            if (!acceptsHolds) {
                throw new Error('免费翻译线路已结束，无法继续占用并发槽');
            }
            heldSettlements.push(Promise.resolve(settlement).then(() => undefined, () => undefined));
        },
    };
    const operation = Promise.resolve().then(() => {
        if (controller.signal.aborted) {
            throw abortErrorFromSignal(controller.signal);
        }
        return candidate.translate(controller.signal, lease);
    });
    const settlement = operation.then(() => undefined, () => undefined).then(async () => {
        acceptsHolds = false;
        await Promise.all(heldSettlements);
    });
    let timer: ReturnType<typeof setTimeout>;
    let onAbort: () => void;
    const result = new Promise<string>((resolve, reject) => {
        onAbort = () => {
            reject(abortErrorFromSignal(signal!));
            controller.abort(signal?.reason);
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        timer = setTimeout(() => {
            reject(new AttemptTimeoutError());
            controller.abort();
        }, Math.max(1, timeoutMs));
        if (signal?.aborted) {
            onAbort();
        }
        operation.then(value => {
            if (typeof value !== 'string' || !value.trim()) {
                reject(new InvalidTranslationError());
            } else {
                resolve(value);
            }
        }, reject);
    });
    return {
        result: result.finally(() => {
            clearTimeout(timer!);
            signal?.removeEventListener('abort', onAbort!);
        }),
        settlement,
    };
}

async function boundedStorage<T>(
    request: Promise<T>,
    limitMs = 1000,
    signal?: AbortSignal,
): Promise<T | undefined> {
    let timer: ReturnType<typeof setTimeout>;
    let onAbort!: () => void;
    try {
        return await Promise.race([
            request.catch(() => undefined),
            new Promise<undefined>((resolve, reject) => {
                timer = setTimeout(() => resolve(undefined), Math.max(0, limitMs));
                onAbort = () => reject(abortErrorFromSignal(signal!));
                signal?.addEventListener('abort', onAbort, { once: true });
            }),
        ]);
    } finally {
        clearTimeout(timer!);
        signal?.removeEventListener('abort', onAbort);
    }
}

export function createFreeFallbackRunner(
    maxConcurrency = 3,
    dependencies: FreeFallbackDependencies = {},
): FreeFallbackRunner {
    const health = new Map<string, Health>();
    const queue: Array<{ deadline: number; wake: () => void }> = [];
    const availabilityWaiters = new Set<() => void>();
    const concurrency = Math.max(1, Math.floor(maxConcurrency));
    const random = dependencies.random ?? Math.random;
    let active = 0;
    let hedgeActive = false;
    let hedgeCredit = 1;
    let loaded: Promise<void> | undefined;
    let saving: Promise<void> | undefined;
    let pendingSave: readonly PersistedFreeHealth[] | undefined;

    function getHealth(identity: string): Health {
        let state = health.get(identity);
        if (!state) {
            state = {
                retryAt: 0,
                generation: 0,
                probing: false,
                failures: 0,
                category: 'unavailable',
                active: 0,
                nextAttemptAt: 0,
            };
            health.set(identity, state);
            if (health.size > 128) {
                const evict = [...health].find(([key, item]) => key !== identity && !item.active && !item.probing);
                if (evict) {
                    health.delete(evict[0]);
                }
            }
        } else {
            health.delete(identity);
            health.set(identity, state);
        }
        return state;
    }

    async function loadHealth(): Promise<void> {
        loaded ??= (async () => {
            const entries = await boundedStorage(Promise.resolve().then(() => dependencies.persistence!.load()));
            if (!Array.isArray(entries)) {
                return;
            }
            for (const entry of entries.slice(0, 128)) {
                if (!entry || typeof entry !== 'object') {
                    continue;
                }
                const { identity, retryAt, failures, category, performance } = entry as Partial<PersistedFreeHealth>;
                const validPerformance = performance
                    && typeof performance === 'object'
                    && Number.isFinite(performance.reliability)
                    && performance.reliability >= 0
                    && performance.reliability <= 1
                    && Number.isFinite(performance.latencyMs)
                    && performance.latencyMs >= 1
                    && performance.latencyMs <= 60_000
                    && Number.isFinite(performance.observedAt)
                    && performance.observedAt >= 0;
                if (
                    typeof identity !== 'string'
                    || !/^[a-zA-Z0-9:._-]{1,160}$/u.test(identity)
                    || typeof retryAt !== 'number'
                    || !Number.isFinite(retryAt)
                    || retryAt < 0
                    || typeof failures !== 'number'
                    || !Number.isInteger(failures)
                    || failures < 0
                    || failures > 100
                    || (failures === 0 && !validPerformance)
                    || !['rate-limit', 'quota', 'blocked', 'unavailable', 'request'].includes(category as string)
                ) {
                    continue;
                }
                const state = getHealth(identity);
                state.retryAt = Math.min(retryAt, Date.now() + MAX_FREE_COOLDOWN_MS);
                state.failures = failures;
                state.category = category!;
                if (validPerformance) {
                    state.performance = {
                        reliability: performance.reliability,
                        latencyMs: performance.latencyMs,
                        observedAt: Math.min(Date.now(), performance.observedAt),
                    };
                }
            }
        })();
        await loaded;
    }

    function persistHealth(): void {
        const persistence = dependencies.persistence;
        if (!persistence) {
            return;
        }
        pendingSave = [...health]
            .filter(([, item]) => item.failures > 0 || item.performance)
            .slice(-128)
            .map(([identity, item]) => ({
                identity,
                retryAt: item.retryAt,
                failures: item.failures,
                category: item.category,
                ...(item.performance ? { performance: { ...item.performance } } : {}),
            }));
        saving ??= Promise.resolve()
            .then(async () => {
                while (pendingSave) {
                    const entries = pendingSave;
                    pendingSave = undefined;
                    try {
                        await persistence.save(entries);
                    } catch {
                        // Do not block translation on persistence errors.
                    }
                }
            })
            .finally(() => {
                saving = undefined;
            });
    }

    function permitRelease(): () => void {
        return () => {
            const next = queue.shift();
            if (next) {
                next.wake();
            } else {
                active -= 1;
            }
        };
    }

    async function acquire(deadline: number, signal?: AbortSignal): Promise<() => void> {
        if (Date.now() >= deadline) {
            throw new AttemptTimeoutError();
        }
        if (signal?.aborted) {
            throw abortErrorFromSignal(signal);
        }
        if (active >= concurrency) {
            await new Promise<void>((resolve, reject) => {
                const cleanup = () => {
                    clearTimeout(timer);
                    signal?.removeEventListener('abort', onAbort);
                    const index = queue.findIndex(item => item.wake === onReady);
                    if (index >= 0) {
                        queue.splice(index, 1);
                    }
                };
                const onReady = () => {
                    cleanup();
                    resolve();
                };
                const onAbort = () => {
                    cleanup();
                    reject(abortErrorFromSignal(signal!));
                };
                const timer = setTimeout(() => {
                    cleanup();
                    reject(new AttemptTimeoutError());
                }, Math.max(1, deadline - Date.now()));
                signal?.addEventListener('abort', onAbort, { once: true });
                let low = 0;
                let high = queue.length;
                while (low < high) {
                    const middle = (low + high) >>> 1;
                    if (queue[middle]!.deadline <= deadline) {
                        low = middle + 1;
                    } else {
                        high = middle;
                    }
                }
                queue.splice(low, 0, { deadline, wake: onReady });
            });
        } else {
            active += 1;
        }
        return permitRelease();
    }

    function tryAcquireHedge(): (() => void) | undefined {
        if (active >= concurrency || queue.length > 0) {
            return undefined;
        }
        active += 1;
        return permitRelease();
    }

    async function waitForAvailability(durationMs: number, signal?: AbortSignal): Promise<void> {
        await new Promise<void>((resolve, reject) => {
            const cleanup = () => {
                clearTimeout(timer);
                availabilityWaiters.delete(wake);
                signal?.removeEventListener('abort', onAbort);
            };
            const wake = () => {
                cleanup();
                resolve();
            };
            const onAbort = () => {
                cleanup();
                reject(abortErrorFromSignal(signal!));
            };
            const timer = setTimeout(wake, Math.max(1, durationMs));
            availabilityWaiters.add(wake);
            signal?.addEventListener('abort', onAbort, { once: true });
        });
    }

    const execute = async (
        candidates: readonly FreeFallbackCandidate[],
        options: FreeFallbackOptions,
    ): Promise<string> => {
        if (options.signal?.aborted) {
            throw abortErrorFromSignal(options.signal);
        }
        if (!candidates.length) {
            throw new FreePoolExhaustedError('免费翻译服务均不可用：未选择可用的免密钥服务');
        }
        const deadline = Math.min(options.deadline ?? Infinity, Date.now() + FREE_TRANSLATION_TOTAL_TIMEOUT_MS);
        if (dependencies.persistence) {
            await boundedStorage(loadHealth(), Math.min(1000, Math.max(0, deadline - Date.now())), options.signal);
        }
        await Promise.resolve();
        let release: () => void = () => undefined;
        let ownsPermit = false;
        const attempted = new Set<string>();
        const failures: string[] = [];
        const failureCategories = new Map<string, FreeFailureCategory>();

        const withTemporaryRecoveryHint = (error: FreePoolExhaustedError | AttemptTimeoutError) => {
            const timestamp = Date.now();
            let recovery: { category: FreeFailureCategory; delayMs: number } | undefined;
            for (const candidate of candidates) {
                const state = getHealth(candidate.identity);
                const category = failureCategories.get(candidate.identity) ?? state.category;
                if (category !== 'rate-limit' && category !== 'unavailable') {
                    continue;
                }
                const delayMs = Math.max(
                    1,
                    state.retryAt > timestamp ? state.retryAt - timestamp : 1_000,
                    state.nextAttemptAt - timestamp,
                );
                if (!recovery || delayMs < recovery.delayMs) {
                    recovery = { category, delayMs };
                }
            }
            if (recovery) {
                Object.assign(error, {
                    code: 'FREE_TRANSLATION_TEMPORARILY_UNAVAILABLE',
                    retryAfterMs: recovery.delayMs,
                    ...(error instanceof FreePoolExhaustedError && recovery.category === 'rate-limit'
                        ? { kind: 'rate-limit' }
                        : {}),
                });
            }
            return error;
        };

        let hedged = false;
        const pendingCandidates = () => candidates.filter(item => !attempted.has(item.identity));
        const readyCandidates = () =>
            pendingCandidates().filter(candidate => {
                const state = getHealth(candidate.identity);
                return (
                    state.retryAt <= Date.now()
                    && !state.probing
                    && state.active < (candidate.maxConcurrency ?? Infinity)
                    && state.nextAttemptAt <= Date.now()
                );
            });

        const choose = (ready: readonly FreeFallbackCandidate[]) => {
            if (options.mode !== 'balanced') {
                return ready[0];
            }
            return selectWeightedFreeCandidate(
                ready.map(candidate => ({
                    ...candidate,
                    weight:
                        getDynamicFreeProviderWeight(
                            candidate.weight ?? 1,
                            getHealth(candidate.identity).performance,
                            Date.now(),
                        ) / (getHealth(candidate.identity).active + 1),
                })),
                random(),
            );
        };

        const observe = (attemptEntry: FreeFallbackAttempt) => {
            try {
                options.onAttempt?.(attemptEntry);
            } catch {
                // Observer errors never affect translation flow.
            }
        };

        type Outcome = { value: string } | { error: unknown };
        const attempt = (
            candidate: FreeFallbackCandidate,
            signal: AbortSignal,
            releasePermit: () => void,
        ): {
            result: Promise<Outcome>;
            settlement: Promise<void>;
        } => {
            attempted.add(candidate.identity);
            const state = getHealth(candidate.identity);
            const generation = state.generation;
            const probing = state.failures > 0;
            if (probing) {
                state.probing = true;
            }
            state.active += 1;
            state.nextAttemptAt = Date.now() + Math.max(0, candidate.minIntervalMs ?? 0);
            const startedAt = Date.now();
            const remaining = deadline - startedAt;
            const work = runAttempt(candidate, Math.min(options.timeoutMs, remaining), signal);
            const settlement = work.settlement.then(() => {
                state.active -= 1;
                if (probing) {
                    state.probing = false;
                }
                releasePermit();
                [...availabilityWaiters].forEach(wake => wake());
            });
            try {
                options.lease?.holdUntil(settlement);
            } catch (error) {
                void work.result.catch(() => undefined);
                throw error;
            }
            const result = (async (): Promise<Outcome> => {
                let outcome: Outcome;
                try {
                    const value = await work.result;
                    if (signal.aborted) {
                        throw abortErrorFromSignal(signal);
                    }
                    observe({
                        identity: candidate.identity,
                        outcome: 'success',
                        durationMs: Date.now() - startedAt,
                    });
                    if (state.generation === generation) {
                        state.generation += 1;
                        state.retryAt = 0;
                        state.failures = 0;
                    }
                    state.performance = observeFreeProviderPerformance(
                        state.performance,
                        true,
                        Date.now() - startedAt,
                        Date.now(),
                    );
                    persistHealth();
                    outcome = { value };
                } catch (error) {
                    const errText = safeFailure(error);
                    observe({
                        identity: candidate.identity,
                        outcome: attemptOutcome(error, signal),
                        durationMs: Date.now() - startedAt,
                        error: errText,
                    });
                    if (signal.aborted) {
                        return { error: abortErrorFromSignal(signal) };
                    }
                    if (error instanceof Error && error.name === 'AbortError') {
                        return { error };
                    }
                    failureCategories.set(candidate.identity, classifyFreeFailure(error));
                    if (error instanceof AttemptTimeoutError && remaining < options.timeoutMs && Date.now() >= deadline) {
                        return { error };
                    }
                    const cooldown = getFreeFailureCooldown(error, state.failures + 1, options.cooldownMs, random());
                    if (state.generation === generation && cooldown.durationMs > 0) {
                        state.performance = observeFreeProviderPerformance(
                            state.performance,
                            false,
                            Date.now() - startedAt,
                            Date.now(),
                        );
                        state.generation += 1;
                        state.retryAt = Date.now() + cooldown.durationMs;
                        state.failures = Math.min(100, state.failures + 1);
                        state.category = cooldown.category;
                        persistHealth();
                    }
                    failures.push(`${candidate.label}: ${errText}`);
                    outcome = { error };
                }
                return outcome;
            })();
            return { result, settlement };
        };

        try {
            while (pendingCandidates().length) {
                if (options.signal?.aborted) {
                    throw abortErrorFromSignal(options.signal);
                }
                const remaining = deadline - Date.now();
                if (remaining <= 0) {
                    throw withTemporaryRecoveryHint(new AttemptTimeoutError());
                }
                const ready = readyCandidates();
                if (!ready.length) {
                    const waiting = pendingCandidates().filter(item => getHealth(item.identity).retryAt <= Date.now());
                    if (!waiting.length) {
                        break;
                    }
                    const nextInterval = Math.min(
                        ...waiting.map(item => {
                            const time = getHealth(item.identity).nextAttemptAt - Date.now();
                            return time > 0 ? time : remaining;
                        }),
                    );
                    release();
                    release = () => undefined;
                    ownsPermit = false;
                    await waitForAvailability(Math.min(remaining, nextInterval), options.signal);
                    continue;
                }
                if (!ownsPermit) {
                    try {
                        release = await acquire(deadline, options.signal);
                    } catch (error) {
                        throw error instanceof AttemptTimeoutError ? withTemporaryRecoveryHint(error) : error;
                    }
                    ownsPermit = true;
                    continue;
                }
                const candidate = choose(ready)!;
                const controller = new AbortController();
                const onAbort = () => controller.abort(options.signal?.reason);
                options.signal?.addEventListener('abort', onAbort, { once: true });
                let timer: ReturnType<typeof setTimeout> | undefined;
                let ownsHedge = false;
                let primary: ReturnType<typeof attempt>;
                const primaryPermit = release;
                release = () => undefined;
                ownsPermit = false;
                try {
                    primary = attempt(candidate, controller.signal, primaryPermit);
                } catch (error) {
                    controller.abort(error);
                    options.signal?.removeEventListener('abort', onAbort);
                    throw error;
                }
                let backup: ReturnType<typeof attempt> | undefined;
                try {
                    const delay = getFreeHedgeDelayMs(getHealth(candidate.identity).performance);
                    const canHedge =
                        options.mode === 'balanced'
                        && !hedged
                        && !hedgeActive
                        && hedgeCredit >= 1
                        && pendingCandidates().length > 0
                        && delay < Math.min(options.timeoutMs, remaining);
                    let outcome = canHedge
                        ? await Promise.race([
                            primary.result,
                            new Promise<undefined>(resolve => {
                                timer = setTimeout(() => resolve(undefined), delay);
                            }),
                        ])
                        : await primary.result;
                    if (!outcome) {
                        const alternative =
                            !controller.signal.aborted && !hedgeActive && hedgeCredit >= 1
                                ? choose(readyCandidates())
                                : undefined;
                        const hedgePermit = alternative ? tryAcquireHedge() : undefined;
                        if (alternative && hedgePermit) {
                            hedged = true;
                            hedgeCredit -= 1;
                            backup = attempt(alternative, controller.signal, hedgePermit);
                            ownsHedge = hedgeActive = true;
                            const first = await Promise.race([
                                primary.result.then(res => ({ result: res, other: backup!.result })),
                                backup.result.then(res => ({ result: res, other: primary.result })),
                            ]);
                            outcome = 'value' in first.result ? first.result : await first.other;
                        } else {
                            outcome = await primary.result;
                        }
                    }
                    if (options.signal?.aborted) {
                        throw abortErrorFromSignal(options.signal);
                    }
                    if ('value' in outcome) {
                        hedgeCredit = Math.min(1, hedgeCredit + 0.2);
                        return outcome.value;
                    }
                    if (outcome.error instanceof Error && outcome.error.name === 'AbortError') {
                        throw outcome.error;
                    }
                    if (Date.now() >= deadline) {
                        throw withTemporaryRecoveryHint(new AttemptTimeoutError());
                    }
                } finally {
                    clearTimeout(timer);
                    controller.abort();
                    options.signal?.removeEventListener('abort', onAbort);
                    await Promise.all([primary.result, backup?.result]);
                    if (ownsHedge) {
                        void Promise.all([primary.settlement, backup?.settlement]).then(() => {
                            hedgeActive = false;
                        });
                    }
                    if (options.signal?.aborted) {
                        throw abortErrorFromSignal(options.signal);
                    }
                }
            }
            const reason = failures.length ? failures.join('；') : '所选服务正在冷却，请稍后重试';
            throw withTemporaryRecoveryHint(new FreePoolExhaustedError(`免费翻译服务均不可用：${reason}`));
        } finally {
            release();
        }
    };

    const getHealthSnapshot = async (): Promise<readonly PersistedFreeHealth[]> => {
        if (dependencies.persistence) {
            await boundedStorage(loadHealth(), 1_000);
        }
        return [...health]
            .filter(([, item]) => item.failures > 0 || item.performance)
            .map(([identity, item]) => ({
                identity,
                retryAt: item.retryAt,
                failures: item.failures,
                category: item.category,
                ...(item.performance ? { performance: { ...item.performance } } : {}),
            }));
    };

    const resetHealth = async (): Promise<void> => {
        if (dependencies.persistence) {
            await boundedStorage(loadHealth(), 1_000);
        }
        for (const state of health.values()) {
            state.generation += 1;
            state.retryAt = 0;
            state.failures = 0;
            state.probing = false;
            state.nextAttemptAt = 0;
            state.performance = undefined;
        }
        health.clear();
        loaded = Promise.resolve();
        pendingSave = [];
        if (dependencies.persistence) {
            saving ??= Promise.resolve()
                .then(async () => {
                    while (pendingSave) {
                        const entries = pendingSave;
                        pendingSave = undefined;
                        try {
                            await dependencies.persistence!.save(entries);
                        } catch {
                            // Ignore persistence error on reset.
                        }
                    }
                })
                .finally(() => {
                    saving = undefined;
                });
            await saving;
        }
    };

    return Object.assign(execute, { getHealthSnapshot, resetHealth });
}

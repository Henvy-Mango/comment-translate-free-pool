export type FreeFailureCategory = 'rate-limit' | 'quota' | 'blocked' | 'unavailable' | 'request';

export const MAX_FREE_COOLDOWN_MS = 7 * 86_400_000;

export interface FreeProviderPerformance {
    reliability: number;
    latencyMs: number;
    observedAt: number;
}

export function observeFreeProviderPerformance(
    previous: FreeProviderPerformance | undefined,
    success: boolean,
    latencyMs: number,
    now: number,
): FreeProviderPerformance {
    const observedLatency = Math.min(60_000, Math.max(1, latencyMs));
    return {
        reliability: (previous?.reliability ?? 1) * 0.75 + (success ? 0.25 : 0),
        latencyMs: success
            ? Math.max(observedLatency, (previous?.latencyMs ?? observedLatency) * 0.75 + observedLatency * 0.25)
            : previous?.latencyMs ?? 1000,
        observedAt: now,
    };
}

export function getDynamicFreeProviderWeight(
    baseWeight: number,
    performance: FreeProviderPerformance | undefined,
    now: number,
): number {
    if (!performance) {
        return baseWeight;
    }
    const age = Math.min(1, Math.max(0, now - performance.observedAt) / 86_400_000);
    const reliability = performance.reliability + (1 - performance.reliability) * age;
    const latency = performance.latencyMs + (1000 - performance.latencyMs) * age;
    return Math.max(0.05, baseWeight * reliability ** 2 * Math.min(4, 1000 / Math.max(1, latency)));
}

export function getFreeHedgeDelayMs(performance?: FreeProviderPerformance): number {
    return Math.min(2000, Math.max(800, (performance?.latencyMs ?? 1000) * 1.5));
}

export function getFreeFailureStatus(error: unknown): number | undefined {
    if (!error || typeof error !== 'object') {
        return undefined;
    }
    const record = error as { statusCode?: unknown; status?: unknown };
    const value = record.statusCode ?? record.status;
    return typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599
        ? value
        : undefined;
}

export function classifyFreeFailure(error: unknown): FreeFailureCategory {
    const explicit = error && typeof error === 'object'
        ? (error as { freeFailure?: unknown }).freeFailure
        : undefined;
    if (
        explicit === 'request'
        || explicit === 'rate-limit'
        || explicit === 'quota'
        || explicit === 'blocked'
        || explicit === 'unavailable'
    ) {
        return explicit;
    }
    const status = getFreeFailureStatus(error);
    if (status === 402 || status === 456) {
        return 'quota';
    }
    if (status === 401 || status === 403) {
        return 'blocked';
    }
    if (status === 429) {
        return 'rate-limit';
    }
    if (status === 404 || status === 410) {
        return 'blocked';
    }
    if (status !== undefined && status >= 400 && status < 500 && status !== 408) {
        return 'request';
    }
    return 'unavailable';
}

export function getFreeFailureCooldown(
    error: unknown,
    consecutiveFailures: number,
    transientBaseMs: number,
    random: number,
): { category: FreeFailureCategory; durationMs: number } {
    const category = classifyFreeFailure(error);
    if (category === 'request') {
        return { category, durationMs: 0 };
    }
    const retryAfter = error && typeof error === 'object'
        ? (error as { retryAfterMs?: unknown }).retryAfterMs
        : undefined;
    if (typeof retryAfter === 'number' && Number.isFinite(retryAfter) && retryAfter > 0) {
        return { category, durationMs: Math.min(MAX_FREE_COOLDOWN_MS, Math.max(1000, retryAfter)) };
    }
    const exponent = Math.min(8, Math.max(0, consecutiveFailures - 1));
    const base = category === 'quota'
        ? 86_400_000
        : category === 'blocked'
            ? 6 * 3_600_000
            : category === 'rate-limit'
                ? 5 * 60_000
                : Math.max(1000, transientBaseMs);
    const maximum = category === 'quota'
        ? 86_400_000
        : category === 'blocked'
            ? 86_400_000
            : category === 'rate-limit'
                ? 6 * 3_600_000
                : 30 * 60_000;
    const jitter = 1 + (Number.isFinite(random) ? Math.min(1, Math.max(0, random)) : 0) * 0.2;
    return {
        category,
        durationMs: Math.min(MAX_FREE_COOLDOWN_MS, Math.round(Math.min(maximum, base * 2 ** exponent) * jitter)),
    };
}

export function selectWeightedFreeCandidate<T extends { identity: string; weight?: number }>(
    candidates: readonly T[],
    random: number,
): T | undefined {
    const pool = candidates;
    if (!pool.length) {
        return undefined;
    }
    const weights = pool.map(candidate =>
        typeof candidate.weight === 'number' && Number.isFinite(candidate.weight)
            ? Math.min(100, Math.max(0.05, candidate.weight))
            : 1,
    );
    let position = (Number.isFinite(random) ? Math.min(1 - Number.EPSILON, Math.max(0, random)) : 0)
        * weights.reduce((sum, weight) => sum + weight, 0);
    let selected = pool[pool.length - 1];
    for (let index = 0; index < pool.length; index += 1) {
        position -= weights[index]!;
        if (position < 0) {
            selected = pool[index];
            break;
        }
    }
    return selected;
}

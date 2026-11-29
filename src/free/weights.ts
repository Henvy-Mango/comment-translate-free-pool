import { FREE_TRANSLATION_PROVIDERS, type FreeTranslationProviderId } from './config';
import {
    getDynamicFreeProviderWeight,
    type FreeFailureCategory,
    type FreeProviderPerformance,
} from './routingPolicy';

export type FreeTranslationWeightStatus = 'disabled' | 'ready' | 'cooling' | 'recovering';

export interface FreeTranslationProviderHealth {
    providerId: FreeTranslationProviderId | string;
    retryAt: number;
    failures: number;
    category: FreeFailureCategory;
    performance?: FreeProviderPerformance;
}

export interface FreeTranslationWeightEntry {
    providerId: FreeTranslationProviderId;
    weight: number;
    status: FreeTranslationWeightStatus;
    retryAt?: number;
    failures: number;
    category?: FreeFailureCategory;
    latencyMs?: number;
    reliability?: number;
}

export interface FreeTranslationWeightSnapshot {
    total: number;
    observedAt: number;
    entries: readonly FreeTranslationWeightEntry[];
}

function clampFailureCount(value: number): number {
    return Number.isInteger(value) && value > 0 ? Math.min(100, value) : 0;
}

function rawWeight(
    baseWeight: number,
    health: FreeTranslationProviderHealth | undefined,
    now: number,
): number {
    if (health && health.retryAt > now) {
        return 0;
    }
    if (health && health.failures > 0 && !health.performance) {
        return baseWeight * Math.max(0.1, 0.5 ** Math.min(4, clampFailureCount(health.failures)));
    }
    return getDynamicFreeProviderWeight(baseWeight, health?.performance, now);
}

function statusOf(
    enabled: boolean,
    health: FreeTranslationProviderHealth | undefined,
    now: number,
): FreeTranslationWeightStatus {
    if (!enabled) {
        return 'disabled';
    }
    if (health && health.retryAt > now) {
        return 'cooling';
    }
    if (health && (health.failures > 0 || (health.performance && health.performance.reliability < 0.999))) {
        return 'recovering';
    }
    return 'ready';
}

function roundedPercentages(values: readonly number[]): number[] {
    const total = values.reduce((sum, value) => sum + value, 0);
    if (!(total > 0)) {
        return values.map(() => 0);
    }
    const exact = values.map(value => (value / total) * 1000);
    const rounded = exact.map(value => Math.floor(value));
    let remaining = 1000 - rounded.reduce((sum, value) => sum + value, 0);
    const order = exact
        .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
        .sort((left, right) => right.fraction - left.fraction || left.index - right.index);
    for (let index = 0; index < order.length && remaining > 0; index += 1, remaining -= 1) {
        rounded[order[index]!.index] += 1;
    }
    return rounded.map(value => value / 10);
}

export function calculateFreeTranslationWeightSnapshot(
    enabledProviderIds: readonly string[],
    health: readonly FreeTranslationProviderHealth[] = [],
    now = Date.now(),
): FreeTranslationWeightSnapshot {
    const enabled = new Set(enabledProviderIds);
    const healthByProvider = new Map(health.map(item => [item.providerId, item]));
    const rawValues = FREE_TRANSLATION_PROVIDERS.map(provider =>
        enabled.has(provider.id) ? rawWeight(provider.defaultWeight, healthByProvider.get(provider.id), now) : 0,
    );
    const totalRaw = rawValues.reduce((sum, value) => sum + value, 0);
    const percentages = roundedPercentages(rawValues);
    return {
        total: totalRaw > 0 ? 100 : 0,
        observedAt: now,
        entries: FREE_TRANSLATION_PROVIDERS.map((provider, index) => {
            const providerHealth = healthByProvider.get(provider.id);
            const cooling = Boolean(providerHealth && providerHealth.retryAt > now);
            return {
                providerId: provider.id,
                weight: percentages[index]!,
                status: statusOf(enabled.has(provider.id), providerHealth, now),
                failures: providerHealth?.failures ?? 0,
                ...(cooling ? { retryAt: providerHealth!.retryAt } : {}),
                ...(providerHealth && providerHealth.failures > 0 ? { category: providerHealth.category } : {}),
                ...(providerHealth?.performance ? {
                    latencyMs: Math.round(providerHealth.performance.latencyMs),
                    reliability: providerHealth.performance.reliability,
                } : {}),
            };
        }),
    };
}

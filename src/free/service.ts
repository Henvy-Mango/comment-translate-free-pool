import {
    FREE_TRANSLATION_BATCH_CONCURRENCY,
    FREE_TRANSLATION_PROVIDERS,
    FREE_TRANSLATION_TOTAL_TIMEOUT_MS,
    getFreeProviderMeta,
    normalizeFreeTranslationCooldownMs,
    normalizeFreeTranslationMode,
    normalizeFreeTranslationOrder,
    normalizeFreeTranslationTimeoutMs,
    normalizeMyMemoryEmail,
    type FreeTranslationMode,
    type FreeTranslationProviderId,
} from './config';
import { sha256Hex } from './crypto';
import {
    createFreeFallbackRunner,
    UntranslatedFreeResultError,
    WrongLanguageFreeResultError,
    type FreeFallbackCandidate,
    type FreeFallbackRunner,
    type FreeHealthPersistence,
} from './fallbackRunner';
import { createRuntimeAbortContext } from './http';
import { getChineseScript } from './languages';
import { FREE_PROVIDER_TRANSLATORS, isKnownUnsupportedApertiumDirection } from './providers';
import {
    hasTranslationContent,
    isClearlyWrongLanguageResponse,
    isLikelyUntranslatedResponse,
} from './resultValidation';
import {
    calculateFreeTranslationWeightSnapshot,
    type FreeTranslationProviderHealth,
    type FreeTranslationWeightSnapshot,
} from './weights';

export interface FreeTranslationConfig {
    mode: FreeTranslationMode;
    enabledProviders: FreeTranslationProviderId[];
    timeoutMs: number;
    cooldownMs: number;
    myMemoryEmail: string;
}

export interface FreeRouteSummary {
    providerId: FreeTranslationProviderId;
    label: string;
    homepage: string;
    durationMs: number;
    observedAt: number;
}

export interface FreeProviderTestResult {
    providerId: FreeTranslationProviderId;
    ok: boolean;
    durationMs: number;
    sample?: string;
    error?: string;
}

export class FreeTranslationService {
    private readonly runner: FreeFallbackRunner;
    private readonly healthListeners = new Set<() => void>();
    private lastRoute: FreeRouteSummary | undefined;

    constructor(
        persistence: FreeHealthPersistence,
        private readonly getConfig: () => FreeTranslationConfig,
        private readonly logger?: (line: string) => void,
    ) {
        this.runner = createFreeFallbackRunner(FREE_TRANSLATION_BATCH_CONCURRENCY, { persistence });
    }

    public onDidChangeHealth(listener: () => void): () => void {
        this.healthListeners.add(listener);
        return () => {
            this.healthListeners.delete(listener);
        };
    }

    public getLastRoute(): FreeRouteSummary | undefined {
        return this.lastRoute;
    }

    public normalizeConfig(raw?: Partial<FreeTranslationConfig>): FreeTranslationConfig {
        const current = raw ?? this.getConfig();
        return {
            mode: normalizeFreeTranslationMode(current.mode),
            enabledProviders: normalizeFreeTranslationOrder(current.enabledProviders),
            timeoutMs: normalizeFreeTranslationTimeoutMs(current.timeoutMs),
            cooldownMs: normalizeFreeTranslationCooldownMs(current.cooldownMs),
            myMemoryEmail: normalizeMyMemoryEmail(current.myMemoryEmail),
        };
    }

    private providerIdentity(id: FreeTranslationProviderId, myMemoryEmail: string): string {
        const connection = id === 'myMemory'
            ? ['https://api.mymemory.translated.net/get', myMemoryEmail]
            : [id];
        return `${id}:${sha256Hex(JSON.stringify(connection))}`;
    }

    private emitHealthChanged(): void {
        for (const listener of [...this.healthListeners]) {
            try {
                listener();
            } catch {
                // Ignore listener failures.
            }
        }
    }

    public async translate(
        text: string,
        from = 'auto',
        to = 'zh-CN',
        signal?: AbortSignal,
    ): Promise<string> {
        if (!text.trim()) {
            return text;
        }
        const config = this.normalizeConfig();
        const enabled = config.enabledProviders;
        const skipApertiumForChinese = Boolean(getChineseScript(from) || getChineseScript(to));
        const filtered = enabled.filter(id => {
            if (enabled.length <= 1 || id !== 'apertiumFree') {
                return true;
            }
            if (skipApertiumForChinese) {
                return false;
            }
            return !isKnownUnsupportedApertiumDirection(from, to);
        });

        const routeByIdentity = new Map<string, FreeTranslationProviderId>();
        const candidates: FreeFallbackCandidate[] = filtered.map(id => {
            const meta = getFreeProviderMeta(id);
            const identity = this.providerIdentity(id, config.myMemoryEmail);
            routeByIdentity.set(identity, id);
            return {
                identity,
                label: meta.label,
                weight: meta.defaultWeight,
                maxConcurrency: meta.maxConcurrency,
                minIntervalMs: meta.minIntervalMs,
                translate: async (attemptSignal, lease) => {
                    const translated = await FREE_PROVIDER_TRANSLATORS[id]({
                        text,
                        from,
                        to,
                        signal: attemptSignal,
                        myMemoryEmail: config.myMemoryEmail,
                        lease,
                        timeoutMs: config.timeoutMs,
                    });
                    if (
                        typeof translated === 'string'
                        && hasTranslationContent(translated)
                        && isLikelyUntranslatedResponse(text, translated, to)
                    ) {
                        throw new UntranslatedFreeResultError();
                    }
                    if (typeof translated === 'string' && isClearlyWrongLanguageResponse(text, translated, to)) {
                        throw new WrongLanguageFreeResultError();
                    }
                    return translated;
                },
            };
        });

        const deadline = Date.now() + FREE_TRANSLATION_TOTAL_TIMEOUT_MS;
        return this.runner(candidates, {
            signal,
            timeoutMs: config.timeoutMs,
            cooldownMs: config.cooldownMs,
            mode: config.mode,
            deadline,
            onAttempt: attempt => {
                const providerId = routeByIdentity.get(attempt.identity);
                if (!providerId) {
                    return;
                }
                const meta = getFreeProviderMeta(providerId);
                if (attempt.outcome === 'success') {
                    this.lastRoute = {
                        providerId,
                        label: meta.label,
                        homepage: meta.homepage,
                        durationMs: attempt.durationMs,
                        observedAt: Date.now(),
                    };
                }
                const errDetail = attempt.error ? ` (${attempt.error})` : '';
                this.logger?.(
                    `[${config.mode}] ${meta.label} (${providerId}) -> ${attempt.outcome} in ${attempt.durationMs}ms (chars=${text.length})${errDetail}`,
                );
                this.emitHealthChanged();
            },
        });
    }

    public async testProvider(
        providerId: FreeTranslationProviderId,
        signal?: AbortSignal,
    ): Promise<FreeProviderTestResult> {
        const config = this.normalizeConfig();
        const meta = getFreeProviderMeta(providerId);
        const testText = 'Hello, world!';
        const from = 'en';
        const to = meta.supportsChinese === false ? 'es' : 'zh-Hans';
        const timeoutMs = Math.max(config.timeoutMs, 8_000);
        const abortContext = createRuntimeAbortContext(timeoutMs, signal);
        const startedAt = Date.now();
        try {
            const translated = await FREE_PROVIDER_TRANSLATORS[providerId]({
                text: testText,
                from,
                to,
                signal: abortContext.signal,
                myMemoryEmail: config.myMemoryEmail,
                timeoutMs,
            });
            const durationMs = Date.now() - startedAt;
            if (!translated.trim()) {
                throw new Error('未返回有效译文');
            }
            if (isLikelyUntranslatedResponse(testText, translated, to)) {
                throw new UntranslatedFreeResultError();
            }
            if (isClearlyWrongLanguageResponse(testText, translated, to)) {
                throw new WrongLanguageFreeResultError();
            }
            this.logger?.(`[test] ${meta.label} (${providerId}) -> success in ${durationMs}ms`);
            return {
                providerId,
                ok: true,
                durationMs,
                sample: translated.trim(),
            };
        } catch (error) {
            const durationMs = Date.now() - startedAt;
            const message = abortContext.didTimeout()
                ? `请求超时 (${timeoutMs}ms)`
                : error instanceof Error
                    ? error.message
                    : String(error);
            this.logger?.(`[test] ${meta.label} (${providerId}) -> error in ${durationMs}ms (${message})`);
            return {
                providerId,
                ok: false,
                durationMs,
                error: message,
            };
        } finally {
            abortContext.cleanup();
        }
    }

    public async getWeightSnapshot(now = Date.now()): Promise<FreeTranslationWeightSnapshot> {
        const config = this.normalizeConfig();
        const enabled = config.enabledProviders;
        const snapshotEntries = await this.runner.getHealthSnapshot();
        const healthByIdentity = new Map(snapshotEntries.map(entry => [entry.identity, entry]));
        const health: FreeTranslationProviderHealth[] = FREE_TRANSLATION_PROVIDERS.flatMap(provider => {
            const entry = healthByIdentity.get(this.providerIdentity(provider.id, config.myMemoryEmail));
            if (!entry) {
                return [];
            }
            return [{
                providerId: provider.id,
                retryAt: entry.retryAt,
                failures: entry.failures,
                category: entry.category,
                ...(entry.performance ? { performance: { ...entry.performance } } : {}),
            }];
        });
        return calculateFreeTranslationWeightSnapshot(enabled, health, now);
    }

    public async resetHealth(): Promise<void> {
        await this.runner.resetHealth();
        this.lastRoute = undefined;
        this.logger?.('[health] Reset all free translation provider health and cooldown records.');
        this.emitHealthChanged();
    }
}

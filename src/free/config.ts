export const BILIBILI_FREE_TRANSLATION_DOMAIN = 'index-translate.bilibili.com';
export const BILIBILI_FREE_TRANSLATION_MODEL = 'Index-Translate-35B-A3B';

export interface FreeProviderMeta {
    readonly id: FreeTranslationProviderId;
    readonly label: string;
    readonly description: string;
    readonly defaultWeight: number;
    readonly maxConcurrency: number;
    readonly minIntervalMs: number;
    readonly homepage: string;
    readonly badge?: string;
    readonly supportsChinese?: boolean;
}

export const FREE_TRANSLATION_PROVIDERS = [
    {
        id: 'microsoft',
        label: '微软翻译',
        description: 'Edge 网页接口，非官方公开 API',
        defaultWeight: 5,
        maxConcurrency: 2,
        minIntervalMs: 100,
        homepage: 'https://www.bing.com/translator',
    },
    {
        id: 'bilibiliFree',
        label: 'B站翻译',
        description: '官方免费文本 API，Index-Translate-35B-A3B，无需密钥',
        defaultWeight: 2,
        maxConcurrency: 1,
        minIntervalMs: 300,
        homepage: 'https://index-translate.bilibili.com',
        badge: '免费 · 推荐',
    },
    {
        id: 'transmart',
        label: '腾讯交互翻译',
        description: '免密钥网页接口，与腾讯云翻译不同',
        defaultWeight: 3,
        maxConcurrency: 1,
        minIntervalMs: 300,
        homepage: 'https://transmart.qq.com',
    },
    {
        id: 'volcengineFree',
        label: '火山翻译',
        description: '免密钥网页接口，无需配置火山云账号',
        defaultWeight: 3,
        maxConcurrency: 1,
        minIntervalMs: 300,
        homepage: 'https://translate.volcengine.com',
    },
    {
        id: 'doubaoWeb',
        label: '豆包网页翻译',
        description: '实验性免密钥网页接口，默认开启；匿名访问失败会换线',
        defaultWeight: 1,
        maxConcurrency: 1,
        minIntervalMs: 1000,
        homepage: 'https://www.doubao.com',
        badge: '实验',
    },
    {
        id: 'google',
        label: '谷歌翻译',
        description: '网页接口，非官方公开 API',
        defaultWeight: 3,
        maxConcurrency: 1,
        minIntervalMs: 300,
        homepage: 'https://translate.google.com',
    },
    {
        id: 'youdaoFree',
        label: '有道网页翻译',
        description: '免密钥普通文本翻译，与有道智云不同',
        defaultWeight: 3,
        maxConcurrency: 1,
        minIntervalMs: 300,
        homepage: 'https://fanyi.youdao.com',
    },
    {
        id: 'icibaFree',
        label: '金山词霸',
        description: '免密钥网页翻译，自动处理网页签名',
        defaultWeight: 3,
        maxConcurrency: 1,
        minIntervalMs: 300,
        homepage: 'https://www.iciba.com/fy',
    },
    {
        id: 'yandexFree',
        label: 'Yandex',
        description: '免密钥网页接口，暂不支持繁体目标语言',
        defaultWeight: 2,
        maxConcurrency: 1,
        minIntervalMs: 300,
        homepage: 'https://translate.yandex.com',
    },
    {
        id: 'myMemory',
        label: 'MyMemory',
        description: '官方 API，匿名每天 5,000 字符',
        defaultWeight: 1,
        maxConcurrency: 1,
        minIntervalMs: 1000,
        homepage: 'https://mymemory.translated.net',
    },
    {
        id: 'reversoFree',
        label: 'Reverso',
        description: '实验性网页接口，可能触发访问验证',
        defaultWeight: 1,
        maxConcurrency: 1,
        minIntervalMs: 300,
        homepage: 'https://www.reverso.net/text-translation',
        badge: '实验',
    },
    {
        id: 'apertiumFree',
        label: 'Apertium',
        description: '开放翻译服务，仅支持已提供的语言对，暂无中译',
        defaultWeight: 1,
        maxConcurrency: 1,
        minIntervalMs: 300,
        homepage: 'https://www.apertium.org',
        badge: '不支持中文',
        supportsChinese: false,
    },
    {
        id: 'alibabaFree',
        label: '阿里翻译',
        description: '官方网页接口，无需密钥',
        defaultWeight: 3,
        maxConcurrency: 1,
        minIntervalMs: 300,
        homepage: 'https://translate.alibaba.com',
    },
    {
        id: 'modernMtFree',
        label: 'ModernMT',
        description: '官方网页接口，无需密钥',
        defaultWeight: 2,
        maxConcurrency: 1,
        minIntervalMs: 300,
        homepage: 'https://www.modernmt.com/translate',
    },
    {
        id: 'laraFree',
        label: 'Lara',
        description: '官方网页接口，无需密钥',
        defaultWeight: 2,
        maxConcurrency: 1,
        minIntervalMs: 1000,
        homepage: 'https://laratranslate.com/translate',
    },
    {
        id: 'lingvanexFree',
        label: 'Lingvanex',
        description: '官方网页接口，无需密钥',
        defaultWeight: 2,
        maxConcurrency: 1,
        minIntervalMs: 1000,
        homepage: 'https://lingvanex.com/en/translate/',
    },
] as const;

export type FreeTranslationProviderId = typeof FREE_TRANSLATION_PROVIDERS[number]['id'];

export function isFreeTranslationProviderId(value: unknown): value is FreeTranslationProviderId {
    return typeof value === 'string' && FREE_TRANSLATION_PROVIDERS.some(provider => provider.id === value);
}

export function getFreeProviderMeta(id: FreeTranslationProviderId): FreeProviderMeta {
    const found = FREE_TRANSLATION_PROVIDERS.find(provider => provider.id === id);
    if (!found) {
        throw new Error(`Unknown free translation provider: ${String(id)}`);
    }
    return found;
}

export type FreeTranslationMode = 'balanced' | 'sequential';

export const DEFAULT_FREE_TRANSLATION_MODE: FreeTranslationMode = 'balanced';
export const DEFAULT_FREE_TRANSLATION_ORDER: readonly FreeTranslationProviderId[] = FREE_TRANSLATION_PROVIDERS.map(
    provider => provider.id,
);
export const DEFAULT_FREE_TRANSLATION_TIMEOUT_MS = 5_000;
export const DEFAULT_FREE_TRANSLATION_COOLDOWN_MS = 60_000;
export const FREE_TRANSLATION_TOTAL_TIMEOUT_MS = 20_000;
export const FREE_TRANSLATION_BATCH_CONCURRENCY = 6;

export function normalizeFreeTranslationMode(value: unknown): FreeTranslationMode {
    return value === 'sequential' ? 'sequential' : DEFAULT_FREE_TRANSLATION_MODE;
}

export function normalizeFreeTranslationOrder(value: unknown): FreeTranslationProviderId[] {
    if (!Array.isArray(value)) {
        return [...DEFAULT_FREE_TRANSLATION_ORDER];
    }
    const known = new Set<string>(FREE_TRANSLATION_PROVIDERS.map(item => item.id));
    const order = [...new Set(
        value.filter((id): id is FreeTranslationProviderId => typeof id === 'string' && known.has(id)),
    )];
    return order.length > 0 ? order : [...DEFAULT_FREE_TRANSLATION_ORDER];
}

function normalizeDuration(value: unknown, fallback: number, maximum: number): number {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return Math.min(maximum, Math.max(1_000, Math.floor(value)));
    }
    return fallback;
}

export function normalizeFreeTranslationTimeoutMs(value: unknown): number {
    return normalizeDuration(value, DEFAULT_FREE_TRANSLATION_TIMEOUT_MS, 15_000);
}

export function normalizeFreeTranslationCooldownMs(value: unknown): number {
    return normalizeDuration(value, DEFAULT_FREE_TRANSLATION_COOLDOWN_MS, 300_000);
}

export function normalizeMyMemoryEmail(value: unknown): string {
    if (typeof value !== 'string') {
        return '';
    }
    const email = value.trim();
    return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email) ? email : '';
}

import * as crypto from 'crypto';
import {
    abortErrorFromSignal,
    cancelUnreadResponseBody,
    createHttpStatusError,
    readJsonResponse,
    runtimeFetch,
} from '../http';
import { normalizeChineseLanguageCode } from '../languages';
import { translateFreeTextChunks } from '../textChunks';
import type { FreeProviderRequest } from './types';

export type FreeWebProvider = 'transmart' | 'yandexFree' | 'volcengineFree';

const endpoints: Record<FreeWebProvider, string> = {
    transmart: 'https://transmart.qq.com/api/imt',
    yandexFree: 'https://translate.yandex.net/api/v1/tr.json/translate',
    volcengineFree: 'https://translate.volcengine.com/crx/translate/v1/',
};

const MAX_CHUNK_CODEPOINTS = 1000;

export function freeWebFailure(message = '免费网页翻译接口请求失败', statusCode = 502): Error {
    const freeFailure = statusCode === 400 ? 'request' : statusCode === 403 ? 'blocked' : 'unavailable';
    return Object.assign(new Error(message), { statusCode, freeFailure });
}

function language(provider: FreeWebProvider, value: string, target: boolean): string {
    const code = normalizeChineseLanguageCode(value);
    if (target && code === 'auto') {
        throw freeWebFailure('免费网页翻译不接受自动目标语言', 400);
    }
    if (code === 'zh-Hans') {
        return 'zh';
    }
    if (code === 'zh-Hant') {
        if (!target) {
            return 'zh';
        }
        if (provider === 'yandexFree') {
            throw freeWebFailure('Yandex 暂不支持繁体目标语言', 400);
        }
        return provider === 'transmart' ? 'zh-tw' : 'zh-Hant';
    }
    return code;
}

function translationArray(value: unknown): string {
    if (!Array.isArray(value) || !value.length || value.some(item => typeof item !== 'string' || !item.trim())) {
        throw freeWebFailure();
    }
    return value.join('');
}

type WebResponse = {
    header?: { ret_code?: unknown };
    auto_translation?: unknown;
    code?: unknown;
    text?: unknown;
    base_resp?: { status_code?: unknown };
    translation?: unknown;
};

async function translateChunk(
    provider: FreeWebProvider,
    text: string,
    from: string,
    to: string,
    signal?: AbortSignal,
): Promise<string> {
    const init: RequestInit = {
        method: 'POST',
        credentials: 'omit',
        signal,
        headers: { 'Content-Type': 'application/json' },
    };
    let url = endpoints[provider];
    if (provider === 'transmart') {
        init.body = JSON.stringify({
            header: {
                fn: 'auto_translation',
                client_key: `browser-chrome-110.0.0-Mac OS-${crypto.randomUUID()}-${Date.now()}`,
            },
            type: 'plain',
            model_category: 'normal',
            source: { text_list: [text], lang: from },
            target: { lang: to },
        });
    } else if (provider === 'yandexFree') {
        const params = new URLSearchParams({
            id: `${crypto.randomUUID().replaceAll('-', '')}-0-0`,
            srv: 'android',
            target_lang: to,
            text,
        });
        if (from !== 'auto') {
            params.set('source_lang', from);
        }
        url += `?${params}`;
        init.body = '';
    } else {
        init.body = JSON.stringify({ source_language: from, target_language: to, text });
    }
    let response: Response;
    try {
        response = await runtimeFetch(url, init);
    } catch (error) {
        if (signal?.aborted) {
            throw abortErrorFromSignal(signal);
        }
        if (provider === 'yandexFree' && error instanceof TypeError) {
            throw new Error('Yandex 网络连接失败，请检查网络后重试或停用此服务');
        }
        throw error;
    }
    try {
        if (signal?.aborted) {
            throw abortErrorFromSignal(signal);
        }
        if (!response.ok) {
            throw createHttpStatusError(response, provider === 'yandexFree' ? 'Yandex 翻译请求失败' : '请求失败');
        }
        const result = await readJsonResponse<WebResponse | null>(response, '返回的不是有效 JSON', signal);
        if (signal?.aborted) {
            throw abortErrorFromSignal(signal);
        }
        let value: unknown;
        if (provider === 'transmart') {
            if (result?.header?.ret_code !== 'succ') {
                throw freeWebFailure('腾讯交互翻译返回失败', result?.header?.ret_code === 'Auth-Failed' ? 403 : 502);
            }
            value = translationArray(result.auto_translation);
        } else if (provider === 'yandexFree') {
            if (result?.code !== 200) {
                const code = result?.code;
                const status = typeof code === 'number' && Number.isInteger(code) && code >= 400 && code <= 599
                    ? code
                    : 502;
                throw freeWebFailure('Yandex 翻译返回错误', status);
            }
            value = translationArray(result.text);
        } else {
            if (result?.base_resp?.status_code !== 0) {
                throw freeWebFailure('火山翻译返回错误');
            }
            value = result.translation;
        }
        if (typeof value !== 'string' || !value.trim()) {
            throw freeWebFailure();
        }
        return value.trim();
    } finally {
        cancelUnreadResponseBody(response);
    }
}

export async function translateFreeWeb(
    provider: FreeWebProvider,
    request: FreeProviderRequest,
): Promise<string> {
    if (request.signal?.aborted) {
        throw abortErrorFromSignal(request.signal);
    }
    if (typeof request.text !== 'string') {
        throw freeWebFailure('免费网页翻译仅支持文本输入', 400);
    }
    if (!request.text.trim()) {
        return request.text;
    }
    const from = language(provider, request.from || 'auto', false);
    const to = language(provider, request.to || 'zh-Hans', true);
    if (from !== 'auto' && from === to) {
        return request.text;
    }
    return translateFreeTextChunks(
        request.text,
        MAX_CHUNK_CODEPOINTS,
        chunk => translateChunk(provider, chunk, from, to, request.signal),
        request.signal,
    );
}

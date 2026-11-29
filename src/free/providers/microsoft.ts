import {
    abortErrorFromSignal,
    cancelUnreadResponseBody,
    createHttpStatusError,
    runtimeFetch,
} from '../http';
import { normalizeChineseLanguageCode } from '../languages';
import { hasTranslationContent } from '../resultValidation';
import { translateFreeTextChunks } from '../textChunks';
import type { FreeProviderRequest } from './types';

const MICROSOFT_TRANSLATE_URL = 'https://edge.microsoft.com/translate/translatetext';
const MICROSOFT_MAX_CHUNK_UTF16 = 2000;

type MicrosoftTranslation = { translations?: Array<{ text?: string }> };

function escapeHtmlText(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function decodeHtmlText(text: string): string {
    return text
        .replace(/&#(?:0*39);|&#x0*27;/gi, "'")
        .replace(/&quot;/gi, '"')
        .replace(/&gt;/gi, '>')
        .replace(/&lt;/gi, '<')
        .replace(/&amp;/gi, '&');
}

function literalEntityCounts(text: string): Map<string, number> {
    const counts = new Map<string, number>();
    for (const match of text.matchAll(/&(?:#[0-9]+|#[xX][0-9A-Fa-f]+|[A-Za-z][A-Za-z0-9]*);/gu)) {
        const entity = match[0];
        counts.set(entity, (counts.get(entity) ?? 0) + 1);
    }
    return counts;
}

function requireLiteralEntities(source: string, translation: string): void {
    const expected = literalEntityCounts(source);
    if (expected.size === 0) {
        return;
    }
    const actual = literalEntityCounts(translation);
    for (const [entity, count] of expected) {
        if (actual.get(entity) !== count) {
            throw Object.assign(new Error('微软翻译未完整保留原文中的实体字面文本'), {
                freeFailure: 'request',
            });
        }
    }
}

async function translateMicrosoftChunk(
    chunk: string,
    fromLang: string,
    toLang: string,
    signal?: AbortSignal,
    lease?: FreeProviderRequest['lease'],
): Promise<string> {
    if (signal?.aborted) {
        throw abortErrorFromSignal(signal);
    }
    if (!hasTranslationContent(chunk)) {
        return chunk;
    }
    const normalizedFrom = normalizeChineseLanguageCode(fromLang);
    const normalizedTo = normalizeChineseLanguageCode(toLang);
    const url = new URL(MICROSOFT_TRANSLATE_URL);
    url.searchParams.set('from', normalizedFrom === 'auto' ? '' : normalizedFrom === 'sr' ? 'sr-Cyrl' : normalizedFrom);
    url.searchParams.set('to', normalizedTo === 'sr' ? 'sr-Cyrl' : normalizedTo);
    url.searchParams.set('isEnterpriseClient', 'false');

    const operation = (async () => {
        const response = await runtimeFetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify([escapeHtmlText(chunk)]),
            signal,
        });
        try {
            if (signal?.aborted) {
                throw abortErrorFromSignal(signal);
            }
            if (!response.ok) {
                throw createHttpStatusError(response, '微软翻译请求失败');
            }
            if (/\b(?:html|xml)\b/iu.test(response.headers?.get('content-type') ?? '')) {
                throw new Error('翻译服务返回网页或验证页，请稍后重试');
            }
            let result: MicrosoftTranslation[];
            try {
                result = await response.json() as MicrosoftTranslation[];
            } catch {
                if (signal?.aborted) {
                    throw abortErrorFromSignal(signal);
                }
                throw new Error('微软翻译返回的不是有效 JSON');
            }
            if (signal?.aborted) {
                throw abortErrorFromSignal(signal);
            }
            const translatedText = Array.isArray(result) && result.length === 1 && Array.isArray(result[0]?.translations)
                ? result[0]?.translations[0]?.text
                : undefined;
            if (typeof translatedText !== 'string' || !translatedText.trim()) {
                throw new Error('微软翻译返回的批量结果不完整');
            }
            const decoded = decodeHtmlText(translatedText);
            requireLiteralEntities(chunk, decoded);
            return decoded;
        } finally {
            cancelUnreadResponseBody(response);
        }
    })();

    lease?.holdUntil(operation);
    return operation;
}

export async function translateMicrosoft(request: FreeProviderRequest): Promise<string> {
    if (typeof request.text !== 'string') {
        throw Object.assign(new Error('微软翻译仅支持文本输入'), { statusCode: 400, freeFailure: 'request' });
    }
    if (!request.text.trim()) {
        return request.text;
    }
    return translateFreeTextChunks(
        request.text,
        MICROSOFT_MAX_CHUNK_UTF16,
        chunk => translateMicrosoftChunk(chunk, request.from, request.to, request.signal, request.lease),
        request.signal,
        true,
        { utf16: true, splitLines: true },
    );
}

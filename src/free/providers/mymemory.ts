import {
    abortErrorFromSignal,
    cancelUnreadResponseBody,
    createHttpStatusError,
    createProviderCodeError,
    readJsonResponse,
    runtimeFetch,
} from '../http';
import { inferSourceLanguage, normalizeLanguageCode } from '../languages';
import type { FreeProviderRequest } from './types';

const MY_MEMORY_URL = 'https://api.mymemory.translated.net/get';
export const MY_MEMORY_MAX_BYTES = 500;

function toMyMemoryLanguage(language: string): string {
    const normalized = normalizeLanguageCode(language);
    if (normalized === 'zh-Hans') {
        return 'zh-CN';
    }
    if (normalized === 'zh-Hant') {
        return 'zh-TW';
    }
    return normalized || language;
}

function resolveAutoSourceLanguage(text: string): string {
    const inferred = inferSourceLanguage(text);
    if (inferred) {
        return inferred;
    }
    throw Object.assign(
        new Error('MyMemory 无法可靠识别源语言，请指定源语言或使用其他翻译服务'),
        { statusCode: 400, freeFailure: 'request' },
    );
}

function splitByByteLimit(text: string): string[] {
    const chunks: string[] = [];
    let rest = text;
    while (rest) {
        let bytes = 0;
        let end = 0;
        let boundary = 0;
        for (const character of rest) {
            const point = character.codePointAt(0)!;
            const length = point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
            if (bytes + length > MY_MEMORY_MAX_BYTES) {
                break;
            }
            bytes += length;
            end += character.length;
            if (/[\s.!?。！？；;，,]/u.test(character)) {
                boundary = end;
            }
        }
        const split = end < rest.length && boundary > 0 ? boundary : end;
        chunks.push(rest.slice(0, split));
        rest = rest.slice(split);
    }
    return chunks;
}

interface MyMemoryResponse {
    responseStatus?: unknown;
    quotaFinished?: unknown;
    responseData?: { translatedText?: unknown };
}

export async function translateMyMemory(request: FreeProviderRequest): Promise<string> {
    if (typeof request.text !== 'string') {
        throw Object.assign(new Error('MyMemory 仅支持文本输入'), { statusCode: 400, freeFailure: 'request' });
    }
    if (request.signal?.aborted) {
        throw abortErrorFromSignal(request.signal);
    }
    if (!request.text.trim()) {
        return request.text;
    }

    const rawSource = normalizeLanguageCode(request.from);
    const sourceLanguage = rawSource || resolveAutoSourceLanguage(request.text);
    const targetLanguage = normalizeLanguageCode(request.to) || 'zh-Hans';
    const from = toMyMemoryLanguage(sourceLanguage);
    const to = toMyMemoryLanguage(targetLanguage);
    if (from === to) {
        return request.text;
    }
    const email = request.myMemoryEmail?.trim();

    const translatePlainText = async (source: string): Promise<string> => {
        let translated = '';
        for (const chunk of splitByByteLimit(source)) {
            if (request.signal?.aborted) {
                throw abortErrorFromSignal(request.signal);
            }
            const content = chunk.trim();
            if (!content) {
                translated += chunk;
                continue;
            }
            const prefix = chunk.slice(0, chunk.indexOf(content));
            const suffix = chunk.slice(prefix.length + content.length);
            const url = new URL(MY_MEMORY_URL);
            url.searchParams.set('q', content);
            url.searchParams.set('langpair', `${from}|${to}`);
            if (email) {
                url.searchParams.set('de', email);
            }
            const response = await runtimeFetch(url, { method: 'GET', signal: request.signal });
            try {
                if (request.signal?.aborted) {
                    throw abortErrorFromSignal(request.signal);
                }
                if (!response.ok) {
                    throw createHttpStatusError(response, 'MyMemory 翻译失败');
                }
                const result = await readJsonResponse<MyMemoryResponse | null>(
                    response,
                    'MyMemory 返回的不是有效 JSON',
                    request.signal,
                );
                if (request.signal?.aborted) {
                    throw abortErrorFromSignal(request.signal);
                }
                if (result?.quotaFinished === true) {
                    throw Object.assign(createProviderCodeError('MyMemory 免费额度已用尽', 429), {
                        statusCode: 429,
                        freeFailure: 'quota',
                    });
                }
                if (!result || String(result.responseStatus) !== '200') {
                    const status = Number(result?.responseStatus);
                    throw Object.assign(createProviderCodeError('MyMemory 翻译失败', result?.responseStatus), {
                        ...(Number.isInteger(status) && status >= 400 && status <= 599 ? { statusCode: status } : {}),
                    });
                }
                const value = result.responseData?.translatedText;
                if (typeof value !== 'string' || !value.trim()) {
                    throw new Error('MyMemory 未返回有效译文');
                }
                translated += prefix + value.trim() + suffix;
            } finally {
                cancelUnreadResponseBody(response);
            }
        }
        return translated;
    };

    const lines = request.text.split(/([\r\n]+)/u);
    const translatedLines: string[] = [];
    for (const line of lines) {
        translatedLines.push(await translatePlainText(line));
    }
    return translatedLines.join('');
}

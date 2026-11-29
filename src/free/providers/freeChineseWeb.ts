import { aesEcbDecryptBase64Utf8, aesEcbEncryptUtf8Base64, md5Hex } from '../crypto';
import {
    abortErrorFromSignal,
    cancelUnreadResponseBody,
    createHttpStatusError,
    readJsonResponse,
    runtimeFetch,
    type FetchInit,
} from '../http';
import {
    detectChineseScript,
    hasNonLatinHanScript,
    inferSourceLanguage,
    normalizeChineseLanguageCode,
} from '../languages';
import type { FreeFailureCategory } from '../routingPolicy';
import { translateFreeTextChunks } from '../textChunks';
import type { FreeProviderRequest } from './types';

export type FreeChineseWebProvider = 'youdaoFree' | 'icibaFree';

type FreeError = Error & { statusCode?: number; freeFailure?: FreeFailureCategory; retryAfterMs?: number };

const YOUDAO_URL = 'https://dict.youdao.com/jsonapi_s?doctype=json&jsonversion=4';
const YOUDAO_KEYFROM = 'webfanyi.webmain';
const YOUDAO_CLIENT = 'webmain';
const YOUDAO_SECRET = 't2he2k4m2g6QKRigK0KAmSpXKgAezyWg';
const ICIBA_URL = 'https://ifanyi.iciba.com/index.php?c=trans&m=fyV2';
const ICIBA_CLIENT = '6';
const ICIBA_AUTH_USER = 'key_web_new_fanyi';
const ICIBA_SIGN_PREFIX = '6key_web_new_fanyi6dVjYLFyzfkFkk';
const ICIBA_SIGN_KEY = 'L4fBtD5fLC9FQw22';
const ICIBA_RESPONSE_KEY = 'aahc3TfyfCEmER33';
const YOUDAO_MAX_CHUNK_CODEPOINTS = 500;
const ICIBA_MAX_CHUNK_CODEPOINTS = 1000;

function failure(message: string, freeFailure: FreeFailureCategory, statusCode?: number): FreeError {
    return Object.assign(new Error(message), { freeFailure, ...(statusCode === undefined ? {} : { statusCode }) });
}

function classifyStatus(statusCode: number): FreeFailureCategory {
    if (statusCode === 401 || statusCode === 403 || statusCode === 404 || statusCode === 410) {
        return 'blocked';
    }
    if (statusCode === 402 || statusCode === 456) {
        return 'quota';
    }
    if (statusCode === 429) {
        return 'rate-limit';
    }
    if (statusCode >= 500 || statusCode === 408) {
        return 'unavailable';
    }
    return 'request';
}

function ensureLanguage(value: string, target: boolean, text: string): string {
    const normalized = normalizeChineseLanguageCode(value);
    if (normalized === 'auto') {
        const script = detectChineseScript(text);
        if (script === 'Hans') {
            return target ? 'en' : 'zh-CHS';
        }
        if (script === 'Hant') {
            throw failure('免费网页翻译不支持繁体中文方向', 'request', 400);
        }
        if (!target) {
            const inferred = inferSourceLanguage(text);
            if ((inferred && !['en', 'zh-Hans', 'zh-Hant'].includes(inferred)) || hasNonLatinHanScript(text)) {
                throw failure('免费网页翻译不支持该语言方向', 'request', 400);
            }
        }
        return ['en', 'zh-CHS'][Number(target)]!;
    }
    if (normalized === 'en') {
        return 'en';
    }
    if (normalized === 'zh-Hans') {
        return 'zh-CHS';
    }
    throw failure('免费网页翻译不支持该语言方向', 'request', 400);
}

function direction(source: string, target: string, text: string): { from: string; to: string } {
    const from = ensureLanguage(source, false, text);
    const to = ensureLanguage(target, true, text);
    if (from === to) {
        throw failure('免费网页翻译不支持相同语言方向', 'request', 400);
    }
    return { from, to };
}

function youdaoTimestamp(query: string): string {
    return String(Date.now() + ((query + YOUDAO_KEYFROM).length % 10));
}

function youdaoSign(query: string, timestamp: string): string {
    const queryDigest = md5Hex(query + YOUDAO_KEYFROM);
    return md5Hex(`${YOUDAO_CLIENT}${query}${timestamp}${YOUDAO_SECRET}${queryDigest}`);
}

function decryptIciba(content: unknown): Record<string, unknown> {
    if (typeof content !== 'string' || !content) {
        throw failure('词霸返回内容无效', 'unavailable');
    }
    try {
        const plain = aesEcbDecryptBase64Utf8(content, ICIBA_RESPONSE_KEY);
        const value: unknown = JSON.parse(plain);
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw new Error('Invalid JSON envelope');
        }
        return value as Record<string, unknown>;
    } catch {
        throw failure('词霸返回内容无效', 'unavailable');
    }
}

async function fetchJson(
    provider: FreeChineseWebProvider,
    query: string,
    from: string,
    to: string,
    signal?: AbortSignal,
): Promise<string> {
    const init: FetchInit = { method: 'POST', credentials: 'omit', signal };
    let url: string;
    if (provider === 'youdaoFree') {
        const timestamp = youdaoTimestamp(query);
        const params = new URLSearchParams({
            q: query,
            from,
            to,
            t: timestamp,
            client: YOUDAO_CLIENT,
            sign: youdaoSign(query, timestamp),
            keyfrom: YOUDAO_KEYFROM,
        });
        url = `${YOUDAO_URL}&${params}`;
        init.method = 'GET';
    } else {
        const digest = md5Hex(ICIBA_SIGN_PREFIX + query).slice(0, 16);
        const encryptedSign = aesEcbEncryptUtf8Base64(digest, ICIBA_SIGN_KEY);
        const params = new URLSearchParams({
            from: from === 'zh-CHS' ? 'zh' : from,
            to: to === 'zh-CHS' ? 'zh' : to,
            q: query,
            client: ICIBA_CLIENT,
            auth_user: ICIBA_AUTH_USER,
            sign: encryptedSign,
        });
        url = ICIBA_URL;
        init.headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
        init.body = params.toString();
    }
    let response: Response;
    try {
        response = await runtimeFetch(url, init);
    } catch {
        if (signal?.aborted) {
            throw abortErrorFromSignal(signal);
        }
        throw failure('免费网页翻译请求失败', 'unavailable');
    }
    try {
        if (signal?.aborted) {
            throw abortErrorFromSignal(signal);
        }
        if (!response.ok) {
            const statusError = createHttpStatusError(response, '免费网页翻译请求失败');
            throw Object.assign(statusError, { freeFailure: classifyStatus(response.status) });
        }
        if (provider === 'youdaoFree') {
            const result = await readJsonResponse<{ fanyi?: { tran?: unknown; type?: unknown } } | null>(
                response,
                '有道返回的不是有效 JSON',
                signal,
            );
            if (signal?.aborted) {
                throw abortErrorFromSignal(signal);
            }
            const responseDirection = typeof result?.fanyi?.type === 'string'
                ? result.fanyi.type.trim().toLowerCase()
                : '';
            if (
                (responseDirection === 'en2zh-chs' || responseDirection === 'zh-chs2en')
                && responseDirection !== `${from}2${to}`.toLowerCase()
            ) {
                throw failure('有道返回的翻译方向与请求不一致', 'request');
            }
            const translated = result?.fanyi?.tran;
            if (typeof translated !== 'string' || !translated.trim()) {
                throw failure('有道返回内容无效', 'unavailable');
            }
            return translated.trim();
        }
        const envelope = await readJsonResponse<{ content?: unknown } | null>(
            response,
            '词霸返回的不是有效 JSON',
            signal,
        );
        if (signal?.aborted) {
            throw abortErrorFromSignal(signal);
        }
        const result = decryptIciba(envelope?.content);
        if (result.err_no !== 0) {
            const code = Number(result.err_no);
            const kind: FreeFailureCategory = code === 429
                ? 'rate-limit'
                : code === 403
                    ? 'blocked'
                    : code === 402
                        ? 'quota'
                        : 'request';
            throw failure('词霸翻译业务请求失败', kind, Number.isInteger(code) ? code : undefined);
        }
        if (typeof result.out !== 'string' || !result.out.trim()) {
            throw failure('词霸返回内容无效', 'unavailable');
        }
        return result.out.trim();
    } finally {
        cancelUnreadResponseBody(response);
    }
}

export async function translateFreeChineseWeb(
    provider: FreeChineseWebProvider,
    request: FreeProviderRequest,
): Promise<string> {
    if (request.signal?.aborted) {
        throw abortErrorFromSignal(request.signal);
    }
    if (typeof request.text !== 'string') {
        throw failure('免费网页翻译仅支持文本输入', 'request', 400);
    }
    if (!request.text.trim()) {
        return request.text;
    }
    const { from, to } = direction(request.from || 'auto', request.to || 'zh-Hans', request.text);
    const limit = provider === 'youdaoFree' ? YOUDAO_MAX_CHUNK_CODEPOINTS : ICIBA_MAX_CHUNK_CODEPOINTS;
    return translateFreeTextChunks(
        request.text,
        limit,
        chunk => fetchJson(provider, chunk, from, to, request.signal),
        request.signal,
    );
}

import * as crypto from 'crypto';
import {
    abortErrorFromSignal,
    cancelUnreadResponseBody,
    createHttpStatusError,
    createProviderCodeError,
    readJsonResponse,
    runtimeFetch,
} from '../http';
import { normalizeChineseLanguageCode } from '../languages';
import type { FreeProviderRequest } from './types';

export const DOUBAO_WEB_HOME = 'https://www.doubao.com/';
export const DOUBAO_WEB_TRANSLATION_URL = 'https://www.doubao.com/samantha/plugin/stream_article_translate';
const MAX_CHUNK_CODEPOINTS = 2000;
const MAX_STREAM_CHARACTERS = 2_000_000;
const MAX_EVENT_CHARACTERS = 256_000;
const VISITOR_ERROR_CODES = new Set([710012000, 710012001]);
const SIMPLIFIED_CHINESE_CODES: Readonly<Record<string, string>> = {
    zh: 'zh',
    'zh-cn': 'zh',
    'zh-hans': 'zh',
    'zh-chs': 'zh',
};

interface GuestVisitor {
    ttwid: string;
    webId: string;
}

interface GuestSession {
    visitor?: GuestVisitor;
    refreshed: boolean;
    teaUuid: string;
    webTabId: string;
}

interface StreamState {
    text: string;
    done: boolean;
}

function checkAbort(signal?: AbortSignal): void {
    if (signal?.aborted) {
        throw abortErrorFromSignal(signal);
    }
}

function checkResponseAbort(response: Response, signal?: AbortSignal): void {
    if (!signal?.aborted) {
        return;
    }
    cancelUnreadResponseBody(response);
    throw abortErrorFromSignal(signal);
}

function failure(message: string, statusCode: 400 | 502 = 502): Error {
    return Object.assign(new Error(message), {
        statusCode,
        freeFailure: statusCode === 400 ? 'request' : 'unavailable',
    });
}

function invalidStream(): Error {
    return failure('豆包网页翻译返回的流数据无效');
}

function incompleteTranslation(): Error {
    return failure('豆包网页翻译返回的译文不完整');
}

function validVisitor(value: unknown): value is string {
    return typeof value === 'string' && /^[A-Za-z0-9%._~|+/=-]{1,4096}$/u.test(value);
}

function visitorFromResponse(response: Response): string | undefined {
    const headersWithSetCookie = response.headers as Headers & { getSetCookie?: () => string[] };
    const cookieStrings = typeof headersWithSetCookie.getSetCookie === 'function'
        ? headersWithSetCookie.getSetCookie()
        : [];
    const combined = response.headers.get('set-cookie');
    if (combined) {
        cookieStrings.push(combined);
    }
    for (const raw of cookieStrings) {
        const value = raw.match(/(?:^|[,;]\s*)ttwid=([^;,\s]+)/u)?.[1];
        if (validVisitor(value)) {
            return value;
        }
    }
    return undefined;
}

async function responseText(response: Response, signal?: AbortSignal): Promise<string> {
    try {
        const result = await response.text();
        checkAbort(signal);
        return result;
    } catch {
        checkAbort(signal);
        throw invalidStream();
    }
}

async function bootstrapVisitor(signal?: AbortSignal): Promise<GuestVisitor> {
    checkAbort(signal);
    const home = await runtimeFetch(DOUBAO_WEB_HOME, { method: 'GET', credentials: 'omit', signal });
    checkResponseAbort(home, signal);
    if (!home.ok) {
        const error = createHttpStatusError(home, '豆包网页翻译访客初始化失败');
        cancelUnreadResponseBody(home);
        throw error;
    }
    const cookie = visitorFromResponse(home);
    const html = await responseText(home, signal);
    const htmlVisitor = html.match(/["']ttwid["']\s*:\s*["']([^"'\\]+)["']/u)?.[1];
    const webId = html.match(/["']web_id["']\s*:\s*["']([1-9]\d{18})["']/u)?.[1];
    const ttwid = cookie ?? (validVisitor(htmlVisitor) ? htmlVisitor : undefined);
    if (!ttwid || !webId) {
        throw failure('豆包网页翻译访客初始化失败');
    }
    return { ttwid, webId };
}

function providerError(code: unknown): Error {
    const numeric = typeof code === 'number'
        ? code
        : typeof code === 'string' && /^\d{1,16}$/u.test(code)
            ? Number(code)
            : undefined;
    return Object.assign(createProviderCodeError('豆包网页翻译请求失败', code), {
        statusCode: numeric !== undefined && VISITOR_ERROR_CODES.has(numeric) ? 403 : 502,
        freeFailure: numeric !== undefined && VISITOR_ERROR_CODES.has(numeric) ? 'blocked' : 'unavailable',
        ...(numeric !== undefined && VISITOR_ERROR_CODES.has(numeric) ? { doubaoVisitorExpired: true } : {}),
    });
}

function consumeEvent(block: string, state: StreamState): void {
    let event = '';
    const data: string[] = [];
    for (const line of block.split('\n')) {
        if (line.startsWith('event:')) {
            event = line.slice(6).trim();
        }
        if (line.startsWith('data:')) {
            data.push(line.slice(5).replace(/^ /u, ''));
        }
    }
    if (event === 'done') {
        if (data.some(value => value.trim())) {
            throw invalidStream();
        }
        state.done = true;
        return;
    }
    if (!data.length) {
        return;
    }
    if (event !== 'json') {
        throw invalidStream();
    }
    const payload = data.join('\n');
    let body: unknown;
    try {
        body = JSON.parse(payload);
    } catch {
        throw invalidStream();
    }
    if (!body || typeof body !== 'object') {
        throw invalidStream();
    }
    const message = body as { code?: unknown; data?: { items?: unknown } };
    if (message.code !== 0) {
        throw providerError(message.code);
    }
    if (message.data?.items !== undefined) {
        if (!Array.isArray(message.data.items) || message.data.items.length !== 1) {
            throw invalidStream();
        }
        const item: unknown = message.data.items[0];
        if (!item || typeof item !== 'object') {
            throw invalidStream();
        }
        const { index, res } = item as { index?: unknown; res?: unknown };
        if (index !== 0 || typeof res !== 'string' || !res.trim()) {
            throw invalidStream();
        }
        state.text = res;
    } else {
        throw invalidStream();
    }
}

async function readTranslationStream(response: Response, signal?: AbortSignal): Promise<string> {
    if (response.headers.get('content-type')?.includes('application/json')) {
        const body = await readJsonResponse<{ code?: unknown } | null>(
            response,
            '豆包网页翻译返回的流数据无效',
            signal,
        );
        checkAbort(signal);
        if (body?.code !== 0) {
            throw providerError(body?.code);
        }
        throw incompleteTranslation();
    }
    if (!response.body) {
        throw invalidStream();
    }
    const reader = response.body.getReader();
    let cancellation: Promise<void> | undefined;
    const cancelReader = () => {
        cancellation ??= reader.cancel().catch(() => undefined);
        return cancellation;
    };
    const onAbort = () => {
        void cancelReader();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const decoder = new TextDecoder();
    const state: StreamState = { text: '', done: false };
    let buffer = '';
    let totalCharacters = 0;
    try {
        while (!state.done) {
            checkAbort(signal);
            let part: Awaited<ReturnType<typeof reader.read>>;
            try {
                part = await reader.read();
            } catch {
                checkAbort(signal);
                throw invalidStream();
            }
            checkAbort(signal);
            if (part.done) {
                throw incompleteTranslation();
            }
            const text = decoder.decode(part.value, { stream: true });
            totalCharacters += text.length;
            if (totalCharacters > MAX_STREAM_CHARACTERS) {
                throw invalidStream();
            }
            buffer += text;
            const normalized = buffer.replace(/\r\n/gu, '\n');
            let cursor = 0;
            let boundary: number;
            while ((boundary = normalized.indexOf('\n\n', cursor)) >= 0) {
                const block = normalized.slice(cursor, boundary);
                if (block.length > MAX_EVENT_CHARACTERS) {
                    throw invalidStream();
                }
                consumeEvent(block, state);
                cursor = boundary + 2;
                if (state.done) {
                    break;
                }
            }
            buffer = normalized.slice(cursor);
            if (buffer.length > MAX_EVENT_CHARACTERS) {
                throw invalidStream();
            }
        }
        if (!state.text.trim()) {
            throw incompleteTranslation();
        }
        return state.text.trim();
    } finally {
        signal?.removeEventListener('abort', onAbort);
        await cancelReader();
        reader.releaseLock();
    }
}

async function translateChunk(
    text: string,
    target: string,
    session: GuestSession,
    signal?: AbortSignal,
): Promise<string> {
    while (true) {
        checkAbort(signal);
        session.visitor ??= await bootstrapVisitor(signal);
        checkAbort(signal);
        const query = new URLSearchParams({
            aid: '586864',
            device_platform: 'web',
            tea_uuid: session.teaUuid,
            version: '1.38.0',
            'use-olympus-account': '1',
            language: 'zh',
            browser_language: 'zh-CN',
            real_aid: '586864',
            pkg_type: 'release_version',
            device_id: session.visitor.webId,
            web_id: session.visitor.webId,
            is_new_user: '0',
            region: 'CN',
            sys_region: 'CN',
            samantha_web: '1',
            version_code: '20800',
            pc_version: '1.38.0',
            web_tab_id: session.webTabId,
        });
        const url = `${DOUBAO_WEB_TRANSLATION_URL}?${query}`;
        const response = await runtimeFetch(url, {
            method: 'POST',
            credentials: 'omit',
            signal,
            headers: {
                'Content-Type': 'application/json',
                Accept: 'text/event-stream',
                'Agw-Js-Conv': 'str',
                Cookie: `ttwid=${session.visitor.ttwid}`,
                Origin: 'https://www.doubao.com',
                Referer: 'https://www.doubao.com/',
            },
            body: JSON.stringify({
                raw_text: [text],
                target_lang: target,
                translate_service: '1',
                frontend_source: 1,
                scene: 2,
            }),
        });
        checkResponseAbort(response, signal);
        if (!response.ok) {
            const error = createHttpStatusError(response, '豆包网页翻译请求失败');
            cancelUnreadResponseBody(response);
            throw error;
        }
        try {
            return await readTranslationStream(response, signal);
        } catch (error) {
            checkAbort(signal);
            if (
                !(error instanceof Error)
                || !(error as Error & { doubaoVisitorExpired?: boolean }).doubaoVisitorExpired
                || session.refreshed
            ) {
                throw error;
            }
            session.refreshed = true;
            session.visitor = undefined;
        }
    }
}

async function translatePlain(
    text: string,
    target: string,
    session: GuestSession,
    signal?: AbortSignal,
): Promise<string> {
    let result = '';
    for (const line of text.split(/(\r\n|\r|\n)/u)) {
        const points = Array.from(line);
        for (let offset = 0; offset < points.length; offset += MAX_CHUNK_CODEPOINTS) {
            checkAbort(signal);
            const chunk = points.slice(offset, offset + MAX_CHUNK_CODEPOINTS).join('');
            const content = chunk.trim();
            if (!content) {
                result += chunk;
                continue;
            }
            const prefix = chunk.slice(0, chunk.indexOf(content));
            const suffix = chunk.slice(prefix.length + content.length);
            result += prefix + await translateChunk(content, target, session, signal) + suffix;
        }
    }
    return result;
}

export async function translateDoubaoWeb(request: FreeProviderRequest): Promise<string> {
    const { text, signal } = request;
    checkAbort(signal);
    if (typeof text !== 'string') {
        throw failure('豆包网页翻译仅支持文本输入', 400);
    }
    if (!text.trim()) {
        return text;
    }
    const normalizedTarget = normalizeChineseLanguageCode(request.to || 'zh-Hans').toLowerCase();
    const target = SIMPLIFIED_CHINESE_CODES[normalizedTarget] ?? normalizedTarget;
    if (!/^[a-z]{2,3}$/u.test(target) || target === 'auto') {
        throw failure('豆包网页翻译不支持当前目标语言', 400);
    }
    const source = normalizeChineseLanguageCode(request.from || 'auto').toLowerCase();
    if ((SIMPLIFIED_CHINESE_CODES[source] ?? source) === target) {
        return text;
    }
    const random = crypto.randomBytes(18);
    const session: GuestSession = {
        refreshed: false,
        teaUuid: `${random[0]! % 9 + 1}${Array.from(random.subarray(1), byte => byte % 10).join('')}`,
        webTabId: crypto.randomUUID(),
    };
    return translatePlain(text, target, session, signal);
}

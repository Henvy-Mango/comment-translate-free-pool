import {
    abortErrorFromSignal,
    cancelUnreadResponseBody,
    createHttpStatusError,
    createRuntimeAbortContext,
    runtimeFetch,
    type FetchInit,
    type FetchInput,
} from '../http';
import { normalizeChineseLanguageCode } from '../languages';
import { hasTranslationContent } from '../resultValidation';
import {
    getDynamicFreeProviderWeight,
    observeFreeProviderPerformance,
    type FreeProviderPerformance,
} from '../routingPolicy';
import type { FreeProviderRequest } from './types';

const GOOGLE_TRANSLATE_RPC_ID = 'MkEWBc';
const GOOGLE_TRANSLATE_BATCH_URLS = [
    `https://translate.google.com/_/TranslateWebserverUi/data/batchexecute?rpcids=${GOOGLE_TRANSLATE_RPC_ID}`,
    `https://translate.google.co.uk/_/TranslateWebserverUi/data/batchexecute?rpcids=${GOOGLE_TRANSLATE_RPC_ID}`,
] as const;
const GOOGLE_TRANSLATE_HTML_URL = 'https://translate-pa.googleapis.com/v1/translateHtml';
const GOOGLE_TRANSLATE_LIST_URL = 'https://translate.googleapis.com/translate_a/t';
const GOOGLE_BROWSER_PUBLIC_KEY = 'AIzaSyATBXajvzQLTDHEQbcpq0Ihe0vWDHmO520';
const GOOGLE_TRANSLATE_TOTAL_TIMEOUT_MS = 8_000;
const GOOGLE_TRANSLATE_ATTEMPT_TIMEOUT_MS = 2_000;
const GOOGLE_CAPTCHA_HINT = '可能触发了 CAPTCHA，请稍后重试';
const GOOGLE_BLOCKED_COOLDOWN_MS = 300_000;
const GOOGLE_FAILURE_COOLDOWN_MS = 30_000;
const GOOGLE_EXPLORATION_INTERVAL = 10;

const HTML_ERROR = /<!doctype html|<html[\s>]/i;
const XSRF_ERROR = /"xsrf"/u;
const MAX_MARKER_OVERLAP = 13;
const DECODE_CHUNK_BYTES = 8192;

interface GoogleErrorMarkers {
    html: boolean;
    xsrf: boolean;
}

function isGoogleHtmlResponse(value: string): boolean {
    return HTML_ERROR.test(value);
}

async function inspectGoogleErrorBody(response: Response): Promise<GoogleErrorMarkers> {
    if (!response.body) {
        const body = await response.text();
        return { html: isGoogleHtmlResponse(body), xsrf: XSRF_ERROR.test(body) };
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let html = false;
    let xsrf = false;
    let overlap = '';
    const scan = (text: string) => {
        const windowText = overlap + text;
        html ||= isGoogleHtmlResponse(windowText);
        xsrf ||= XSRF_ERROR.test(windowText);
        overlap = windowText.slice(-MAX_MARKER_OVERLAP);
    };
    try {
        while (true) {
            const part = await reader.read();
            if (part.done) {
                break;
            }
            if (!ArrayBuffer.isView(part.value) || Object.prototype.toString.call(part.value) !== '[object Uint8Array]') {
                throw new TypeError('Invalid response body chunk');
            }
            const bytes = part.value as Uint8Array;
            for (let offset = 0; offset < bytes.length && !(html && xsrf); offset += DECODE_CHUNK_BYTES) {
                scan(decoder.decode(bytes.subarray(offset, offset + DECODE_CHUNK_BYTES), { stream: true }));
            }
        }
        if (!html || !xsrf) {
            scan(decoder.decode());
        }
        return { html, xsrf };
    } finally {
        reader.releaseLock();
    }
}

interface GoogleHttpLease {
    isCurrent(): boolean;
    finish(success: boolean, dispatched?: boolean): void;
}

function googleRequestDeadlineError(): Error {
    return Object.assign(new Error('谷歌翻译总请求时间已耗尽'), { googleQueueError: true });
}

interface WaitingRequest {
    signal: AbortSignal;
    deadlineAt: number;
    resolve(lease: GoogleHttpLease): void;
    reject(error: Error): void;
    cleanup(): void;
}

function createGoogleRequestGate() {
    const pending: WaitingRequest[] = [];
    let active = 0;
    let nextStartAt = 0;
    let retryAt = 0;
    let failures = 0;
    let version = 0;
    let probing = false;
    let sequence = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const rateLimitError = () =>
        Object.assign(new Error('谷歌翻译请求过于频繁，请稍后重试（HTTP 429）'), {
            statusCode: 429,
            kind: 'rate-limit',
            freeFailure: 'rate-limit',
            retryable: false,
            googleQueueError: true,
            retryAfterMs: Math.max(1, retryAt - Date.now()),
        });

    function drain(): void {
        clearTimeout(timer);
        timer = undefined;
        const now = Date.now();
        for (let index = pending.length - 1; index >= 0; index--) {
            const entry = pending[index]!;
            const blockedByRateLimit = retryAt > now && retryAt >= entry.deadlineAt;
            if (entry.deadlineAt <= now || blockedByRateLimit) {
                pending.splice(index, 1);
                entry.cleanup();
                entry.reject(blockedByRateLimit ? rateLimitError() : googleRequestDeadlineError());
            }
        }
        while (pending.length && active < 2 && !probing && Math.max(nextStartAt, retryAt) <= now) {
            const entry = pending.shift()!;
            entry.cleanup();
            active += 1;
            nextStartAt = now + 200;
            const leaseSequence = ++sequence;
            const leaseVersion = version;
            const recovery = failures > 0;
            if (recovery) {
                probing = true;
            }
            let finished = false;
            entry.resolve({
                isCurrent: () => leaseVersion === version,
                finish(success, dispatched = true) {
                    if (finished) {
                        return;
                    }
                    finished = true;
                    active -= 1;
                    if (!dispatched && leaseSequence === sequence) {
                        nextStartAt = now;
                    }
                    if (recovery) {
                        probing = false;
                    }
                    if (success && leaseVersion === version) {
                        retryAt = 0;
                        failures = 0;
                    }
                    drain();
                },
            });
        }
        if (!pending.length) {
            return;
        }
        const deadline = Math.min(...pending.map(entry => entry.deadlineAt));
        const readyAt = active >= 2 || probing ? deadline : Math.min(deadline, Math.max(nextStartAt, retryAt));
        timer = setTimeout(drain, Math.max(1, readyAt - now));
    }

    return {
        acquire(signal: AbortSignal, deadlineAt: number): Promise<GoogleHttpLease> {
            if (signal.aborted) {
                return Promise.reject(abortErrorFromSignal(signal));
            }
            return new Promise((resolve, reject) => {
                const onAbort = () => {
                    const idx = pending.indexOf(entry);
                    if (idx >= 0) {
                        pending.splice(idx, 1);
                    }
                    entry.cleanup();
                    reject(abortErrorFromSignal(signal));
                    drain();
                };
                const entry: WaitingRequest = {
                    signal,
                    deadlineAt,
                    resolve,
                    reject,
                    cleanup: () => signal.removeEventListener('abort', onAbort),
                };
                signal.addEventListener('abort', onAbort, { once: true });
                pending.push(entry);
                drain();
            });
        },
        pause(error: object): void {
            const retryAfterMs = (error as { retryAfterMs?: unknown }).retryAfterMs;
            const delay = typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs) && retryAfterMs > 0
                ? retryAfterMs
                : Math.min(60_000, 1000 * 2 ** Math.min(failures, 6));
            failures += 1;
            version += 1;
            retryAt = Math.max(retryAt, Date.now() + delay);
            drain();
        },
    };
}

const googleRequestGate = createGoogleRequestGate();

type EndpointHealth = {
    retryAt: number;
    failures: number;
    version: number;
    statusCode?: number;
    probing: boolean;
    active: number;
    observations: number;
    lastAttemptAt: number;
    performance?: FreeProviderPerformance;
};

const endpointHealth = new Map<string, EndpointHealth>();
let googleSelectionSequence = 0;

type GoogleProvider = {
    name: string;
    endpoint: string;
    baseWeight: number;
    translate: (deadlineAt: number) => Promise<string[]>;
};

function getEndpointHealth(endpoint: string): EndpointHealth {
    let state = endpointHealth.get(endpoint);
    if (!state) {
        state = { retryAt: 0, failures: 0, version: 0, probing: false, active: 0, observations: 0, lastAttemptAt: 0 };
        endpointHealth.set(endpoint, state);
    }
    return state;
}

function prioritizeGoogleProviders(providers: readonly GoogleProvider[], explore: boolean): GoogleProvider[] {
    const now = Date.now();
    const eligible = providers.filter(provider => {
        const state = getEndpointHealth(provider.endpoint);
        return state.retryAt <= now && !state.probing;
    });
    const scores = new Map(
        providers.map(provider => {
            const state = getEndpointHealth(provider.endpoint);
            return [
                provider.endpoint,
                getDynamicFreeProviderWeight(provider.baseWeight, state.performance, now) / (1 + state.active),
            ];
        }),
    );
    const recovery = eligible.find(provider => getEndpointHealth(provider.endpoint).retryAt > 0);
    const exploratory = explore
        ? [...eligible].sort((left, right) => {
            const a = getEndpointHealth(left.endpoint);
            const b = getEndpointHealth(right.endpoint);
            return a.observations - b.observations || a.lastAttemptAt - b.lastAttemptAt;
        })[0]
        : undefined;
    const probe = recovery ?? exploratory;
    const ranked = [...providers].sort((left, right) => {
        const a = getEndpointHealth(left.endpoint);
        const b = getEndpointHealth(right.endpoint);
        const unavailableA = a.retryAt > now || a.probing;
        const unavailableB = b.retryAt > now || b.probing;
        return Number(unavailableA) - Number(unavailableB) || scores.get(right.endpoint)! - scores.get(left.endpoint)!;
    });
    return probe ? [probe, ...ranked.filter(provider => provider !== probe)] : ranked;
}

function createGoogleBatchRequest(texts: readonly string[], fromLang: string, toLang: string): string {
    return JSON.stringify([
        texts.map((text, index) => [
            GOOGLE_TRANSLATE_RPC_ID,
            JSON.stringify([[text, fromLang, toLang, true], [null]]),
            null,
            String(index),
        ]),
    ]);
}

function googleLanguage(code: string): string {
    const normalized = normalizeChineseLanguageCode(code);
    const aliases: Record<string, string> = { 'zh-Hans': 'zh-CN', 'zh-Hant': 'zh-TW', nb: 'no', fil: 'tl' };
    return Object.hasOwn(aliases, normalized) ? aliases[normalized]! : normalized;
}

function escapeGoogleText(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function decodeGoogleText(text: string): string {
    const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
    return text.replace(/&(#x[0-9a-f]+|#[0-9]+|amp|lt|gt|quot|apos|nbsp);/gi, (entity, code: string) => {
        if (!code.startsWith('#')) {
            return entities[code.toLowerCase()]!;
        }
        const value = code[1]?.toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
        return value > 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff)
            ? String.fromCodePoint(value)
            : entity;
    });
}

function requireGoogleTexts(value: unknown, expectedLength: number): string[] {
    if (
        !Array.isArray(value)
        || value.length !== expectedLength
        || value.some(text => typeof text !== 'string' || !hasTranslationContent(text))
    ) {
        throw new Error('返回格式或译文数量异常');
    }
    return value as string[];
}

function getArrayItem(value: unknown, index: number): unknown {
    return Array.isArray(value) ? value[index] : undefined;
}

function joinTranslationSegments(value: unknown): string | null {
    if (!Array.isArray(value) || Array.from(value).some(segment => !Array.isArray(segment) || typeof segment[0] !== 'string')) {
        return null;
    }
    const translatedText = value.map(segment => segment[0]).join('');
    return translatedText.length > 0 ? translatedText : null;
}

function getGoogleBatchSegments(payload: unknown): unknown {
    const translationGroups = getArrayItem(payload, 1);
    const firstGroup = getArrayItem(translationGroups, 0);
    const firstTranslation = getArrayItem(firstGroup, 0);
    return getArrayItem(firstTranslation, 5);
}

export function parseGoogleBatchResponse(responseBody: string): string {
    const lines = responseBody.replace(/^\)\]\}'(?:\r?\n)?/, '').split(/\r?\n/);
    for (const line of lines) {
        const trimmedLine = line.trim();
        if (!trimmedLine.startsWith('[')) {
            continue;
        }
        let records: unknown;
        try {
            records = JSON.parse(trimmedLine);
        } catch {
            continue;
        }
        if (!Array.isArray(records)) {
            continue;
        }
        for (const record of records) {
            if (
                !Array.isArray(record)
                || record[0] !== 'wrb.fr'
                || record[1] !== GOOGLE_TRANSLATE_RPC_ID
                || typeof record[2] !== 'string'
            ) {
                continue;
            }
            let payload: unknown;
            try {
                payload = JSON.parse(record[2]);
            } catch {
                continue;
            }
            const translatedText = joinTranslationSegments(getGoogleBatchSegments(payload));
            if (translatedText !== null) {
                return translatedText;
            }
        }
    }
    throw new Error('返回格式异常');
}

function getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function createGoogleParseError(error: unknown, responseBody: string): Error {
    const message = getErrorMessage(error);
    return isGoogleHtmlResponse(responseBody)
        ? new Error(`${message}（${GOOGLE_CAPTCHA_HINT}）`)
        : new Error(message);
}

async function fetchGoogleResponse(
    url: FetchInput,
    init: FetchInit,
    deadlineAt: number,
    callerSignal: AbortSignal,
    attemptTimeoutMs = GOOGLE_TRANSLATE_ATTEMPT_TIMEOUT_MS,
): Promise<{ responseBody: string }> {
    let lease = await googleRequestGate.acquire(callerSignal, deadlineAt);
    while (!lease.isCurrent()) {
        lease.finish(false, false);
        lease = await googleRequestGate.acquire(callerSignal, deadlineAt);
    }
    if (callerSignal.aborted) {
        lease.finish(false, false);
        throw abortErrorFromSignal(callerSignal);
    }
    const remainingTime = deadlineAt - Date.now();
    if (remainingTime <= 0) {
        lease.finish(false, false);
        throw googleRequestDeadlineError();
    }
    const timeoutMs = Math.min(attemptTimeoutMs, remainingTime);
    const abortContext = createRuntimeAbortContext(timeoutMs, callerSignal);
    let success = false;

    try {
        let response: Response;
        try {
            response = await runtimeFetch(url, { ...init, signal: abortContext.signal });
        } catch {
            if (callerSignal.aborted) {
                throw abortErrorFromSignal(callerSignal);
            }
            if (abortContext.didTimeout()) {
                throw new Error(`请求超时（${timeoutMs / 1000} 秒）`);
            }
            throw new Error('网络请求失败');
        }

        const statusError = !response.ok ? createHttpStatusError(response) : undefined;
        if (response.status === 429) {
            googleRequestGate.pause(statusError!);
            cancelUnreadResponseBody(response);
            statusError!.message = `${statusError!.message}（${GOOGLE_CAPTCHA_HINT}）`;
            throw statusError;
        }
        let responseBody = '';
        let errorMarkers: GoogleErrorMarkers | undefined;
        try {
            if (response.ok) {
                responseBody = await response.text();
            } else {
                errorMarkers = await inspectGoogleErrorBody(response);
            }
        } catch {
            if (callerSignal.aborted) {
                throw abortErrorFromSignal(callerSignal);
            }
            if (abortContext.didTimeout()) {
                throw new Error(`请求超时（${timeoutMs / 1000} 秒）`);
            }
            throw new Error('响应读取失败');
        }
        if (callerSignal.aborted) {
            throw abortErrorFromSignal(callerSignal);
        }
        if (abortContext.didTimeout()) {
            throw new Error(`请求超时（${timeoutMs / 1000} 秒）`);
        }
        if (!response.ok) {
            if (response.status === 400 && errorMarkers?.xsrf) {
                Object.assign(statusError!, { googleXsrfRejected: true });
            }
            if (errorMarkers?.html) {
                statusError!.message = `${statusError!.message}（${GOOGLE_CAPTCHA_HINT}）`;
            }
            throw statusError;
        }
        success = true;
        return { responseBody };
    } finally {
        abortContext.cleanup();
        lease.finish(success);
    }
}

async function translateGoogleBatch(
    endpoint: string,
    texts: readonly string[],
    fromLang: string,
    toLang: string,
    deadlineAt: number,
    callerSignal: AbortSignal,
): Promise<string[]> {
    const { responseBody } = await fetchGoogleResponse(
        endpoint,
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
            body: new URLSearchParams({ 'f.req': createGoogleBatchRequest(texts, fromLang, toLang) }).toString(),
        },
        deadlineAt,
        callerSignal,
    );
    try {
        const translations = new Array<string>(texts.length);
        const seen = new Set<number>();
        for (const line of responseBody.replace(/^\)\]\}'(?:\r?\n)?/, '').split(/\r?\n/)) {
            if (!line.trim().startsWith('[')) {
                continue;
            }
            let records: unknown;
            try {
                records = JSON.parse(line);
            } catch {
                continue;
            }
            if (!Array.isArray(records)) {
                continue;
            }
            for (const record of records) {
                if (!Array.isArray(record) || record[0] !== 'wrb.fr' || record[1] !== GOOGLE_TRANSLATE_RPC_ID) {
                    continue;
                }
                const id = typeof record[6] === 'string' && /^(0|[1-9][0-9]*)$/.test(record[6]) ? Number(record[6]) : -1;
                if (id < 0 || id >= texts.length || seen.has(id)) {
                    throw new Error('返回槽位编号异常');
                }
                translations[id] = parseGoogleBatchResponse(JSON.stringify([record]));
                seen.add(id);
            }
        }
        if (seen.size !== texts.length) {
            throw new Error('返回译文数量异常');
        }
        return requireGoogleTexts(translations, texts.length);
    } catch (error) {
        throw createGoogleParseError(error, responseBody);
    }
}

async function translateGoogleHtml(
    texts: readonly string[],
    fromLang: string,
    toLang: string,
    deadlineAt: number,
    signal: AbortSignal,
): Promise<string[]> {
    const documents = texts.map(text => `<pre>${escapeGoogleText(text)}</pre>`);
    const { responseBody } = await fetchGoogleResponse(
        GOOGLE_TRANSLATE_HTML_URL,
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/json+protobuf', 'X-Goog-API-Key': GOOGLE_BROWSER_PUBLIC_KEY },
            body: JSON.stringify([[documents, fromLang, toLang], 'wt_lib']),
        },
        deadlineAt,
        signal,
        GOOGLE_TRANSLATE_ATTEMPT_TIMEOUT_MS,
    );
    try {
        const translations = requireGoogleTexts(getArrayItem(JSON.parse(responseBody), 0), documents.length);
        return requireGoogleTexts(
            translations.map(text => decodeGoogleText(text.replace(/^<pre(?:\s[^>]*)?>([\s\S]*)<\/pre>$/i, '$1'))),
            texts.length,
        );
    } catch {
        throw createGoogleParseError(new Error('返回格式或译文数量异常'), responseBody);
    }
}

async function translateGoogleList(
    texts: readonly string[],
    fromLang: string,
    toLang: string,
    deadlineAt: number,
    signal: AbortSignal,
): Promise<string[]> {
    const url = new URL(GOOGLE_TRANSLATE_LIST_URL);
    url.search = new URLSearchParams({ client: 'gtx', sl: fromLang, tl: toLang, dt: 't' }).toString();
    const body = new URLSearchParams();
    for (const text of texts) {
        body.append('q', text);
    }
    const { responseBody } = await fetchGoogleResponse(
        url,
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
            body: body.toString(),
        },
        deadlineAt,
        signal,
    );
    try {
        const result: unknown = JSON.parse(responseBody);
        return requireGoogleTexts(
            Array.isArray(result) ? result.map(item => (Array.isArray(item) ? item[0] : item)) : result,
            texts.length,
        );
    } catch {
        throw createGoogleParseError(new Error('返回格式或译文数量异常'), responseBody);
    }
}

async function executeGoogleTexts(
    texts: readonly string[],
    fromLang: string,
    toLang: string,
    signal: AbortSignal,
    deadline = Date.now() + GOOGLE_TRANSLATE_TOTAL_TIMEOUT_MS,
): Promise<string[]> {
    const providers: GoogleProvider[] = [
        {
            name: '浏览器批量接口',
            endpoint: GOOGLE_TRANSLATE_HTML_URL,
            baseWeight: 1.2,
            translate: timeout => translateGoogleHtml(texts, fromLang, toLang, timeout, signal),
        },
        {
            name: '网页批量接口',
            endpoint: GOOGLE_TRANSLATE_LIST_URL,
            baseWeight: 1,
            translate: timeout => translateGoogleList(texts, fromLang, toLang, timeout, signal),
        },
        ...GOOGLE_TRANSLATE_BATCH_URLS.map((endpoint, index) => ({
            name: index === 0 ? '主网页 RPC' : '备用网页 RPC',
            endpoint,
            baseWeight: index === 0 ? 0.8 : 0.7,
            translate: (timeout: number) => translateGoogleBatch(endpoint, texts, fromLang, toLang, timeout, signal),
        })),
    ];
    const failures: string[] = [];
    const failureStatuses: Array<number | undefined> = [];
    const ranked = prioritizeGoogleProviders(providers, ++googleSelectionSequence % GOOGLE_EXPLORATION_INTERVAL === 0);
    for (let index = 0; index < ranked.length; index++) {
        const provider = ranked[index]!;
        if (signal.aborted) {
            throw abortErrorFromSignal(signal);
        }
        const health = getEndpointHealth(provider.endpoint);
        if (health.retryAt > Date.now() || health.probing) {
            failures.push(`${provider.name}: 入口暂时冷却`);
            failureStatuses.push(health.statusCode);
            continue;
        }
        const remainingTime = deadline - Date.now();
        if (remainingTime <= 0) {
            break;
        }
        const version = health.version;
        const recovering = health.retryAt > 0;
        if (recovering) {
            health.probing = true;
        }
        const startedAt = Date.now();
        health.lastAttemptAt = startedAt;
        health.active += 1;
        try {
            const result = await provider.translate(deadline);
            if (signal.aborted) {
                throw abortErrorFromSignal(signal);
            }
            if (Date.now() >= deadline) {
                throw googleRequestDeadlineError();
            }
            if (health.version === version) {
                health.performance = observeFreeProviderPerformance(
                    health.performance,
                    true,
                    Date.now() - startedAt,
                    Date.now(),
                );
                health.observations += 1;
                health.retryAt = 0;
                health.failures = 0;
                health.statusCode = undefined;
            }
            return result;
        } catch (error) {
            if (signal.aborted) {
                throw abortErrorFromSignal(signal);
            }
            if ((error as { googleQueueError?: boolean }).googleQueueError) {
                throw error;
            }
            const statusCode = (error as { statusCode?: number }).statusCode;
            const xsrfRejected = (error as { googleXsrfRejected?: boolean }).googleXsrfRejected;
            if (statusCode === 429) {
                index -= 1;
                continue;
            }
            if (xsrfRejected || ![400, 413, 415, 422].includes(statusCode ?? 0)) {
                const failureCount = health.failures + 1;
                const blocked = xsrfRejected || statusCode === 403;
                const cooldown = blocked
                    ? GOOGLE_BLOCKED_COOLDOWN_MS
                    : Math.min(GOOGLE_BLOCKED_COOLDOWN_MS, GOOGLE_FAILURE_COOLDOWN_MS * 2 ** Math.min(failureCount - 1, 4));
                health.performance = observeFreeProviderPerformance(
                    health.performance,
                    false,
                    Date.now() - startedAt,
                    Date.now(),
                );
                health.observations += 1;
                health.retryAt = Date.now() + cooldown;
                health.failures = failureCount;
                health.version += 1;
                health.statusCode = statusCode;
            }
            failures.push(`${provider.name}: ${getErrorMessage(error)}`);
            failureStatuses.push(statusCode);
        } finally {
            health.active -= 1;
            if (recovering) {
                health.probing = false;
            }
        }
    }
    const summary = failures.length > 0 ? failures.join('；') : '总请求时间已耗尽';
    const aggregate = new Error(`谷歌翻译所有匿名接口均失败：${summary}`);
    const firstStatus = failureStatuses[0];
    const requestErrors = new Set([400, 404, 413, 415, 422]);
    if (
        firstStatus !== undefined
        && failureStatuses.every(
            status => status === firstStatus || (requestErrors.has(firstStatus) && status !== undefined && requestErrors.has(status)),
        )
    ) {
        Object.assign(aggregate, { statusCode: firstStatus });
    }
    throw aggregate;
}

export async function translateGoogle(request: FreeProviderRequest): Promise<string> {
    if (request.signal?.aborted) {
        throw abortErrorFromSignal(request.signal);
    }
    if (typeof request.text !== 'string') {
        throw Object.assign(new Error('谷歌翻译仅支持文本输入'), { statusCode: 400, freeFailure: 'request' });
    }
    if (!hasTranslationContent(request.text)) {
        return request.text;
    }
    const controller = new AbortController();
    const onAbort = () => controller.abort(request.signal?.reason);
    const timeoutMs = typeof request.timeoutMs === 'number' && Number.isFinite(request.timeoutMs)
        ? Math.min(GOOGLE_TRANSLATE_TOTAL_TIMEOUT_MS, Math.max(100, request.timeoutMs))
        : GOOGLE_TRANSLATE_TOTAL_TIMEOUT_MS;
    const deadlineAt = Date.now() + timeoutMs;
    const timer = setTimeout(() => controller.abort(new Error('谷歌翻译请求超时：总请求时间已耗尽')), timeoutMs);
    if (request.signal?.aborted) {
        onAbort();
    } else {
        request.signal?.addEventListener('abort', onAbort, { once: true });
    }
    try {
        const transport = executeGoogleTexts(
            [request.text],
            googleLanguage(request.from || 'auto'),
            googleLanguage(request.to || 'zh-Hans'),
            controller.signal,
            deadlineAt,
        );
        request.lease?.holdUntil(transport);
        const results = await transport;
        return results[0]!;
    } catch (error) {
        controller.abort(error);
        throw error;
    } finally {
        clearTimeout(timer);
        request.signal?.removeEventListener('abort', onAbort);
    }
}

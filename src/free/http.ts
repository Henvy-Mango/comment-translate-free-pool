export type FetchInput = Parameters<typeof fetch>[0];
export type FetchInit = Parameters<typeof fetch>[1];
export type RuntimeFetch = (input: FetchInput, init?: FetchInit) => Promise<Response>;

export interface RuntimeAbortContext {
    readonly signal: AbortSignal;
    readonly didTimeout: () => boolean;
    readonly cleanup: () => void;
}

const nativeFetch: RuntimeFetch = (input, init) => globalThis.fetch(input, init);
let activeFetch: RuntimeFetch = nativeFetch;

export function setRuntimeFetch(nextFetch?: RuntimeFetch): void {
    activeFetch = nextFetch || nativeFetch;
}

export function runtimeFetch(input: FetchInput, init?: FetchInit): Promise<Response> {
    return activeFetch(input, init);
}

export function abortErrorFromSignal(signal?: AbortSignal): Error {
    if (signal?.reason instanceof Error) {
        return signal.reason;
    }
    const err = new Error('The request was aborted.');
    err.name = 'AbortError';
    return err;
}

export function createRuntimeAbortContext(
    timeoutMs: number,
    callerSignal?: AbortSignal,
): RuntimeAbortContext {
    const controller = new AbortController();
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
        clearTimeout(timer);
        callerSignal?.removeEventListener('abort', onCallerAbort);
    };
    const onCallerAbort = () => {
        cleanup();
        controller.abort(callerSignal?.reason);
    };
    if (callerSignal?.aborted) {
        onCallerAbort();
    } else {
        callerSignal?.addEventListener('abort', onCallerAbort, { once: true });
        timer = setTimeout(() => {
            cleanup();
            timedOut = true;
            controller.abort();
        }, timeoutMs);
    }
    return {
        signal: controller.signal,
        didTimeout: () => timedOut,
        cleanup,
    };
}

export function cancelUnreadResponseBody(response: Partial<Pick<Response, 'body' | 'bodyUsed'>>): void {
    if (response.bodyUsed) {
        return;
    }
    try {
        void response.body?.cancel().catch(() => undefined);
    } catch {
        // Ignore synchronous transport errors on stream cleanup.
    }
}

export function cancelResponseReader(reader: Pick<ReadableStreamDefaultReader, 'cancel' | 'releaseLock'>): void {
    try {
        void reader.cancel().catch(() => undefined);
    } catch {
        // Ignore synchronous transport errors on stream cleanup.
    } finally {
        try {
            reader.releaseLock();
        } catch {
            // Ignore lock cleanup errors.
        }
    }
}

const MAX_PROVIDER_CODE_LENGTH = 16;
const MAX_RETRY_AFTER_MS = 7 * 86_400_000;

export function readRetryAfterMs(headers: Pick<Headers, 'get'>, now = Date.now()): number | undefined {
    const milliseconds = headers.get('retry-after-ms')?.trim() ?? '';
    if (/^\d+(?:\.\d+)?$/u.test(milliseconds) && Number.isFinite(Number(milliseconds))) {
        return Math.min(Number(milliseconds), MAX_RETRY_AFTER_MS);
    }
    const value = headers.get('retry-after')?.trim() ?? '';
    const duration = /^\d+(?:\.\d+)?$/u.test(value)
        ? Number(value) * 1000
        : /[A-Za-z]{3}/u.test(value)
            ? Math.max(0, Date.parse(value) - now)
            : NaN;
    return Number.isFinite(duration) ? Math.min(duration, MAX_RETRY_AFTER_MS) : undefined;
}

type HttpStatus = Pick<Response, 'status' | 'statusText'> & { headers?: Pick<Headers, 'get'> };
type JsonResponse = Pick<Response, 'json'>;

export function createHttpStatusError(response: HttpStatus, label = '请求失败'): Error {
    const retryAfterMs = response.headers ? readRetryAfterMs(response.headers) : undefined;
    const freeFailure = response.status === 429
        ? 'rate-limit'
        : response.status === 402 || response.status === 456
            ? 'quota'
            : response.status === 401 || response.status === 403 || response.status === 404 || response.status === 410
                ? 'blocked'
                : response.status >= 400 && response.status < 500 && response.status !== 408
                    ? 'request'
                    : 'unavailable';
    const kind = freeFailure === 'rate-limit' ? 'rate-limit' : 'provider';
    return Object.assign(new Error(`${label}: ${response.status}`), {
        statusCode: response.status,
        freeFailure,
        kind,
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    });
}

export function getSafeProviderErrorCode(value: unknown): string | undefined {
    if (typeof value !== 'string' && typeof value !== 'number') {
        return undefined;
    }
    const code = String(value).trim();
    if (code.length === 0 || code.length > MAX_PROVIDER_CODE_LENGTH || !/^\d+$/.test(code)) {
        return undefined;
    }
    return code;
}

export function createProviderCodeError(label: string, value: unknown): Error {
    const code = getSafeProviderErrorCode(value);
    return new Error(code ? `${label}（错误码 ${code}）` : label);
}

export async function readJsonResponse<T = unknown>(
    response: JsonResponse,
    label = '返回的不是有效 JSON',
    signal?: AbortSignal,
): Promise<T> {
    try {
        return await response.json() as T;
    } catch {
        if (signal?.aborted) {
            throw abortErrorFromSignal(signal);
        }
        throw new Error(label);
    }
}

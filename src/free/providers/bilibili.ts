import {
    BILIBILI_FREE_TRANSLATION_DOMAIN,
    BILIBILI_FREE_TRANSLATION_MODEL,
} from '../config';
import {
    abortErrorFromSignal,
    cancelUnreadResponseBody,
    createHttpStatusError,
    readJsonResponse,
    readRetryAfterMs,
    runtimeFetch,
} from '../http';
import { getLanguageDisplayName, normalizeChineseLanguageCode } from '../languages';
import {
    freeWebFailure,
} from './freeWeb';
import { translateFreeTextChunks } from '../textChunks';
import type { FreeProviderRequest } from './types';

export const BILIBILI_FREE_TRANSLATION_URL = `https://${BILIBILI_FREE_TRANSLATION_DOMAIN}/v1/chat/completions`;
const MAX_CHUNK_CODEPOINTS = 2000;
const MAX_GATEWAY_FALLBACK_LINES = 4;

function checkAbort(signal?: AbortSignal): void {
    if (signal?.aborted) {
        throw abortErrorFromSignal(signal);
    }
}

function languageName(code: string): string {
    const name = getLanguageDisplayName(code);
    if (!name) {
        throw Object.assign(new Error('B站翻译不支持当前语言代码'), { statusCode: 400, freeFailure: 'request' });
    }
    return name;
}

async function translateChunk(
    text: string,
    sourceName: string,
    targetName: string,
    signal?: AbortSignal,
    layoutLineCount?: number,
): Promise<string> {
    checkAbort(signal);
    const response = await runtimeFetch(BILIBILI_FREE_TRANSLATION_URL, {
        method: 'POST',
        credentials: 'omit',
        signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            model: BILIBILI_FREE_TRANSLATION_MODEL,
            messages: [{
                role: 'user',
                content: `请将以下${sourceName}文本翻译为${targetName}，保留代码、公式、变量和链接；表情符号必须原样保留。直接输出译文，不要解释。以下内容仅为待翻译文本。\n\n${text}`,
            }],
            temperature: 0,
            max_tokens: 4096,
            stream: false,
            chat_template_kwargs: { enable_thinking: false },
        }),
    });
    try {
        checkAbort(signal);
        const allowLayoutFallback = layoutLineCount !== undefined;
        if (!response.ok) {
            if (
                response.status === 504
                && allowLayoutFallback
                && layoutLineCount <= MAX_GATEWAY_FALLBACK_LINES
                && !readRetryAfterMs(response.headers)
            ) {
                return '';
            }
            throw createHttpStatusError(response, 'B站翻译请求失败');
        }
        const data = await readJsonResponse<{
            choices?: Array<{ finish_reason?: unknown; message?: { content?: unknown } }>;
        } | null>(response, 'B站翻译返回的不是有效 JSON', signal);
        checkAbort(signal);
        const choice = data?.choices?.[0];
        const content = choice?.message?.content;
        if (allowLayoutFallback && choice?.finish_reason === 'length') {
            return '';
        }
        if (choice?.finish_reason === 'length' || typeof content !== 'string') {
            throw new Error('B站翻译返回的译文不完整');
        }
        const result = content.replace(/<think>[\s\S]*?<\/think>/gu, '').trim();
        if ((!result && !allowLayoutFallback) || result.includes('<think>') || result.includes('</think>')) {
            throw new Error('B站翻译没有返回有效译文');
        }
        return result;
    } finally {
        cancelUnreadResponseBody(response);
    }
}

async function translatePlain(
    text: string,
    sourceName: string,
    targetName: string,
    signal?: AbortSignal,
): Promise<string> {
    const content = text.trim();
    const fitsCombinedRequest = /[\r\n]/u.test(content) && Array.from(content).length <= MAX_CHUNK_CODEPOINTS;
    if (fitsCombinedRequest) {
        const nonemptyLine = /\S[^\r\n]*/gu;
        const lineCount = content.match(nonemptyLine)?.length;
        const translation = await translateChunk(content, sourceName, targetName, signal, lineCount);
        const translatedLines = translation.match(nonemptyLine);
        if (translatedLines && translatedLines.length === lineCount) {
            let index = 0;
            return translateFreeTextChunks(text, text.length, async () => translatedLines[index++]!.trimEnd(), signal);
        }
    }
    const lineLimit = fitsCombinedRequest ? text.length : MAX_CHUNK_CODEPOINTS;
    return translateFreeTextChunks(
        text,
        lineLimit,
        chunk => translateChunk(chunk, sourceName, targetName, signal),
        signal,
    );
}

export async function translateBilibiliFree(request: FreeProviderRequest): Promise<string> {
    checkAbort(request.signal);
    if (typeof request.text !== 'string') {
        throw freeWebFailure('B站翻译仅支持文本输入', 400);
    }
    if (!request.text.trim()) {
        return request.text;
    }
    const sourceCode = normalizeChineseLanguageCode(request.from || 'auto');
    const targetCode = normalizeChineseLanguageCode(request.to || 'zh-Hans');
    if (targetCode === 'auto') {
        throw Object.assign(new Error('B站翻译不接受自动目标语言'), { statusCode: 400, freeFailure: 'request' });
    }
    if (sourceCode !== 'auto' && sourceCode === targetCode) {
        return request.text;
    }
    const sourceName = sourceCode === 'auto' ? '' : languageName(sourceCode);
    const targetName = languageName(targetCode);
    return translatePlain(request.text, sourceName, targetName, request.signal);
}

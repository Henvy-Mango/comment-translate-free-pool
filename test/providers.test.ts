import test from 'node:test';
import assert from 'node:assert/strict';
import { aesEcbEncryptUtf8Base64 } from '../src/free/crypto';
import { setRuntimeFetch, type FetchInit, type FetchInput } from '../src/free/http';
import { FREE_PROVIDER_TRANSLATORS } from '../src/free/providers';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json', ...headers },
    });
}

function urlOf(input: FetchInput): string {
    if (typeof input === 'string') {
        return input;
    }
    if (input instanceof URL) {
        return input.toString();
    }
    return input.url;
}

test('microsoft provider escapes/decodes HTML entities and calls Edge endpoint', async () => {
    let seenBody = '';
    setRuntimeFetch(async (input, init) => {
        assert.ok(urlOf(input).startsWith('https://edge.microsoft.com/translate/translatetext'));
        seenBody = String(init?.body ?? '');
        return jsonResponse([{ translations: [{ text: '你好 &lt;b&gt;世界&lt;/b&gt;' }] }]);
    });
    try {
        const out = await FREE_PROVIDER_TRANSLATORS.microsoft({
            text: 'Hello <b>world</b>',
            from: 'en',
            to: 'zh-CN',
        });
        assert.equal(seenBody, JSON.stringify(['Hello &lt;b&gt;world&lt;/b&gt;']));
        assert.equal(out, '你好 <b>世界</b>');
    } finally {
        setRuntimeFetch(undefined);
    }
});

test('bilibiliFree disables thinking and strips completed <think> blocks', async () => {
    let seenPayload: Record<string, unknown> | undefined;
    setRuntimeFetch(async (input, init) => {
        assert.equal(urlOf(input), 'https://index-translate.bilibili.com/v1/chat/completions');
        seenPayload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return jsonResponse({
            choices: [{ finish_reason: 'stop', message: { content: '<think>reasoning</think>\n你好世界' } }],
        });
    });
    try {
        const out = await FREE_PROVIDER_TRANSLATORS.bilibiliFree({
            text: 'Hello world',
            from: 'en',
            to: 'zh-Hans',
        });
        assert.equal(seenPayload?.model, 'Index-Translate-35B-A3B');
        assert.deepEqual(seenPayload?.chat_template_kwargs, { enable_thinking: false });
        assert.equal(out, '你好世界');
    } finally {
        setRuntimeFetch(undefined);
    }
});

test('transmart, volcengineFree, and yandexFree handle protocols and zh-Hant restrictions', async () => {
    setRuntimeFetch(async (input, init) => {
        const url = urlOf(input);
        if (url === 'https://transmart.qq.com/api/imt') {
            const req = JSON.parse(String(init?.body ?? '{}')) as { target?: { lang?: string } };
            assert.equal(req.target?.lang, 'zh-tw');
            return jsonResponse({ header: { ret_code: 'succ' }, auto_translation: ['你好繁體'] });
        }
        if (url === 'https://translate.volcengine.com/crx/translate/v1/') {
            return jsonResponse({ base_resp: { status_code: 0 }, translation: '火山译文' });
        }
        if (url.startsWith('https://translate.yandex.net/api/v1/tr.json/translate')) {
            return jsonResponse({ code: 200, text: ['Яндекс перевод'] });
        }
        throw new Error(`Unexpected URL: ${url}`);
    });
    try {
        assert.equal(
            await FREE_PROVIDER_TRANSLATORS.transmart({ text: 'Hello', from: 'en', to: 'zh-TW' }),
            '你好繁體',
        );
        assert.equal(
            await FREE_PROVIDER_TRANSLATORS.volcengineFree({ text: 'Hello', from: 'en', to: 'zh-CN' }),
            '火山译文',
        );
        assert.equal(
            await FREE_PROVIDER_TRANSLATORS.yandexFree({ text: 'Hello', from: 'en', to: 'ru' }),
            'Яндекс перевод',
        );
        await assert.rejects(
            FREE_PROVIDER_TRANSLATORS.yandexFree({ text: 'Hello', from: 'en', to: 'zh-TW' }),
            (err: { statusCode?: number; freeFailure?: string }) => err.statusCode === 400 && err.freeFailure === 'request',
        );
    } finally {
        setRuntimeFetch(undefined);
    }
});

test('doubaoWeb bootstraps guest visitor and parses SSE translation stream', async () => {
    let sawCookieHeader = '';
    setRuntimeFetch(async (input, init) => {
        const url = urlOf(input);
        if (url === 'https://www.doubao.com/') {
            return new Response('<html><script>{"web_id":"7345678901234567890"}</script></html>', {
                status: 200,
                headers: {
                    'Content-Type': 'text/html',
                    'set-cookie': 'ttwid=guest-ttwid-123; Path=/; HttpOnly',
                },
            });
        }
        if (url.startsWith('https://www.doubao.com/samantha/plugin/stream_article_translate')) {
            const headers = new Headers(init?.headers as Record<string, string>);
            sawCookieHeader = headers.get('Cookie') ?? '';
            assert.equal(headers.get('Origin'), 'https://www.doubao.com');
            const sse = [
                'event: json\ndata: {"code":0,"data":{"items":[{"index":0,"res":"豆包译文"}]}}\n\n',
                'event: done\ndata: \n\n',
            ].join('');
            return new Response(sse, {
                status: 200,
                headers: { 'Content-Type': 'text/event-stream' },
            });
        }
        throw new Error(`Unexpected URL: ${url}`);
    });
    try {
        const out = await FREE_PROVIDER_TRANSLATORS.doubaoWeb({
            text: 'Hello world',
            from: 'en',
            to: 'zh-CN',
        });
        assert.equal(sawCookieHeader, 'ttwid=guest-ttwid-123');
        assert.equal(out, '豆包译文');
    } finally {
        setRuntimeFetch(undefined);
    }
});

test('google provider uses translateHtml and falls back to translate_a/t & batchexecute', async () => {
    let mode: 'html' | 'list' | 'batch' = 'html';
    setRuntimeFetch(async (input, init) => {
        const url = urlOf(input);
        if (url.startsWith('https://translate-pa.googleapis.com/v1/translateHtml')) {
            if (mode === 'html') {
                return jsonResponse([['<pre>谷歌HTML译文</pre>']]);
            }
            return new Response('<html>CAPTCHA</html>', { status: 403 });
        }
        if (url.startsWith('https://translate.googleapis.com/translate_a/t')) {
            if (mode === 'list') {
                return jsonResponse([['谷歌List译文', 'en']]);
            }
            return new Response('error', { status: 500 });
        }
        if (url.includes('batchexecute')) {
            assert.ok(String(init?.body ?? '').includes('MkEWBc'));
            const inner = JSON.stringify([null, [[[null, null, null, null, null, [['谷歌RPC译文']]]]]]);
            const rpc = `)]}'\n\n${JSON.stringify([['wrb.fr', 'MkEWBc', inner, null, null, null, '0']])}`;
            return new Response(rpc, { status: 200 });
        }
        throw new Error(`Unexpected URL: ${url}`);
    });
    try {
        assert.equal(
            await FREE_PROVIDER_TRANSLATORS.google({ text: 'Hello', from: 'en', to: 'zh-CN' }),
            '谷歌HTML译文',
        );
        mode = 'list';
        assert.equal(
            await FREE_PROVIDER_TRANSLATORS.google({ text: 'Hello', from: 'auto', to: 'zh-CN' }),
            '谷歌List译文',
        );
        mode = 'batch';
        assert.equal(
            await FREE_PROVIDER_TRANSLATORS.google({ text: 'Hello', from: 'en', to: 'zh-CN' }),
            '谷歌RPC译文',
        );
    } finally {
        setRuntimeFetch(undefined);
    }
});

test('youdaoFree, icibaFree, and myMemory handle signatures, AES decryption, and quota errors', async () => {
    setRuntimeFetch(async (input, init) => {
        const url = urlOf(input);
        if (url.startsWith('https://dict.youdao.com/jsonapi_s')) {
            const parsed = new URL(url);
            assert.ok(parsed.searchParams.get('sign'));
            return jsonResponse({ fanyi: { tran: '有道译文', type: 'EN2zh-CHS' } });
        }
        if (url.startsWith('https://ifanyi.iciba.com/index.php')) {
            const params = new URLSearchParams(String(init?.body ?? ''));
            assert.ok(params.get('sign'));
            const encrypted = aesEcbEncryptUtf8Base64(
                JSON.stringify({ err_no: 0, out: '词霸译文' }),
                'aahc3TfyfCEmER33',
            );
            return jsonResponse({ content: encrypted });
        }
        if (url.startsWith('https://api.mymemory.translated.net/get')) {
            const parsed = new URL(url);
            if (parsed.searchParams.get('q') === 'quota-test') {
                return jsonResponse({ quotaFinished: true, responseStatus: 429 });
            }
            assert.equal(parsed.searchParams.get('de'), 'dev@example.com');
            return jsonResponse({ responseStatus: 200, responseData: { translatedText: '记忆译文' } });
        }
        throw new Error(`Unexpected URL: ${url}`);
    });
    try {
        assert.equal(
            await FREE_PROVIDER_TRANSLATORS.youdaoFree({ text: 'Hello', from: 'en', to: 'zh-CN' }),
            '有道译文',
        );
        assert.equal(
            await FREE_PROVIDER_TRANSLATORS.icibaFree({ text: 'Hello', from: 'en', to: 'zh-CN' }),
            '词霸译文',
        );
        assert.equal(
            await FREE_PROVIDER_TRANSLATORS.myMemory({
                text: 'Hello',
                from: 'en',
                to: 'zh-CN',
                myMemoryEmail: 'dev@example.com',
            }),
            '记忆译文',
        );
        await assert.rejects(
            FREE_PROVIDER_TRANSLATORS.myMemory({ text: 'quota-test', from: 'en', to: 'zh-CN' }),
            (err: { freeFailure?: string }) => err.freeFailure === 'quota',
        );
    } finally {
        setRuntimeFetch(undefined);
    }
});

test('reversoFree, apertiumFree, alibabaFree, modernMtFree, laraFree, lingvanexFree work via protocol', async () => {
    let apertiumListCalls = 0;
    setRuntimeFetch(async (input, init?: FetchInit) => {
        const url = urlOf(input);
        if (url === 'https://api.reverso.net/translate/v1/translation') {
            return jsonResponse({ translation: ['Reverso译文'] });
        }
        if (url === 'https://apertium.org/apy/listPairs') {
            apertiumListCalls += 1;
            return jsonResponse({ responseStatus: 200, responseData: [{ sourceLanguage: 'eng', targetLanguage: 'spa' }] });
        }
        if (url.startsWith('https://apertium.org/apy/translate')) {
            return jsonResponse({ responseStatus: 200, responseData: { translatedText: 'Hola mundo' } });
        }
        if (url === 'https://translate.alibaba.com/api/translate/csrftoken') {
            return jsonResponse({ token: 'csrf-token-123', headerName: 'X-XSRF-TOKEN_PROPERTY_ITEM' });
        }
        if (url === 'https://translate.alibaba.com/api/translate/text') {
            const headers = new Headers(init?.headers as Record<string, string>);
            assert.equal(headers.get('X-XSRF-TOKEN_PROPERTY_ITEM'), 'csrf-token-123');
            return jsonResponse({ success: true, data: { translateText: '阿里译文' } });
        }
        if (url === 'https://webapi.modernmt.com/translate') {
            const body = JSON.parse(String(init?.body ?? '{}')) as { verify?: string };
            assert.match(body.verify ?? '', /^[a-f0-9]{32}$/u);
            return jsonResponse({ status: 200, data: { translation: 'ModernMT译文' } });
        }
        if (url === 'https://webapi.laratranslate.com/translate/segmented') {
            return jsonResponse({
                status: 200,
                content: { translations: [{ translation: 'Lara' }, { translation: '译文' }] },
            });
        }
        if (url === 'https://lingvanex.com/en/translate/') {
            return new Response('<script>const API_BEARER_TOKEN = "Bearer test_token_xyz";</script>', { status: 200 });
        }
        if (url === 'https://api-b2b.backenster.com/b1/api/v3/translate') {
            const headers = new Headers(init?.headers as Record<string, string>);
            assert.equal(headers.get('Authorization'), 'Bearer test_token_xyz');
            return jsonResponse({ result: 'Lingvanex译文' });
        }
        throw new Error(`Unexpected URL: ${url}`);
    });
    try {
        assert.equal(
            await FREE_PROVIDER_TRANSLATORS.reversoFree({ text: 'Hello', from: 'en', to: 'zh-CN' }),
            'Reverso译文',
        );
        assert.equal(
            await FREE_PROVIDER_TRANSLATORS.apertiumFree({ text: 'Hello world', from: 'en', to: 'es' }),
            'Hola mundo',
        );
        await assert.rejects(
            FREE_PROVIDER_TRANSLATORS.apertiumFree({ text: 'Hello', from: 'en', to: 'fr' }),
            (err: { statusCode?: number }) => err.statusCode === 400,
        );
        await assert.rejects(
            FREE_PROVIDER_TRANSLATORS.apertiumFree({ text: 'Hello', from: 'en', to: 'fr' }),
            (err: { statusCode?: number }) => err.statusCode === 400,
        );
        assert.equal(apertiumListCalls, 2);

        assert.equal(
            await FREE_PROVIDER_TRANSLATORS.alibabaFree({ text: 'Hello', from: 'en', to: 'zh-CN' }),
            '阿里译文',
        );
        assert.equal(
            await FREE_PROVIDER_TRANSLATORS.modernMtFree({ text: 'Hello', from: 'en', to: 'zh-CN' }),
            'ModernMT译文',
        );
        assert.equal(
            await FREE_PROVIDER_TRANSLATORS.laraFree({ text: 'Hello', from: 'en', to: 'zh-CN' }),
            'Lara译文',
        );
        assert.equal(
            await FREE_PROVIDER_TRANSLATORS.lingvanexFree({ text: 'Hello', from: 'en', to: 'zh-CN' }),
            'Lingvanex译文',
        );
    } finally {
        setRuntimeFetch(undefined);
    }
});

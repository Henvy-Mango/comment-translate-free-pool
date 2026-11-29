import test from 'node:test';
import assert from 'node:assert/strict';
import {
    DEFAULT_FREE_TRANSLATION_COOLDOWN_MS,
    DEFAULT_FREE_TRANSLATION_MODE,
    DEFAULT_FREE_TRANSLATION_ORDER,
    DEFAULT_FREE_TRANSLATION_TIMEOUT_MS,
    FREE_TRANSLATION_PROVIDERS,
    isFreeTranslationProviderId,
    normalizeFreeTranslationCooldownMs,
    normalizeFreeTranslationMode,
    normalizeFreeTranslationOrder,
    normalizeFreeTranslationTimeoutMs,
    normalizeMyMemoryEmail,
} from '../src/free/config';
import {
    aesEcbDecryptBase64Utf8,
    aesEcbEncryptUtf8Base64,
    md5Hex,
    sha256Hex,
} from '../src/free/crypto';
import {
    isClearlyWrongLanguageResponse,
    isLikelyUntranslatedResponse,
} from '../src/free/resultValidation';
import {
    classifyFreeFailure,
    getDynamicFreeProviderWeight,
    getFreeFailureCooldown,
    getFreeHedgeDelayMs,
    MAX_FREE_COOLDOWN_MS,
    observeFreeProviderPerformance,
    selectWeightedFreeCandidate,
} from '../src/free/routingPolicy';
import { splitFreeTextChunks, translateFreeTextChunks } from '../src/free/textChunks';
import { calculateFreeTranslationWeightSnapshot } from '../src/free/weights';

test('config normalizers preserve order, clamp bounds, and reject invalid values', () => {
    assert.equal(FREE_TRANSLATION_PROVIDERS.length, 16);
    assert.equal(isFreeTranslationProviderId('microsoft'), true);
    assert.equal(isFreeTranslationProviderId('deeplx'), false);
    assert.equal(normalizeFreeTranslationMode('sequential'), 'sequential');
    assert.equal(normalizeFreeTranslationMode('unknown'), DEFAULT_FREE_TRANSLATION_MODE);

    assert.deepEqual(
        normalizeFreeTranslationOrder(['google', 'microsoft', 'google', 'invalid']),
        ['google', 'microsoft'],
    );
    assert.deepEqual(normalizeFreeTranslationOrder([]), [...DEFAULT_FREE_TRANSLATION_ORDER]);
    assert.deepEqual(normalizeFreeTranslationOrder('bad'), [...DEFAULT_FREE_TRANSLATION_ORDER]);

    assert.equal(normalizeFreeTranslationTimeoutMs(500), 1000);
    assert.equal(normalizeFreeTranslationTimeoutMs(99999), 15000);
    assert.equal(normalizeFreeTranslationTimeoutMs('bad'), DEFAULT_FREE_TRANSLATION_TIMEOUT_MS);

    assert.equal(normalizeFreeTranslationCooldownMs(500), 1000);
    assert.equal(normalizeFreeTranslationCooldownMs(999999), 300000);
    assert.equal(normalizeFreeTranslationCooldownMs(null), DEFAULT_FREE_TRANSLATION_COOLDOWN_MS);

    assert.equal(normalizeMyMemoryEmail('  user@example.com  '), 'user@example.com');
    assert.equal(normalizeMyMemoryEmail('not-an-email'), '');
});

test('crypto primitives compute MD5, SHA256, and AES-128-ECB roundtrip', () => {
    assert.equal(md5Hex('hello'), '5d41402abc4b2a76b9719d911017c592');
    assert.equal(
        sha256Hex('hello'),
        '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
    );
    const key = 'L4fBtD5fLC9FQw22';
    const cipher = aesEcbEncryptUtf8Base64('hello 你好 world!', key);
    assert.equal(aesEcbDecryptBase64Utf8(cipher, key), 'hello 你好 world!');
});

test('routingPolicy classifies errors, computes bounded cooldowns, and weights candidates', () => {
    assert.equal(classifyFreeFailure({ statusCode: 429 }), 'rate-limit');
    assert.equal(classifyFreeFailure({ statusCode: 403 }), 'blocked');
    assert.equal(classifyFreeFailure({ statusCode: 402 }), 'quota');
    assert.equal(classifyFreeFailure({ statusCode: 400 }), 'request');
    assert.equal(classifyFreeFailure(new Error('network')), 'unavailable');

    assert.equal(getFreeFailureCooldown({ statusCode: 400 }, 1, 60_000, 0).durationMs, 0);
    assert.equal(
        getFreeFailureCooldown({ statusCode: 429, retryAfterMs: 120_000 }, 1, 60_000, 0.5).durationMs,
        120_000,
    );
    assert.equal(
        getFreeFailureCooldown({ statusCode: 429, retryAfterMs: MAX_FREE_COOLDOWN_MS * 2 }, 1, 60_000, 0).durationMs,
        MAX_FREE_COOLDOWN_MS,
    );

    const perf = observeFreeProviderPerformance(undefined, true, 400, 1000);
    assert.equal(perf.latencyMs, 400);
    assert.equal(perf.reliability, 1);
    assert.ok(getDynamicFreeProviderWeight(3, perf, 1000) > 3);
    assert.equal(getFreeHedgeDelayMs(perf), 800);

    const picked = selectWeightedFreeCandidate(
        [
            { identity: 'a', weight: 1 },
            { identity: 'b', weight: 9 },
        ],
        0.5,
    );
    assert.equal(picked?.identity, 'b');
});

test('weights snapshot sums healthy enabled providers to exactly 100.0%', () => {
    const snapshot = calculateFreeTranslationWeightSnapshot(
        ['microsoft', 'bilibiliFree', 'google', 'transmart'],
        [
            {
                providerId: 'google',
                retryAt: Date.now() + 60_000,
                failures: 1,
                category: 'rate-limit',
            },
            {
                providerId: 'bilibiliFree',
                retryAt: 0,
                failures: 1,
                category: 'unavailable',
                performance: { reliability: 0.75, latencyMs: 1200, observedAt: Date.now() },
            },
        ],
    );
    assert.equal(snapshot.total, 100);
    const sum = snapshot.entries.reduce((acc, entry) => acc + Math.round(entry.weight * 10), 0);
    assert.equal(sum, 1000);

    const googleEntry = snapshot.entries.find(e => e.providerId === 'google');
    assert.equal(googleEntry?.status, 'cooling');
    assert.equal(googleEntry?.weight, 0);

    const biliEntry = snapshot.entries.find(e => e.providerId === 'bilibiliFree');
    assert.equal(biliEntry?.status, 'recovering');

    const disabledEntry = snapshot.entries.find(e => e.providerId === 'laraFree');
    assert.equal(disabledEntry?.status, 'disabled');
    assert.equal(disabledEntry?.weight, 0);
});

test('textChunks preserves emoji clusters, line breaks, and boundary whitespace', async () => {
    const emojiText = 'Hello 👨‍👩‍👧‍👦 world! How are you doing today?';
    const chunks = Array.from(splitFreeTextChunks(emojiText, 18, true));
    assert.equal(chunks.join(''), emojiText);
    assert.ok(chunks.some(c => c.includes('👨‍👩‍👧‍👦')));

    const translated = await translateFreeTextChunks(
        '  Hello world \n\n  Second line  ',
        50,
        async part => `[${part}]`,
    );
    assert.equal(translated, '  [Hello world] \n\n  [Second line]  ');
});

test('resultValidation flags untranslated long text and wrong script while keeping code identifiers safe', () => {
    assert.equal(
        isLikelyUntranslatedResponse(
            'Returns the active workspace configuration object.',
            'Returns the active workspace configuration object.',
            'zh-Hans',
        ),
        true,
    );
    assert.equal(
        isLikelyUntranslatedResponse('getUserProfileById', 'getUserProfileById', 'zh-Hans'),
        false,
    );
    assert.equal(
        isClearlyWrongLanguageResponse('Hello world', 'こんにちは世界', 'zh-Hans'),
        true,
    );
    assert.equal(
        isClearlyWrongLanguageResponse('Hello world', '你好，世界！', 'zh-Hans'),
        false,
    );
});

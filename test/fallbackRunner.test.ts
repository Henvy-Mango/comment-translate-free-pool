import test from 'node:test';
import assert from 'node:assert/strict';
import {
    createFreeFallbackRunner,
    UntranslatedFreeResultError,
    type FreeFallbackCandidate,
    type PersistedFreeHealth,
} from '../src/free/fallbackRunner';

test('sequential mode fails over in exact priority order and skips cooling providers', async () => {
    const calls: string[] = [];
    const runner = createFreeFallbackRunner(2);
    const candidates: FreeFallbackCandidate[] = [
        {
            identity: 'p1:1',
            label: 'P1',
            translate: async () => {
                calls.push('p1');
                throw Object.assign(new Error('rate limited'), { statusCode: 429 });
            },
        },
        {
            identity: 'p2:2',
            label: 'P2',
            translate: async () => {
                calls.push('p2');
                return '你好';
            },
        },
    ];

    const first = await runner(candidates, {
        timeoutMs: 2000,
        cooldownMs: 60_000,
        mode: 'sequential',
    });
    assert.equal(first, '你好');
    assert.deepEqual(calls, ['p1', 'p2']);

    calls.length = 0;
    const second = await runner(candidates, {
        timeoutMs: 2000,
        cooldownMs: 60_000,
        mode: 'sequential',
    });
    assert.equal(second, '你好');
    assert.deepEqual(calls, ['p2']);
});

test('request-level and untranslated errors fail over without cooling the provider', async () => {
    const runner = createFreeFallbackRunner(2);
    let p1Count = 0;
    const candidates: FreeFallbackCandidate[] = [
        {
            identity: 'p1:1',
            label: 'P1',
            translate: async () => {
                p1Count += 1;
                if (p1Count === 1) {
                    throw new UntranslatedFreeResultError();
                }
                return '第二次成功';
            },
        },
        {
            identity: 'p2:2',
            label: 'P2',
            translate: async () => '备用成功',
        },
    ];

    const first = await runner(candidates, {
        timeoutMs: 2000,
        cooldownMs: 60_000,
        mode: 'sequential',
    });
    assert.equal(first, '备用成功');

    const second = await runner(candidates, {
        timeoutMs: 2000,
        cooldownMs: 60_000,
        mode: 'sequential',
    });
    assert.equal(second, '第二次成功');
    assert.equal(p1Count, 2);
});

test('balanced mode triggers delayed hedge for slow primary and returns faster backup', async () => {
    const runner = createFreeFallbackRunner(4, { random: () => 0 });
    const candidates: FreeFallbackCandidate[] = [
        {
            identity: 'slow:1',
            label: 'Slow',
            weight: 100,
            translate: async signal => {
                await new Promise((resolve, reject) => {
                    const timer = setTimeout(resolve, 2500);
                    signal.addEventListener('abort', () => {
                        clearTimeout(timer);
                        reject(new Error('aborted'));
                    });
                });
                return 'slow';
            },
        },
        {
            identity: 'fast:2',
            label: 'Fast',
            weight: 0.05,
            translate: async () => '快速备用结果',
        },
    ];

    const result = await runner(candidates, {
        timeoutMs: 3000,
        cooldownMs: 1000,
        mode: 'balanced',
    });
    assert.equal(result, '快速备用结果');
});

test('persistence loads cooldowns, saves health updates, and resetHealth clears state', async () => {
    let stored: PersistedFreeHealth[] = [
        {
            identity: 'a:1',
            retryAt: Date.now() + 120_000,
            failures: 2,
            category: 'unavailable',
        },
    ];
    const runner = createFreeFallbackRunner(2, {
        persistence: {
            async load() {
                return stored;
            },
            async save(entries) {
                stored = [...entries];
            },
        },
    });

    const calls: string[] = [];
    const candidates: FreeFallbackCandidate[] = [
        {
            identity: 'a:1',
            label: 'A',
            translate: async () => {
                calls.push('a');
                return '来自A';
            },
        },
        {
            identity: 'b:2',
            label: 'B',
            translate: async () => {
                calls.push('b');
                return '来自B';
            },
        },
    ];

    const res1 = await runner(candidates, {
        timeoutMs: 2000,
        cooldownMs: 60_000,
        mode: 'sequential',
    });
    assert.equal(res1, '来自B');
    assert.deepEqual(calls, ['b']);

    await runner.resetHealth();
    assert.deepEqual(stored, []);
    const snap = await runner.getHealthSnapshot();
    assert.deepEqual(snap, []);

    calls.length = 0;
    const res2 = await runner(candidates, {
        timeoutMs: 2000,
        cooldownMs: 60_000,
        mode: 'sequential',
    });
    assert.equal(res2, '来自A');
    assert.deepEqual(calls, ['a']);
});

test('runner respects caller AbortSignal', async () => {
    const runner = createFreeFallbackRunner(2);
    const controller = new AbortController();
    controller.abort(new Error('user cancelled'));
    await assert.rejects(
        runner(
            [{ identity: 'a:1', label: 'A', translate: async () => 'ok' }],
            { timeoutMs: 2000, cooldownMs: 1000, signal: controller.signal },
        ),
        /user cancelled/,
    );
});

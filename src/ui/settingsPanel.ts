import * as crypto from 'crypto';
import * as vscode from 'vscode';
import {
    DEFAULT_FREE_TRANSLATION_ORDER,
    FREE_TRANSLATION_PROVIDERS,
    isFreeTranslationProviderId,
    type FreeTranslationMode,
    type FreeTranslationProviderId,
} from '../free/config';
import type { FreeProviderTestResult, FreeTranslationConfig, FreeTranslationService } from '../free/service';

interface PanelStatePayload {
    config: FreeTranslationConfig;
    snapshot: Awaited<ReturnType<FreeTranslationService['getWeightSnapshot']>>;
    providers: typeof FREE_TRANSLATION_PROVIDERS;
    testResults: Record<string, FreeProviderTestResult>;
}

type WebviewMessage =
    | { type: 'ready' }
    | { type: 'setMode'; mode: FreeTranslationMode }
    | { type: 'toggleProvider'; providerId: string; enabled: boolean }
    | { type: 'moveProvider'; providerId: string; direction: 'up' | 'down' }
    | { type: 'enableAll' }
    | { type: 'resetDefaults' }
    | { type: 'updateNumber'; key: 'timeoutMs' | 'cooldownMs'; value: number }
    | { type: 'updateEmail'; value: string }
    | { type: 'testProvider'; providerId: string }
    | { type: 'testEnabled' }
    | { type: 'resetHealth' };

export class FreeTranslationSettingsPanel implements vscode.Disposable {
    public static readonly viewType = 'commentTranslateFree.settings';
    private static currentPanel: FreeTranslationSettingsPanel | undefined;

    private readonly panel: vscode.WebviewPanel;
    private readonly disposables: vscode.Disposable[] = [];
    private readonly testResults = new Map<string, FreeProviderTestResult>();
    private refreshTimer: ReturnType<typeof setInterval> | undefined;
    private disposed = false;

    public static createOrShow(
        extensionUri: vscode.Uri,
        service: FreeTranslationService,
        readConfig: () => FreeTranslationConfig,
        updateConfig: (patch: Partial<FreeTranslationConfig>) => Promise<void>,
    ): FreeTranslationSettingsPanel {
        const column = vscode.window.activeTextEditor?.viewColumn ?? vscode.ViewColumn.One;
        if (FreeTranslationSettingsPanel.currentPanel) {
            FreeTranslationSettingsPanel.currentPanel.panel.reveal(column);
            void FreeTranslationSettingsPanel.currentPanel.postState();
            return FreeTranslationSettingsPanel.currentPanel;
        }
        const panel = vscode.window.createWebviewPanel(
            FreeTranslationSettingsPanel.viewType,
            '免费翻译服务设置 (Free Translate)',
            column,
            {
                enableScripts: true,
                retainContextWhenHidden: true,
                localResourceRoots: [extensionUri],
            },
        );
        FreeTranslationSettingsPanel.currentPanel = new FreeTranslationSettingsPanel(
            panel,
            service,
            readConfig,
            updateConfig,
        );
        return FreeTranslationSettingsPanel.currentPanel;
    }

    private constructor(
        panel: vscode.WebviewPanel,
        private readonly service: FreeTranslationService,
        private readonly readConfig: () => FreeTranslationConfig,
        private readonly updateConfig: (patch: Partial<FreeTranslationConfig>) => Promise<void>,
    ) {
        this.panel = panel;
        this.panel.webview.html = this.buildHtml(this.panel.webview);

        this.disposables.push(
            this.panel.onDidDispose(() => this.dispose()),
            this.panel.webview.onDidReceiveMessage(msg => {
                void this.handleMessage(msg as WebviewMessage);
            }),
            new vscode.Disposable(
                this.service.onDidChangeHealth(() => {
                    void this.postState();
                }),
            ),
            vscode.workspace.onDidChangeConfiguration(event => {
                if (event.affectsConfiguration('commentTranslateFree')) {
                    void this.postState();
                }
            }),
        );

        this.refreshTimer = setInterval(() => {
            if (this.panel.visible && !this.disposed) {
                void this.postState();
            }
        }, 15_000);
    }

    private async handleMessage(message: WebviewMessage): Promise<void> {
        if (!message || typeof message !== 'object') {
            return;
        }
        switch (message.type) {
            case 'ready': {
                await this.postState();
                break;
            }
            case 'setMode': {
                const mode: FreeTranslationMode = message.mode === 'sequential' ? 'sequential' : 'balanced';
                await this.updateConfig({ mode });
                await this.postState();
                break;
            }
            case 'toggleProvider': {
                if (!isFreeTranslationProviderId(message.providerId)) {
                    break;
                }
                const current = this.readConfig().enabledProviders;
                let next: FreeTranslationProviderId[];
                if (message.enabled) {
                    next = current.includes(message.providerId)
                        ? [...current]
                        : [...current, message.providerId];
                } else {
                    const remaining = current.filter(id => id !== message.providerId);
                    if (remaining.length === 0) {
                        void vscode.window.showWarningMessage('至少需要保留一个启用的免费翻译渠道。');
                        await this.postState();
                        break;
                    }
                    next = remaining;
                }
                await this.updateConfig({ enabledProviders: next });
                await this.postState();
                break;
            }
            case 'moveProvider': {
                if (!isFreeTranslationProviderId(message.providerId)) {
                    break;
                }
                const current = [...this.readConfig().enabledProviders];
                const index = current.indexOf(message.providerId);
                if (index < 0) {
                    break;
                }
                const targetIndex = message.direction === 'up' ? index - 1 : index + 1;
                if (targetIndex < 0 || targetIndex >= current.length) {
                    break;
                }
                const swapped = current[targetIndex]!;
                current[targetIndex] = current[index]!;
                current[index] = swapped;
                await this.updateConfig({ enabledProviders: current });
                await this.postState();
                break;
            }
            case 'enableAll': {
                await this.updateConfig({ enabledProviders: [...DEFAULT_FREE_TRANSLATION_ORDER] });
                await this.postState();
                break;
            }
            case 'resetDefaults': {
                await this.updateConfig({
                    mode: 'balanced',
                    enabledProviders: [...DEFAULT_FREE_TRANSLATION_ORDER],
                    timeoutMs: 5_000,
                    cooldownMs: 60_000,
                });
                await this.postState();
                break;
            }
            case 'updateNumber': {
                if (message.key === 'timeoutMs' && Number.isFinite(message.value)) {
                    const clamped = Math.min(15_000, Math.max(1_000, Math.round(message.value)));
                    await this.updateConfig({ timeoutMs: clamped });
                } else if (message.key === 'cooldownMs' && Number.isFinite(message.value)) {
                    const clamped = Math.min(300_000, Math.max(1_000, Math.round(message.value)));
                    await this.updateConfig({ cooldownMs: clamped });
                }
                await this.postState();
                break;
            }
            case 'updateEmail': {
                await this.updateConfig({ myMemoryEmail: typeof message.value === 'string' ? message.value.trim() : '' });
                await this.postState();
                break;
            }
            case 'testProvider': {
                if (!isFreeTranslationProviderId(message.providerId)) {
                    break;
                }
                const result = await this.service.testProvider(message.providerId);
                this.testResults.set(message.providerId, result);
                await this.postState();
                break;
            }
            case 'testEnabled': {
                const enabled = this.readConfig().enabledProviders;
                await Promise.all(
                    enabled.map(async id => {
                        const result = await this.service.testProvider(id);
                        this.testResults.set(id, result);
                        await this.postState();
                    }),
                );
                break;
            }
            case 'resetHealth': {
                this.testResults.clear();
                await this.service.resetHealth();
                await this.postState();
                break;
            }
        }
    }

    public async postState(): Promise<void> {
        if (this.disposed) {
            return;
        }
        const config = this.readConfig();
        const snapshot = await this.service.getWeightSnapshot();
        const payload: PanelStatePayload = {
            config,
            snapshot,
            providers: FREE_TRANSLATION_PROVIDERS,
            testResults: Object.fromEntries(this.testResults.entries()),
        };
        if (!this.disposed) {
            await this.panel.webview.postMessage({ type: 'state', payload });
        }
    }

    public dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        if (FreeTranslationSettingsPanel.currentPanel === this) {
            FreeTranslationSettingsPanel.currentPanel = undefined;
        }
        if (this.refreshTimer) {
            clearInterval(this.refreshTimer);
            this.refreshTimer = undefined;
        }
        while (this.disposables.length > 0) {
            this.disposables.pop()?.dispose();
        }
        this.panel.dispose();
    }

    private buildHtml(webview: vscode.Webview): string {
        const nonce = crypto.randomBytes(16).toString('base64');
        return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>免费翻译服务设置</title>
<style>
:root {
    --card-bg: var(--vscode-sideBar-background, rgba(127, 127, 127, 0.08));
    --card-border: var(--vscode-panel-border, rgba(127, 127, 127, 0.25));
    --accent: var(--vscode-button-background, #0e639c);
    --accent-hover: var(--vscode-button-hoverBackground, #1177bb);
    --accent-fg: var(--vscode-button-foreground, #ffffff);
    --muted: var(--vscode-descriptionForeground, #8c8c8c);
    --badge-bg: var(--vscode-badge-background, #4d4d4d);
    --badge-fg: var(--vscode-badge-foreground, #ffffff);
    --ok: #2ea043;
    --warn: #d29922;
    --err: #f85149;
}
* { box-sizing: border-box; }
body {
    margin: 0;
    padding: 20px 24px 36px;
    color: var(--vscode-foreground);
    background: var(--vscode-editor-background);
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size, 13px);
    line-height: 1.5;
}
.header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 16px;
}
.title-group h1 {
    margin: 0;
    font-size: 18px;
    font-weight: 600;
}
.title-group p {
    margin: 4px 0 0;
    color: var(--muted);
    font-size: 12px;
}
.mode-tabs {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    margin-bottom: 14px;
}
.mode-tab {
    border: 1px solid var(--card-border);
    background: var(--card-bg);
    color: var(--vscode-foreground);
    padding: 8px 14px;
    border-radius: 6px;
    cursor: pointer;
    font-size: 13px;
    font-weight: 500;
    transition: border-color 0.15s, background 0.15s;
}
.mode-tab.active {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 18%, transparent);
}
.mode-desc {
    color: var(--muted);
    font-size: 12px;
    margin: 0 0 16px;
}
.toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 12px;
    padding: 12px 14px;
    border: 1px solid var(--card-border);
    border-radius: 8px;
    background: var(--card-bg);
    margin-bottom: 16px;
}
.field {
    display: flex;
    flex-direction: column;
    gap: 4px;
}
.field label {
    font-size: 11px;
    color: var(--muted);
}
.field input {
    background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-input-border, var(--card-border));
    border-radius: 4px;
    padding: 4px 8px;
    font-size: 12px;
    min-width: 90px;
}
.field input.email-input {
    min-width: 190px;
}
.actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-left: auto;
}
button.btn {
    background: var(--vscode-button-secondaryBackground, rgba(127,127,127,0.2));
    color: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
    border: 1px solid transparent;
    border-radius: 4px;
    padding: 5px 10px;
    cursor: pointer;
    font-size: 12px;
}
button.btn:hover {
    background: var(--vscode-button-secondaryHoverBackground, rgba(127,127,127,0.32));
}
button.btn-primary {
    background: var(--accent);
    color: var(--accent-fg);
}
button.btn-primary:hover {
    background: var(--accent-hover);
}
button.btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
}
.summary-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 10px;
    font-size: 12px;
}
.summary-left {
    font-weight: 600;
}
.summary-right {
    color: var(--muted);
}
.grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
    gap: 10px;
}
.card {
    border: 1px solid var(--card-border);
    background: var(--card-bg);
    border-radius: 8px;
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    transition: border-color 0.15s, opacity 0.15s;
}
.card.enabled {
    border-color: color-mix(in srgb, var(--accent) 60%, var(--card-border));
}
.card.disabled {
    opacity: 0.72;
}
.card-top {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 10px;
}
.card-title-wrap {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
}
.card-title-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
}
.card-title {
    font-weight: 600;
    font-size: 13px;
}
.badge {
    font-size: 10px;
    padding: 1px 6px;
    border-radius: 10px;
    background: var(--badge-bg);
    color: var(--badge-fg);
}
.card-desc {
    font-size: 11px;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
.switch {
    position: relative;
    display: inline-block;
    width: 36px;
    height: 20px;
    flex-shrink: 0;
}
.switch input {
    opacity: 0;
    width: 0;
    height: 0;
}
.slider {
    position: absolute;
    inset: 0;
    cursor: pointer;
    background: rgba(127, 127, 127, 0.35);
    border-radius: 20px;
    transition: 0.18s;
}
.slider::before {
    content: "";
    position: absolute;
    height: 14px;
    width: 14px;
    left: 3px;
    bottom: 3px;
    background: #ffffff;
    border-radius: 50%;
    transition: 0.18s;
}
.switch input:checked + .slider {
    background: var(--accent);
}
.switch input:checked + .slider::before {
    transform: translateX(16px);
}
.card-bottom {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 11px;
}
.status-group {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    min-width: 0;
}
.pill {
    padding: 1px 6px;
    border-radius: 4px;
    background: rgba(127, 127, 127, 0.16);
    color: var(--muted);
}
.pill.ok {
    background: color-mix(in srgb, var(--ok) 20%, transparent);
    color: var(--ok);
}
.pill.warn {
    background: color-mix(in srgb, var(--warn) 22%, transparent);
    color: var(--warn);
}
.pill.err {
    background: color-mix(in srgb, var(--err) 20%, transparent);
    color: var(--err);
}
.weight-text {
    color: var(--muted);
    font-variant-numeric: tabular-nums;
}
.card-controls {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
}
.icon-btn {
    background: transparent;
    color: var(--vscode-foreground);
    border: 1px solid var(--card-border);
    border-radius: 4px;
    padding: 2px 6px;
    font-size: 11px;
    cursor: pointer;
}
.icon-btn:hover:not(:disabled) {
    background: rgba(127, 127, 127, 0.18);
}
.icon-btn:disabled {
    opacity: 0.35;
    cursor: not-allowed;
}
.sample-preview {
    font-size: 11px;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
</style>
</head>
<body>
<div class="header">
    <div class="title-group">
        <h1>免费翻译服务 (Free Translation Service)</h1>
        <p>免密钥直连 16 个官方网页翻译通道，支持智能加速分流与按序故障切换。</p>
    </div>
</div>

<div class="mode-tabs">
    <button id="mode-balanced" class="mode-tab" type="button">智能加速</button>
    <button id="mode-sequential" class="mode-tab" type="button">优先顺序</button>
</div>
<p id="mode-desc" class="mode-desc"></p>

<div class="toolbar">
    <div class="field">
        <label for="timeout-input">单路超时 (秒, 1-15)</label>
        <input id="timeout-input" type="number" min="1" max="15" step="1" />
    </div>
    <div class="field">
        <label for="cooldown-input">基础冷却 (秒, 1-300)</label>
        <input id="cooldown-input" type="number" min="1" max="300" step="1" />
    </div>
    <div class="field">
        <label for="email-input">MyMemory 可选邮箱 (提升日额度)</label>
        <input id="email-input" class="email-input" type="email" placeholder="example@domain.com" />
    </div>
    <div class="actions">
        <button id="btn-enable-all" class="btn" type="button">全部开启</button>
        <button id="btn-reset-defaults" class="btn" type="button">恢复默认</button>
        <button id="btn-test-enabled" class="btn btn-primary" type="button">测试已开启渠道</button>
        <button id="btn-reset-health" class="btn" type="button">重置状态</button>
    </div>
</div>

<div class="summary-bar">
    <span id="summary-left" class="summary-left">参与翻译的服务</span>
    <span id="summary-right" class="summary-right"></span>
</div>

<div id="grid" class="grid"></div>

<script nonce="${nonce}">
(function () {
    const vscode = acquireVsCodeApi();
    const testingIds = new Set();
    let latestState = null;

    const modeBalancedBtn = document.getElementById('mode-balanced');
    const modeSequentialBtn = document.getElementById('mode-sequential');
    const modeDescEl = document.getElementById('mode-desc');
    const timeoutInput = document.getElementById('timeout-input');
    const cooldownInput = document.getElementById('cooldown-input');
    const emailInput = document.getElementById('email-input');
    const btnEnableAll = document.getElementById('btn-enable-all');
    const btnResetDefaults = document.getElementById('btn-reset-defaults');
    const btnTestEnabled = document.getElementById('btn-test-enabled');
    const btnResetHealth = document.getElementById('btn-reset-health');
    const summaryLeft = document.getElementById('summary-left');
    const summaryRight = document.getElementById('summary-right');
    const gridEl = document.getElementById('grid');

    modeBalancedBtn.addEventListener('click', () => vscode.postMessage({ type: 'setMode', mode: 'balanced' }));
    modeSequentialBtn.addEventListener('click', () => vscode.postMessage({ type: 'setMode', mode: 'sequential' }));
    btnEnableAll.addEventListener('click', () => vscode.postMessage({ type: 'enableAll' }));
    btnResetDefaults.addEventListener('click', () => vscode.postMessage({ type: 'resetDefaults' }));
    btnResetHealth.addEventListener('click', () => vscode.postMessage({ type: 'resetHealth' }));
    btnTestEnabled.addEventListener('click', () => {
        if (latestState) {
            for (const id of latestState.config.enabledProviders) {
                testingIds.add(id);
            }
            render();
        }
        vscode.postMessage({ type: 'testEnabled' });
    });

    timeoutInput.addEventListener('change', () => {
        const seconds = Number(timeoutInput.value);
        if (Number.isFinite(seconds)) {
            vscode.postMessage({ type: 'updateNumber', key: 'timeoutMs', value: Math.round(seconds * 1000) });
        }
    });
    cooldownInput.addEventListener('change', () => {
        const seconds = Number(cooldownInput.value);
        if (Number.isFinite(seconds)) {
            vscode.postMessage({ type: 'updateNumber', key: 'cooldownMs', value: Math.round(seconds * 1000) });
        }
    });
    emailInput.addEventListener('change', () => {
        vscode.postMessage({ type: 'updateEmail', value: emailInput.value });
    });

    function formatCooling(retryAt) {
        const remainMs = Math.max(0, retryAt - Date.now());
        if (remainMs >= 60000) {
            return '冷却中 · ' + Math.ceil(remainMs / 60000) + 'm';
        }
        return '冷却中 · ' + Math.max(1, Math.ceil(remainMs / 1000)) + 's';
    }

    function escapeHtml(value) {
        return String(value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function render() {
        if (!latestState) {
            return;
        }
        const { config, snapshot, providers, testResults } = latestState;
        const isBalanced = config.mode === 'balanced';
        modeBalancedBtn.classList.toggle('active', isBalanced);
        modeSequentialBtn.classList.toggle('active', !isBalanced);
        modeDescEl.textContent = isBalanced
            ? '智能加速：优先使用快且稳定的官方节点，最多六条任务并行，遇到问题自动切换备用节点。'
            : '优先顺序：严格按已启用列表顺序依次尝试，失败后自动切换到下一个已开启节点。';

        if (document.activeElement !== timeoutInput) {
            timeoutInput.value = String(Math.round(config.timeoutMs / 1000));
        }
        if (document.activeElement !== cooldownInput) {
            cooldownInput.value = String(Math.round(config.cooldownMs / 1000));
        }
        if (document.activeElement !== emailInput) {
            emailInput.value = config.myMemoryEmail || '';
        }

        const enabledOrder = config.enabledProviders;
        const enabledSet = new Set(enabledOrder);
        summaryLeft.textContent = '参与翻译的服务 · 已开启 ' + enabledOrder.length + ' / ' + providers.length + ' 个';
        summaryRight.textContent = (isBalanced
            ? '比例会根据各服务的速度和可用状态自动调整，无需手动设置 · 当前权重合计 ' + snapshot.total.toFixed(1) + '%'
            : '使用 ↑ / ↓ 调整已启用服务的尝试顺序');

        const byId = new Map(providers.map(p => [p.id, p]));
        const entryById = new Map(snapshot.entries.map(e => [e.providerId, e]));
        const orderedProviders = [
            ...enabledOrder.map(id => byId.get(id)).filter(Boolean),
            ...providers.filter(p => !enabledSet.has(p.id)),
        ];

        gridEl.innerHTML = '';
        orderedProviders.forEach((provider) => {
            const enabled = enabledSet.has(provider.id);
            const enabledIdx = enabledOrder.indexOf(provider.id);
            const entry = entryById.get(provider.id);
            const testResult = testResults[provider.id];
            const isTesting = testingIds.has(provider.id);

            let pillClass = 'pill';
            let pillText = '未检查';
            if (isTesting) {
                pillClass = 'pill warn';
                pillText = '测试中...';
            } else if (entry && entry.status === 'cooling' && entry.retryAt) {
                pillClass = 'pill err';
                pillText = formatCooling(entry.retryAt);
            } else if (testResult) {
                if (testResult.ok) {
                    pillClass = 'pill ok';
                    pillText = '正常 · ' + testResult.durationMs + 'ms';
                } else {
                    pillClass = 'pill err';
                    pillText = '失败';
                }
            } else if (entry && entry.status === 'recovering') {
                pillClass = 'pill warn';
                pillText = '恢复中';
            } else if (entry && entry.status === 'ready' && entry.latencyMs) {
                pillClass = 'pill ok';
                pillText = '就绪 · ' + entry.latencyMs + 'ms';
            }

            const weightText = enabled
                ? (isBalanced ? '分流 ' + (entry ? entry.weight.toFixed(1) : '0.0') + '%' : '顺位 #' + (enabledIdx + 1))
                : '已停用';

            const card = document.createElement('div');
            card.className = 'card ' + (enabled ? 'enabled' : 'disabled');
            const badgeHtml = provider.badge ? '<span class="badge">' + escapeHtml(provider.badge) + '</span>' : '';
            const sampleText = testResult
                ? (testResult.ok ? ('测试译文: ' + testResult.sample) : ('错误: ' + testResult.error))
                : '';

            card.innerHTML =
                '<div class="card-top">' +
                    '<div class="card-title-wrap">' +
                        '<div class="card-title-row">' +
                            '<span class="card-title">' + escapeHtml(provider.label) + '</span>' +
                            badgeHtml +
                        '</div>' +
                        '<div class="card-desc" title="' + escapeHtml(provider.description) + '">' + escapeHtml(provider.description) + '</div>' +
                    '</div>' +
                    '<label class="switch" title="开启或停用 ' + escapeHtml(provider.label) + '">' +
                        '<input type="checkbox" ' + (enabled ? 'checked' : '') + ' />' +
                        '<span class="slider"></span>' +
                    '</label>' +
                '</div>' +
                (sampleText ? '<div class="sample-preview" title="' + escapeHtml(sampleText) + '">' + escapeHtml(sampleText) + '</div>' : '') +
                '<div class="card-bottom">' +
                    '<div class="status-group">' +
                        '<span class="' + pillClass + '">' + escapeHtml(pillText) + '</span>' +
                        '<span class="weight-text">' + escapeHtml(weightText) + '</span>' +
                    '</div>' +
                    '<div class="card-controls">' +
                        (enabled ? '<button class="icon-btn btn-up" type="button" title="上移"' + (enabledIdx === 0 ? ' disabled' : '') + '>↑</button>' : '') +
                        (enabled ? '<button class="icon-btn btn-down" type="button" title="下移"' + (enabledIdx === enabledOrder.length - 1 ? ' disabled' : '') + '>↓</button>' : '') +
                        '<button class="icon-btn btn-test" type="button"' + (isTesting ? ' disabled' : '') + '>测试</button>' +
                    '</div>' +
                '</div>';

            const checkbox = card.querySelector('input[type="checkbox"]');
            checkbox.addEventListener('change', () => {
                vscode.postMessage({ type: 'toggleProvider', providerId: provider.id, enabled: checkbox.checked });
            });
            const upBtn = card.querySelector('.btn-up');
            if (upBtn) {
                upBtn.addEventListener('click', () => {
                    vscode.postMessage({ type: 'moveProvider', providerId: provider.id, direction: 'up' });
                });
            }
            const downBtn = card.querySelector('.btn-down');
            if (downBtn) {
                downBtn.addEventListener('click', () => {
                    vscode.postMessage({ type: 'moveProvider', providerId: provider.id, direction: 'down' });
                });
            }
            const testBtn = card.querySelector('.btn-test');
            testBtn.addEventListener('click', () => {
                testingIds.add(provider.id);
                render();
                vscode.postMessage({ type: 'testProvider', providerId: provider.id });
            });

            gridEl.appendChild(card);
        });
    }

    window.addEventListener('message', (event) => {
        const message = event.data;
        if (message && message.type === 'state') {
            latestState = message.payload;
            for (const id of Object.keys(latestState.testResults || {})) {
                testingIds.delete(id);
            }
            render();
        }
    });

    vscode.postMessage({ type: 'ready' });
})();
</script>
</body>
</html>`;
    }
}

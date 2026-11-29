import * as vscode from 'vscode';
import { ITranslateRegistry } from 'comment-translate-manager';
import {
    DEFAULT_FREE_TRANSLATION_COOLDOWN_MS,
    DEFAULT_FREE_TRANSLATION_MODE,
    DEFAULT_FREE_TRANSLATION_ORDER,
    DEFAULT_FREE_TRANSLATION_TIMEOUT_MS,
    FREE_TRANSLATION_PROVIDERS,
    normalizeFreeTranslationCooldownMs,
    normalizeFreeTranslationMode,
    normalizeFreeTranslationOrder,
    normalizeFreeTranslationTimeoutMs,
    normalizeMyMemoryEmail,
    type FreeProviderMeta,
    type FreeTranslationMode,
    type FreeTranslationProviderId,
} from './free/config';
import type { FreeHealthPersistence, PersistedFreeHealth } from './free/fallbackRunner';
import { FreeTranslationService, type FreeTranslationConfig } from './free/service';
import { FreeTranslate, setFreeTranslationService } from './freeTranslate';
import { TranSmartTranslate } from './transmart';
import { FreeTranslationSettingsPanel } from './ui/settingsPanel';

const CONFIG_SECTION = 'commentTranslateFree';
const HEALTH_STORAGE_KEY = 'commentTranslateFree.healthSnapshot';

function readConfig(): FreeTranslationConfig {
    const cfg = vscode.workspace.getConfiguration(CONFIG_SECTION);
    return {
        mode: normalizeFreeTranslationMode(cfg.get<string>('mode', DEFAULT_FREE_TRANSLATION_MODE)),
        enabledProviders: normalizeFreeTranslationOrder(
            cfg.get<string[]>('enabledProviders', [...DEFAULT_FREE_TRANSLATION_ORDER]),
        ),
        timeoutMs: normalizeFreeTranslationTimeoutMs(
            cfg.get<number>('timeoutMs', DEFAULT_FREE_TRANSLATION_TIMEOUT_MS),
        ),
        cooldownMs: normalizeFreeTranslationCooldownMs(
            cfg.get<number>('cooldownMs', DEFAULT_FREE_TRANSLATION_COOLDOWN_MS),
        ),
        myMemoryEmail: normalizeMyMemoryEmail(cfg.get<string>('myMemoryEmail', '')),
    };
}

async function updateConfig(patch: Partial<FreeTranslationConfig>): Promise<void> {
    const cfg = vscode.workspace.getConfiguration(CONFIG_SECTION);
    if (patch.mode !== undefined) {
        await cfg.update('mode', patch.mode, vscode.ConfigurationTarget.Global);
    }
    if (patch.enabledProviders !== undefined) {
        await cfg.update('enabledProviders', patch.enabledProviders, vscode.ConfigurationTarget.Global);
    }
    if (patch.timeoutMs !== undefined) {
        await cfg.update('timeoutMs', patch.timeoutMs, vscode.ConfigurationTarget.Global);
    }
    if (patch.cooldownMs !== undefined) {
        await cfg.update('cooldownMs', patch.cooldownMs, vscode.ConfigurationTarget.Global);
    }
    if (patch.myMemoryEmail !== undefined) {
        await cfg.update('myMemoryEmail', patch.myMemoryEmail, vscode.ConfigurationTarget.Global);
    }
}

async function showSelectProvidersQuickPick(service: FreeTranslationService): Promise<void> {
    const config = readConfig();
    const enabledSet = new Set(config.enabledProviders);
    const snapshot = await service.getWeightSnapshot();
    const entryMap = new Map(snapshot.entries.map(entry => [entry.providerId, entry]));

    interface ProviderQuickPickItem extends vscode.QuickPickItem {
        providerId: FreeTranslationProviderId;
    }

    const items: ProviderQuickPickItem[] = FREE_TRANSLATION_PROVIDERS.map(rawProvider => {
        const provider: FreeProviderMeta = rawProvider;
        const entry = entryMap.get(provider.id);
        const picked = enabledSet.has(provider.id);
        const statusText = !picked
            ? '已停用'
            : entry?.status === 'cooling'
                ? '冷却中'
                : entry?.status === 'recovering'
                    ? '恢复中'
                    : `分流 ${entry?.weight.toFixed(1) ?? '0.0'}%`;
        return {
            providerId: provider.id,
            label: provider.badge ? `${provider.label} [${provider.badge}]` : provider.label,
            description: `${provider.id} · ${statusText}`,
            detail: provider.description,
            picked,
        };
    });

    const selected = await vscode.window.showQuickPick(items, {
        canPickMany: true,
        title: '选择启用的免费翻译渠道 (Free Translation Channels)',
        placeHolder: '勾选需要参与翻译和自动切换的免密钥翻译服务',
        matchOnDescription: true,
        matchOnDetail: true,
    });
    if (!selected) {
        return;
    }
    if (selected.length === 0) {
        void vscode.window.showWarningMessage('至少需要选择一个免费翻译渠道。');
        return;
    }
    const selectedSet = new Set(selected.map(item => item.providerId));
    const preservedOrder = config.enabledProviders.filter(id => selectedSet.has(id));
    const newlyAdded = selected
        .map(item => item.providerId)
        .filter(id => !preservedOrder.includes(id));
    await updateConfig({ enabledProviders: [...preservedOrder, ...newlyAdded] });
    void vscode.window.showInformationMessage(`已启用 ${selected.length} 个免费翻译渠道。`);
}

async function showSelectModeQuickPick(): Promise<void> {
    const currentMode = readConfig().mode;
    interface ModePickItem extends vscode.QuickPickItem {
        mode: FreeTranslationMode;
    }
    const items: ModePickItem[] = [
        {
            mode: 'balanced',
            label: `${currentMode === 'balanced' ? '$(check) ' : ''}智能加速 (balanced)`,
            description: '默认推荐',
            detail: '根据延迟、成功率和并发自动加权分流，慢请求自动触发备用竞速，遇到问题自动换线',
        },
        {
            mode: 'sequential',
            label: `${currentMode === 'sequential' ? '$(check) ' : ''}优先顺序 (sequential)`,
            description: '固定优先级',
            detail: '严格按已启用渠道列表顺序依次尝试，失败后自动切换到下一个节点',
        },
    ];
    const picked = await vscode.window.showQuickPick(items, {
        title: '选择免费翻译分流模式',
        placeHolder: '选择智能加速或优先顺序',
    });
    if (!picked) {
        return;
    }
    await updateConfig({ mode: picked.mode });
    void vscode.window.showInformationMessage(
        `免费翻译分流模式已切换为：${picked.mode === 'balanced' ? '智能加速' : '优先顺序'}`,
    );
}

export function activate(context: vscode.ExtensionContext) {
    const outputChannel = vscode.window.createOutputChannel('Comment Translate Free');
    context.subscriptions.push(outputChannel);

    const persistence: FreeHealthPersistence = {
        async load() {
            return context.globalState.get<PersistedFreeHealth[]>(HEALTH_STORAGE_KEY, []);
        },
        async save(entries) {
            await context.globalState.update(HEALTH_STORAGE_KEY, [...entries]);
        },
    };

    const service = new FreeTranslationService(persistence, readConfig, line => {
        outputChannel.appendLine(`[${new Date().toISOString()}] ${line}`);
    });
    setFreeTranslationService(service);

    context.subscriptions.push(
        vscode.commands.registerCommand('commentTranslateFree.openSettings', () => {
            FreeTranslationSettingsPanel.createOrShow(
                context.extensionUri,
                service,
                readConfig,
                updateConfig,
            );
        }),
        vscode.commands.registerCommand('commentTranslateFree.selectProviders', () => {
            return showSelectProvidersQuickPick(service);
        }),
        vscode.commands.registerCommand('commentTranslateFree.selectMode', () => {
            return showSelectModeQuickPick();
        }),
        vscode.commands.registerCommand('commentTranslateFree.resetHealth', async () => {
            await service.resetHealth();
            void vscode.window.showInformationMessage('已重置所有免费翻译渠道的冷却与性能统计状态。');
        }),
    );

    return {
        extendTranslate: (registry: ITranslateRegistry) => {
            registry('free', FreeTranslate);
            registry('transmart', TranSmartTranslate);
        },
    };
}

export function deactivate(): void {
    setFreeTranslationService(undefined);
}

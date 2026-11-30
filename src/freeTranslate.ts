import type { ITranslate, ITranslateOptions } from 'comment-translate-manager';
import type { FreeTranslationService } from './free/service';

let activeFreeTranslationService: FreeTranslationService | undefined;

export function setFreeTranslationService(service: FreeTranslationService | undefined): void {
    activeFreeTranslationService = service;
}

export function getFreeTranslationService(): FreeTranslationService {
    if (!activeFreeTranslationService) {
        throw new Error('FreeTranslationService is not initialized.');
    }
    return activeFreeTranslationService;
}

export class FreeTranslate implements ITranslate {
    public maxLen = 3000;

    public isSupported = (): boolean => true;

    public async translate(content: string, { from, to }: ITranslateOptions): Promise<string> {
        const service = getFreeTranslationService();
        return service.translate(content, from || 'auto', to || 'zh-CN');
    }

    public link(_content: string, _options: ITranslateOptions): string {
        const last = activeFreeTranslationService?.getLastRoute();
        if (last) {
            return `[${last.label}](${last.homepage})`;
        }
        return '[Free Translate](https://github.com/Henvy-Mango/comment-translate-free-pool)';
    }
}

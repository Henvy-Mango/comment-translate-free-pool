import { getChineseScript, inferSourceLanguage, normalizeLanguageCode } from './languages';

export function hasTranslationContent(text: string): boolean {
    return /\p{L}|\p{N}/u.test(text);
}

function comparable(value: string): string {
    return value.normalize('NFKC').replace(/\s*:\s*/gu, ':').replace(/\s+/gu, ' ').trim();
}

function echoComparable(value: string): string {
    return value
        .normalize('NFKC')
        .replace(/\u200b/gu, '')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .replace(/\s+/gu, ' ')
        .trim();
}

function stripTechnicalTokens(text: string): string {
    return text
        .replace(/https?:\/\/\S+/giu, ' ')
        .replace(/\b[a-z]+(?:[A-Z][a-z0-9]+)+\b/gu, ' ')
        .replace(/\b[a-zA-Z0-9]+(?:_[a-zA-Z0-9]+)+\b/gu, ' ')
        .replace(/`[^`]+`/gu, ' ');
}

export function isLikelyUntranslatedResponse(
    origin: string,
    result: string,
    targetLanguage: string,
): boolean {
    if (!origin.trim() || !result.trim()) {
        return false;
    }
    const target = normalizeLanguageCode(targetLanguage);
    if (!target) {
        return false;
    }
    const sourceNorm = comparable(origin);
    const resultNorm = comparable(result);
    if (sourceNorm !== resultNorm && echoComparable(origin) !== echoComparable(result)) {
        return false;
    }

    const stripped = stripTechnicalTokens(origin);
    if (!/\p{L}/u.test(stripped)) {
        return false;
    }

    const inferred = inferSourceLanguage(stripped);
    if (inferred) {
        const inferredTargetMatch = inferred === target
            || (inferred.startsWith('zh') && target.startsWith('zh'));
        if (inferredTargetMatch) {
            return false;
        }
    }

    const targetIsChinese = Boolean(getChineseScript(target));
    if (targetIsChinese) {
        const hanCount = stripped.match(/\p{Script=Han}/gu)?.length ?? 0;
        const alphaWords = stripped.match(/\b[A-Za-z]{2,}\b/gu) ?? [];
        const hasForeignScript = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Arabic}]/u.test(stripped);
        if (hasForeignScript && hanCount === 0) {
            return true;
        }
        return hanCount === 0 && alphaWords.length >= 3;
    }

    const hanCount = stripped.match(/\p{Script=Han}/gu)?.length ?? 0;
    if (hanCount >= 4 && target === 'en') {
        return true;
    }
    const words = stripped.match(/\p{L}{2,}/gu) ?? [];
    return Boolean(inferred && words.length >= 3);
}

export function isClearlyWrongLanguageResponse(
    origin: string,
    result: string,
    targetLanguage: string,
): boolean {
    if (!origin.trim() || !result.trim()) {
        return false;
    }
    const target = normalizeLanguageCode(targetLanguage);
    if (!target) {
        return false;
    }

    const strippedResult = stripTechnicalTokens(result);
    if (!/\p{L}/u.test(strippedResult)) {
        return false;
    }

    const targetIsChinese = Boolean(getChineseScript(target));
    if (targetIsChinese) {
        const hanCount = strippedResult.match(/\p{Script=Han}/gu)?.length ?? 0;
        const foreignCount = strippedResult.match(/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Arabic}]/gu)?.length ?? 0;
        if (foreignCount >= 2 && (hanCount === 0 || foreignCount > hanCount)) {
            return true;
        }
        return false;
    }

    if (target === 'en') {
        const latinCount = strippedResult.match(/\p{Script=Latin}/gu)?.length ?? 0;
        const nonLatinCount = strippedResult.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Arabic}]/gu)?.length ?? 0;
        if (latinCount === 0 && nonLatinCount >= 4) {
            return true;
        }
    }

    return false;
}

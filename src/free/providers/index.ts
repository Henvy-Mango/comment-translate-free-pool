import type { FreeTranslationProviderId } from '../config';
import { translateBilibiliFree } from './bilibili';
import { translateDoubaoWeb } from './doubaoWeb';
import { translateFreeChineseWeb } from './freeChineseWeb';
import { isKnownUnsupportedApertiumDirection, translateExtraFreeWeb } from './freeExtraWeb';
import { translateOfficialFreeWeb } from './freeOfficialWeb';
import { translateFreeWeb } from './freeWeb';
import { translateGoogle } from './google';
import { translateMicrosoft } from './microsoft';
import { translateMyMemory } from './mymemory';
import type { FreeProviderTranslator } from './types';

export { isKnownUnsupportedApertiumDirection };
export type { FreeProviderRequest, FreeProviderTranslator } from './types';

export const FREE_PROVIDER_TRANSLATORS: Record<FreeTranslationProviderId, FreeProviderTranslator> = {
    microsoft: translateMicrosoft,
    bilibiliFree: translateBilibiliFree,
    transmart: request => translateFreeWeb('transmart', request),
    volcengineFree: request => translateFreeWeb('volcengineFree', request),
    doubaoWeb: translateDoubaoWeb,
    google: translateGoogle,
    youdaoFree: request => translateFreeChineseWeb('youdaoFree', request),
    icibaFree: request => translateFreeChineseWeb('icibaFree', request),
    yandexFree: request => translateFreeWeb('yandexFree', request),
    myMemory: translateMyMemory,
    reversoFree: request => translateExtraFreeWeb('reversoFree', request),
    apertiumFree: request => translateExtraFreeWeb('apertiumFree', request),
    alibabaFree: request => translateOfficialFreeWeb('alibabaFree', request),
    modernMtFree: request => translateOfficialFreeWeb('modernMtFree', request),
    laraFree: request => translateOfficialFreeWeb('laraFree', request),
    lingvanexFree: request => translateOfficialFreeWeb('lingvanexFree', request),
};

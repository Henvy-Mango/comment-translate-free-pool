import type { FreeFallbackLease } from '../fallbackRunner';

export interface FreeProviderRequest {
    text: string;
    from: string;
    to: string;
    signal?: AbortSignal;
    myMemoryEmail?: string;
    lease?: FreeFallbackLease;
    timeoutMs?: number;
}

export type FreeProviderTranslator = (request: FreeProviderRequest) => Promise<string>;

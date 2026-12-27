import type { CdnInvalidation } from '../src/core/modules/cdn-invalidation/cdn-invalidation.js';
import type { SharedCache } from '../src/core/modules/shared-cache/shared-cache.js';

/** CDN の代わり。捨てるよう頼まれたタグを onInvalidate に渡す */
export function fakeCdnInvalidation(
    onInvalidate: (tags: string[]) => void = () => undefined,
): CdnInvalidation {
    const fake: Pick<CdnInvalidation, 'invalidate'> = {
        invalidate: async ({ tags }) => {
            onInvalidate([...tags]);
            return true;
        },
    };
    return fake as CdnInvalidation;
}

/** 共有キャッシュの代わり。前の書き込みは無いものとして答える（CDN は毎回捨てる側になる） */
export function fakeSharedCache(): SharedCache {
    const fake: Pick<SharedCache, 'invalidateAfterWrite' | 'forgetWrite'> = {
        invalidateAfterWrite: async () => new Map(),
        forgetWrite: async () => undefined,
    };
    return fake as SharedCache;
}

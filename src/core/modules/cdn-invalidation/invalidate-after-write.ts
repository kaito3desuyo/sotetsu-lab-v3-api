import type { SharedCache } from '../shared-cache/shared-cache.js';
import type { CdnInvalidation } from './cdn-invalidation.js';
import { isCalendarCacheTag } from './cache-tags.js';

const MINUTE_MS = 60_000;

/** 前の書き込みからこの長さを過ぎていなければ、入力が続いているとみて CDN の失効を省く */
export const CDN_INVALIDATION_SKIP_MS = 30 * MINUTE_MS;

/**
 * 書き込みからこの長さは、client がそのダイヤの画面を CDN に短く（1 分）しか置かない。
 * 失効を省く長さより長くなければならない。省いた書き込みのときに、長く置いた画面が残っていないことを守るため
 */
export const RECENTLY_WRITTEN_MS = 60 * MINUTE_MS;

/**
 * 書き込みのコミットのあとに、古くなった画面の CDN キャッシュと共有キャッシュを捨てる（reject しない）。
 * 共有キャッシュは毎回捨てる。CDN は、そのダイヤへの書き込みが続いている間は最初の 1 回だけ捨てる
 * （失効は月 1,000 件までしか無料でないため。docs/adr/0037-cdn-invalidation-once-per-session.md）。
 * 前の書き込みの時刻が分からないときは捨てる。
 */
export async function invalidateAfterWrite(params: {
    cdnInvalidation: Pick<CdnInvalidation, 'invalidate'>;
    sharedCache: Pick<SharedCache, 'invalidateAfterWrite' | 'forgetWrite'>;
    tags: readonly string[];
}): Promise<void> {
    const now = Date.now();
    let previousWrites: ReadonlyMap<string, number> = new Map();
    try {
        previousWrites = await params.sharedCache.invalidateAfterWrite({
            tags: params.tags,
            now,
        });
    } catch {
        // 時刻が分からないものとして、CDN を捨てる
    }

    const isInputContinuing = (tag: string): boolean => {
        const previous = previousWrites.get(tag);
        return (
            isCalendarCacheTag(tag) &&
            previous !== undefined &&
            now - previous < CDN_INVALIDATION_SKIP_MS
        );
    };
    const tags = params.tags.filter((tag) => !isInputContinuing(tag));
    if (tags.length === 0) {
        return;
    }

    try {
        if (await params.cdnInvalidation.invalidate({ tags })) {
            return;
        }
        // 書き込みの時刻を残すと、続く書き込みが失効を省き、古い画面が長く残る
        await params.sharedCache.forgetWrite({
            tags: tags.filter(isCalendarCacheTag),
        });
    } catch {
        // どちらも reject しない約束。破られても、済んだ書き込みを失敗にしない
    }
}

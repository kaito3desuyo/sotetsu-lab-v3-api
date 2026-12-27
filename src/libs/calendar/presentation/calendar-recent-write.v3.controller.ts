import { Controller, Get, Query } from '@nestjs/common';
import { CACHE_CONTROL } from '../../../core/modules/cache-control/cache-control.constants.js';
import { CacheControl } from '../../../core/modules/cache-control/cache-control.decorator.js';
import { calendarCacheTags } from '../../../core/modules/cdn-invalidation/cache-tags.js';
import { RECENTLY_WRITTEN_MS } from '../../../core/modules/cdn-invalidation/invalidate-after-write.js';
import { SharedCache } from '../../../core/modules/shared-cache/shared-cache.js';
import { RecentWriteQuery } from '../usecase/params/recent-write.query.js';

/**
 * どれかのダイヤが、この 1 時間に書かれたか。client のサーバーが HTML を CDN に置く長さを決めるのに聞く
 * （docs/adr/0037-cdn-invalidation-once-per-session.md）。
 * HTML を描き終えたあとの、トークンを持たない所から呼ぶので、認証を求めない。返すのは真偽だけにする。
 * `/v3/calendars/:id` より先に当たるよう、モジュールでは CalendarV3Controller より前に並べる
 */
@Controller()
export class CalendarRecentWriteV3Controller {
    constructor(private readonly sharedCache: SharedCache) {}

    @Get('/recent-write')
    @CacheControl(CACHE_CONTROL.REALTIME)
    async findRecentWrite(
        @Query() query: RecentWriteQuery,
    ): Promise<{ recentlyWritten: boolean }> {
        return {
            recentlyWritten: await this.sharedCache.isWrittenSince({
                tags: calendarCacheTags(query.calendarIds),
                since: Date.now() - RECENTLY_WRITTEN_MS,
            }),
        };
    }
}

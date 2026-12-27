import { Injectable, Logger } from '@nestjs/common';
import dayjs from 'dayjs';
import {
    calendarCacheTags,
    pastDateCacheTags,
} from '../../../core/modules/cdn-invalidation/cache-tags.js';
import { CdnInvalidation } from '../../../core/modules/cdn-invalidation/cdn-invalidation.js';
import { invalidateAfterWrite } from '../../../core/modules/cdn-invalidation/invalidate-after-write.js';
import { SharedCache } from '../../../core/modules/shared-cache/shared-cache.js';
import { SocketSignal } from '../../../core/modules/socket-signal/socket-signal.js';
import type { TimetableChanges } from '../domain/timetable-policy.domain.js';

/**
 * ダイヤの書き込みのコミットのあとに、関わったカレンダーとその親の画面（と、過ぎた日の画面）を捨てて
 * socket に知らせる。どれかが失敗しても書き込みは成功のまま返す（reject しない）
 */
@Injectable()
export class TimetableCommitEffects {
    private readonly logger = new Logger(TimetableCommitEffects.name);

    constructor(
        private readonly cdnInvalidation: CdnInvalidation,
        private readonly sharedCache: SharedCache,
        private readonly socketSignal: SocketSignal,
    ) {}

    async afterCommit(
        changes: TimetableChanges,
        options: { pastDates?: string[] } = {},
    ): Promise<void> {
        const tags = [
            ...calendarCacheTags(changes.touchedCalendarIds),
            ...pastDateCacheTags({
                dates: options.pastDates ?? [],
                now: dayjs(),
            }),
        ];
        const safe = async (name: string, run: () => Promise<unknown>) => {
            try {
                await run();
            } catch (error) {
                this.logger.error(
                    `${name} に失敗しました（書き込みは成功）`,
                    error instanceof Error ? error.stack : String(error),
                );
            }
        };
        await Promise.all([
            safe('CDN と共有キャッシュの失効', () =>
                invalidateAfterWrite({
                    cdnInvalidation: this.cdnInvalidation,
                    sharedCache: this.sharedCache,
                    tags,
                }),
            ),
            safe('socket への合図', () =>
                this.socketSignal.send({ type: 'timetable' }),
            ),
        ]);
    }
}

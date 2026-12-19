import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { UseCaseError } from '../../../core/classes/custom-error.js';
import { TripCalendarCommand } from '../../trip/infrastructure/commands/trip-calendar.command.js';
import { RegularCalendar, SpecialCalendar } from '../domain/calendar.domain.js';
import {
    TimetablePolicy,
    type TimetableChanges,
} from '../domain/timetable-policy.domain.js';
import { CalendarDateCommand } from '../infrastructure/command/calendar-date.command.js';
import { CalendarRepository } from '../infrastructure/repositories/calendar.repository.js';
import { CalendarDateDetailsDto } from './dtos/calendar-date-details.dto.js';
import { persistTimetableChanges } from './persist-timetable-changes.js';
import { TimetableCommitEffects } from './timetable-commit-effects.js';
import { TimetableSnapshotLoader } from './timetable-snapshot.loader.js';
import { lockTimetableWrites } from './timetable-write-lock.js';

/**
 * 定期の行・臨時の運転日に、日付をまとめて足す・消す。どちらも 1 トランザクションで、
 * ロック → 種類を見る → snapshot → TimetablePolicy → 書く の順。失効と socket への合図はコミットのあとだけ。
 */
@Injectable()
export class CalendarDatesV3Service {
    constructor(
        private readonly dataSource: DataSource,
        private readonly calendarRepository: CalendarRepository,
        private readonly snapshotLoader: TimetableSnapshotLoader,
        private readonly tripCalendarCommand: TripCalendarCommand,
        private readonly calendarDateCommand: CalendarDateCommand,
        private readonly commitEffects: TimetableCommitEffects,
    ) {}

    async addDates(
        calendarId: string,
        items: { date: string; memo?: string }[],
    ): Promise<CalendarDateDetailsDto[]> {
        const dates = items.map((i) => i.date);
        const { rows, changes } = await this.dataSource.transaction(
            async (manager) => {
                const snapshot = await this.#lockAndLoad(
                    manager,
                    calendarId,
                    dates,
                );
                const changes = TimetablePolicy.addDates(snapshot, {
                    calendarId,
                    dates,
                });
                await this.#persist(manager, changes);
                const memos = items.flatMap((i) =>
                    i.memo === undefined
                        ? []
                        : [{ date: i.date, memo: i.memo }],
                );
                if (memos.length > 0) {
                    await this.calendarDateCommand.setMemos(
                        manager,
                        calendarId,
                        memos,
                    );
                }
                const rows = await this.calendarDateCommand.findRowsByKeys(
                    manager,
                    calendarId,
                    dates,
                );
                return { rows, changes };
            },
        );
        await this.commitEffects.afterCommit(changes, { pastDates: dates });
        return rows;
    }

    async removeDates(calendarId: string, dates: string[]): Promise<void> {
        const changes = await this.dataSource.transaction(async (manager) => {
            const snapshot = await this.#lockAndLoad(
                manager,
                calendarId,
                dates,
            );
            const changes = TimetablePolicy.removeDates(snapshot, {
                calendarId,
                dates,
            });
            await this.#persist(manager, changes);
            return changes;
        });
        await this.commitEffects.afterCommit(changes, { pastDates: dates });
    }

    /** ロック → 種類を見る → snapshot。定期なら自分、臨時なら親の id で読む */
    async #lockAndLoad(
        manager: EntityManager,
        calendarId: string,
        dates: string[],
    ) {
        await lockTimetableWrites(manager);
        const calendar = await this.calendarRepository.findById(
            manager,
            calendarId,
        );
        if (!calendar) {
            throw new UseCaseError('カレンダーが見つかりません', {
                calendarId,
            });
        }
        let regularIds: string[];
        if (calendar instanceof RegularCalendar) {
            regularIds = [calendar.id.value];
        } else if (calendar instanceof SpecialCalendar) {
            regularIds = [...calendar.props.parentIds];
        } else {
            throw new UseCaseError('運休日つきダイヤには日付を書けません', {
                calendarId,
            });
        }
        return this.snapshotLoader.load(manager, regularIds, { dates });
    }

    #persist(manager: EntityManager, changes: TimetableChanges): Promise<void> {
        return persistTimetableChanges(
            manager,
            {
                calendarRepository: this.calendarRepository,
                tripCalendarCommand: this.tripCalendarCommand,
            },
            changes,
        );
    }
}

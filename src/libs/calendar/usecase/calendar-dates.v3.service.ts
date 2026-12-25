import { ConflictException, Injectable } from '@nestjs/common';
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
import { persistTimetableChanges } from './persist-timetable-changes.js';
import { TimetableCommitEffects } from './timetable-commit-effects.js';
import { TimetableSnapshotLoader } from './timetable-snapshot.loader.js';
import { lockTimetableWrites } from './timetable-write-lock.js';

/**
 * 定期の行・臨時の運転日に、日付を一覧どおりに置き換える。1 トランザクションで、
 * ロック → 種類を見る → 今の行 → snapshot → TimetablePolicy → 書く の順。失効と socket への合図はコミットのあとだけ。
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

    /**
     * そのダイヤの日付を、渡した一覧どおりにする。今の行と比べて、足す日・消す日・memo が変わる日を出し、
     * 1 トランザクションで書く。検査（TimetablePolicy）は書き終えた後の状態に対して 1 回だけ。
     * memo を省くか null にした日は memo を空にする。変わる日が無ければ何も書かず、失効もしない。
     * expectedDates（client が読んだときの一覧）を渡すと、ロックの中で読んだ今の行と比べ、違えば 409 で断る
     * （読んでから送るまでに別の人が書いた日を消さないため・ADR-0033）
     */
    async replaceDates(
        calendarId: string,
        items: { date: string; memo?: string | null }[],
        expectedDates?: { date: string; memo?: string | null }[],
    ): Promise<void> {
        const dates = items.map((i) => i.date);
        const result = await this.dataSource.transaction(async (manager) => {
            const regularIds = await this.#lockAndFindParents(
                manager,
                calendarId,
            );
            const current = await this.calendarDateCommand.findRowsByCalendarId(
                manager,
                calendarId,
            );
            if (expectedDates && !sameRows(current, expectedDates)) {
                throw new ConflictException(
                    '日付が、読み込んだあとにほかの人に変えられています。読み込み直してください',
                );
            }
            const currentMemos = new Map(current.map((r) => [r.date, r.memo]));
            const wanted = new Set(dates);
            const added = dates.filter((d) => !currentMemos.has(d));
            const removed = current
                .map((r) => r.date)
                .filter((d) => !wanted.has(d));
            const memoChanges = items.flatMap((i) => {
                const memo = i.memo ?? null;
                return memo === (currentMemos.get(i.date) ?? null)
                    ? []
                    : [{ date: i.date, memo }];
            });
            const snapshot = await this.snapshotLoader.load(
                manager,
                regularIds,
                { dates: [...new Set([...dates, ...currentMemos.keys()])] },
            );
            const policyChanges = TimetablePolicy.replaceDates(snapshot, {
                calendarId,
                dates,
            });
            // memo だけの変更では行の中身が変わらず、policy はそのダイヤを触ったと数えない
            const changes: TimetableChanges =
                memoChanges.length > 0
                    ? {
                          ...policyChanges,
                          touchedCalendarIds: [
                              ...new Set([
                                  ...policyChanges.touchedCalendarIds,
                                  calendarId,
                              ]),
                          ],
                      }
                    : policyChanges;
            if (
                added.length === 0 &&
                removed.length === 0 &&
                memoChanges.length === 0
            ) {
                return null;
            }
            await this.#persist(manager, changes);
            if (memoChanges.length > 0) {
                await this.calendarDateCommand.setMemos(
                    manager,
                    calendarId,
                    memoChanges,
                );
            }
            return {
                changes,
                pastDates: [
                    ...new Set([
                        ...added,
                        ...removed,
                        ...memoChanges.map((m) => m.date),
                    ]),
                ],
            };
        });
        if (result) {
            await this.commitEffects.afterCommit(result.changes, {
                pastDates: result.pastDates,
            });
        }
    }

    /** ロック → 種類を見る。snapshot を読む定期の id を返す（定期なら自分、臨時なら親） */
    async #lockAndFindParents(
        manager: EntityManager,
        calendarId: string,
    ): Promise<string[]> {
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
        if (calendar instanceof RegularCalendar) {
            return [calendar.id.value];
        }
        if (calendar instanceof SpecialCalendar) {
            return [...calendar.props.parentIds];
        }
        throw new UseCaseError('運休日つきダイヤには日付を書けません', {
            calendarId,
        });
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

/** 日付と memo の組が同じか（並びは見ない。memo の省略と null は同じ） */
function sameRows(
    current: readonly { date: string; memo: string | null }[],
    expected: readonly { date: string; memo?: string | null }[],
): boolean {
    const key = (rows: readonly { date: string; memo?: string | null }[]) =>
        JSON.stringify(
            rows
                .map((r) => [r.date, r.memo ?? null] as const)
                .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        );
    return key(current) === key(expected);
}

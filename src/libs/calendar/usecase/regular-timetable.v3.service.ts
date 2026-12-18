import { Injectable } from '@nestjs/common';
import dayjs from 'dayjs';
import { DataSource, EntityManager } from 'typeorm';
import { UseCaseError } from '../../../core/classes/custom-error.js';
import { UnexpectedError } from '../../../core/classes/unexpected-error.js';
import { getBaseDate } from '../../../core/utils/datetime.js';
import { OperationCommand } from '../../operation/infrastructure/commands/operation.command.js';
import { TripCalendarCommand } from '../../trip/infrastructure/commands/trip-calendar.command.js';
import type { RegularCalendar } from '../domain/calendar.domain.js';
import {
    TimetablePolicy,
    type RevisionOutcome,
    type TimetableChanges,
} from '../domain/timetable-policy.domain.js';
import {
    findCurrentPair,
    findRevision,
    type RevisionPair,
} from '../domain/regular-revision.js';
import { CalendarDateCommand } from '../infrastructure/command/calendar-date.command.js';
import { CalendarRepository } from '../infrastructure/repositories/calendar.repository.js';
import { CreateRevisionDto } from './dtos/create-revision.dto.js';
import { MoveRevisionDto } from './dtos/move-revision.dto.js';
import { RevisionResultDto } from './dtos/revision-result.dto.js';
import { persistTimetableChanges } from './persist-timetable-changes.js';
import { TimetableCommitEffects } from './timetable-commit-effects.js';
import { TimetableSnapshotLoader } from './timetable-snapshot.loader.js';
import { lockTimetableWrites } from './timetable-write-lock.js';

const idsOf = (pair: RevisionPair) => ({
    weekdayId: pair.weekday.id.value,
    holidayId: pair.holiday.id.value,
});

const listOf = (pair: RevisionPair): RegularCalendar[] => [
    pair.weekday,
    pair.holiday,
];

/** from から to まで（両端を含む）の日。to が from より前なら逆向きに数える */
function datesBetween(a: string, b: string): string[] {
    const [from, to] = a <= b ? [a, b] : [b, a];
    const dates: string[] = [];
    const end = new Date(`${to}T00:00:00Z`).getTime();
    for (
        let t = new Date(`${from}T00:00:00Z`).getTime();
        t <= end;
        t += 24 * 60 * 60 * 1000
    ) {
        dates.push(new Date(t).toISOString().slice(0, 10));
    }
    return dates;
}

/** 改正の日を 1 回で動かせる幅（日数）。読む日の数がこれで決まる */
const MAX_MOVE_DAYS = 366;

/**
 * 定期ダイヤの改正（平日・土休日の組）の書き込み。どれも 1 トランザクションで、
 * 最初に書き込みの直列化のロック → 定期を読む → 組の id で snapshot（定期を FOR UPDATE）→ TimetablePolicy → 書く の順。
 * 失効と socket への合図はコミットのあとだけ。
 */
@Injectable()
export class RegularTimetableV3Service {
    constructor(
        private readonly dataSource: DataSource,
        private readonly calendarRepository: CalendarRepository,
        private readonly snapshotLoader: TimetableSnapshotLoader,
        private readonly tripCalendarCommand: TripCalendarCommand,
        private readonly operationCommand: OperationCommand,
        private readonly calendarDateCommand: CalendarDateCommand,
        private readonly commitEffects: TimetableCommitEffects,
    ) {}

    async createRevision(dto: CreateRevisionDto): Promise<RevisionResultDto> {
        const { changes, revision } = await this.dataSource.transaction(
            async (manager) => {
                await lockTimetableWrites(manager);
                const regulars =
                    await this.calendarRepository.findRegulars(manager);
                const current = findCurrentPair(regulars);
                // 今の組の行の日に有効な臨時も読む（改正で期間を計算し直すため）
                const dates = listOf(current).flatMap((r) =>
                    r.props.rows
                        .filter(
                            (row) =>
                                r.props.rule.startDate === null ||
                                row.date >= r.props.rule.startDate,
                        )
                        .map((row) => row.date),
                );
                const snapshot = await this.snapshotLoader.load(
                    manager,
                    listOf(current).map((r) => r.id.value),
                    { dates: [...new Set(dates)] },
                );
                const result = TimetablePolicy.createRevision(snapshot, {
                    currentIds: idsOf(current),
                    startDate: dto.startDate,
                    today: this.#today(),
                    copyOperations: dto.copyOperations,
                    copyHolidays: dto.copyHolidays,
                });
                await this.#persist(manager, result.changes);
                await this.operationCommand.insertMany(
                    manager,
                    result.changes.operationsToCreate ?? [],
                );
                await this.#copyMemos(manager, result.changes);
                return result;
            },
        );
        await this.commitEffects.afterCommit(changes);
        const written = changes.operationsToCreate ?? [];
        return this.#toResult(
            revision,
            (id) => written.filter((o) => o.calendarId === id).length,
        );
    }

    async moveRevision(
        startDate: string,
        dto: MoveRevisionDto,
    ): Promise<RevisionResultDto> {
        const gapDays = Math.abs(
            (new Date(`${dto.startDate}T00:00:00Z`).getTime() -
                new Date(`${startDate}T00:00:00Z`).getTime()) /
                86_400_000,
        );
        if (gapDays > MAX_MOVE_DAYS) {
            throw new UseCaseError('改正の日は 1 年より大きく動かせません', {
                from: startDate,
                to: dto.startDate,
            });
        }
        const { changes, revision, operationCounts } =
            await this.dataSource.transaction(async (manager) => {
                await lockTimetableWrites(manager);
                const regulars =
                    await this.calendarRepository.findRegulars(manager);
                const found = findRevision(regulars, startDate);
                const snapshot = await this.snapshotLoader.load(
                    manager,
                    [...listOf(found.latest), ...listOf(found.previous)].map(
                        (r) => r.id.value,
                    ),
                    { dates: datesBetween(startDate, dto.startDate) },
                );
                const result = TimetablePolicy.moveRevision(snapshot, {
                    latestIds: idsOf(found.latest),
                    previousIds: idsOf(found.previous),
                    from: startDate,
                    to: dto.startDate,
                    today: this.#today(),
                });
                await this.#persist(manager, result.changes);
                await this.#copyMemos(manager, result.changes);
                return {
                    ...result,
                    operationCounts: snapshot.operationNumbers,
                };
            });
        await this.commitEffects.afterCommit(changes);
        return this.#toResult(
            revision,
            (id) => operationCounts.get(id)?.length ?? 0,
        );
    }

    async cancelRevision(startDate: string): Promise<void> {
        const changes = await this.dataSource.transaction(async (manager) => {
            await lockTimetableWrites(manager);
            const regulars =
                await this.calendarRepository.findRegulars(manager);
            const found = findRevision(regulars, startDate);
            const snapshot = await this.snapshotLoader.load(
                manager,
                [...listOf(found.latest), ...listOf(found.previous)].map(
                    (r) => r.id.value,
                ),
            );
            // snapshot のあとで、消す 2 行の運用を FOR UPDATE で押さえてから数える
            // （押さえないと、数えたあとに目撃が投稿されて、消すときに外部キー違反になる）
            const operationIds: string[] = [];
            for (const r of listOf(found.latest)) {
                operationIds.push(
                    ...(await this.operationCommand.findIdsByCalendarId(
                        manager,
                        r.id.value,
                        { lock: true },
                    )),
                );
            }
            let tripCount = 0;
            for (const r of listOf(found.latest)) {
                const usage = await this.calendarRepository.countUsage(
                    manager,
                    r.id.value,
                );
                tripCount += usage.tripCount;
            }
            const sightingCount =
                await this.operationCommand.countSightingsByOperationIds(
                    manager,
                    operationIds,
                );
            const tripOperationListCount =
                await this.operationCommand.countTripOperationListsByOperationIds(
                    manager,
                    operationIds,
                );
            const result = TimetablePolicy.cancelRevision(snapshot, {
                latestIds: idsOf(found.latest),
                previousIds: idsOf(found.previous),
                startDate,
                today: this.#today(),
                usage: { tripCount, tripOperationListCount, sightingCount },
            });
            await this.operationCommand.deleteByIds(manager, operationIds);
            await this.#persist(manager, result);
            return result;
        });
        await this.commitEffects.afterCommit(changes);
    }

    #today(): string {
        return getBaseDate(dayjs()).format('YYYY-MM-DD');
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

    async #copyMemos(
        manager: EntityManager,
        changes: TimetableChanges,
    ): Promise<void> {
        for (const copy of changes.calendarDateMemoCopies ?? []) {
            await this.calendarDateCommand.copyMemos(manager, copy);
        }
    }

    #toResult(
        revision: RevisionOutcome,
        operationCountOf: (calendarId: string) => number,
    ): RevisionResultDto {
        return {
            created: revision.created.map((r) => ({
                calendarId: r.id.value,
                calendarName: r.props.calendarName,
                dayPattern: r.dayPattern(),
                startDate: this.#required(r.props.rule.startDate, r),
                endDate: r.props.rule.endDate,
                operationCount: operationCountOf(r.id.value),
            })),
            ended: revision.ended.map((r) => ({
                calendarId: r.id.value,
                calendarName: r.props.calendarName,
                endDate: this.#required(r.props.rule.endDate, r),
            })),
            copiedHolidayDates: revision.copiedHolidayDates,
        };
    }

    #required(value: string | null, calendar: RegularCalendar): string {
        if (value === null) {
            throw new UnexpectedError('改正の日が空です', {
                calendarId: calendar.id.value,
            });
        }
        return value;
    }
}

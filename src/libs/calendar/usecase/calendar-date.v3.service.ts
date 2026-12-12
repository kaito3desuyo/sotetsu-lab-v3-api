import { Injectable } from '@nestjs/common';
import dayjs from 'dayjs';
import { DataSource, EntityManager } from 'typeorm';
import { UseCaseError } from '../../../core/classes/custom-error.js';
import { UnexpectedError } from '../../../core/classes/unexpected-error.js';
import {
    calendarCacheTags,
    pastDateCacheTags,
} from '../../../core/modules/cdn-invalidation/cache-tags.js';
import { CdnInvalidation } from '../../../core/modules/cdn-invalidation/cdn-invalidation.js';
import { SharedCache } from '../../../core/modules/shared-cache/shared-cache.js';
import { SocketSignal } from '../../../core/modules/socket-signal/socket-signal.js';
import { parseFieldsOnly } from '../../../core/utils/selection/parse-selection.js';
import { serializeSelection } from '../../../core/utils/selection/serialize-selection.js';
import { TripCalendarCommand } from '../../trip/infrastructure/commands/trip-calendar.command.js';
import { RegularCalendar } from '../domain/calendar.domain.js';
import {
    TimetablePolicy,
    type TimetableChanges,
    type TimetableSnapshot,
} from '../domain/timetable-policy.domain.js';
import { CalendarDateCommand } from '../infrastructure/command/calendar-date.command.js';
import { CalendarDateModel } from '../infrastructure/models/calendar-date.model.js';
import { CalendarDateQuery } from '../infrastructure/queries/calendar-date.query.js';
import { CalendarRepository } from '../infrastructure/repositories/calendar.repository.js';
import { CALENDAR_DATE_SELECTION_TREE } from './calendar-selection.js';
import { CalendarDateDetailsDto } from './dtos/calendar-date-details.dto.js';
import { persistTimetableChanges } from './persist-timetable-changes.js';
import { TimetableSnapshotLoader } from './timetable-snapshot.loader.js';
import { lockTimetableWrites } from './timetable-write-lock.js';

@Injectable()
export class CalendarDateV3Service {
    constructor(
        private readonly calendarDateQuery: CalendarDateQuery,
        private readonly calendarDateCommand: CalendarDateCommand,
        private readonly cdnInvalidation: CdnInvalidation,
        private readonly sharedCache: SharedCache,
        private readonly socketSignal: SocketSignal,
        private readonly dataSource: DataSource,
        private readonly calendarRepository: CalendarRepository,
        private readonly snapshotLoader: TimetableSnapshotLoader,
        private readonly tripCalendarCommand: TripCalendarCommand,
    ) {}

    /** `fields` があれば選んだ列だけを返す（docs/adr/0010-v3-include-and-fields.md） */
    async findMany(params: {
        calendarId?: string;
        from?: string;
        to?: string;
        include?: unknown;
        fields?: unknown;
    }): Promise<CalendarDateDetailsDto[] | Record<string, unknown>[]> {
        const { calendarId, from, to, include, fields } = params;
        const selection = parseFieldsOnly(
            { include, fields },
            CALENDAR_DATE_SELECTION_TREE,
        );
        const result = await this.calendarDateQuery.findMany({
            calendarId,
            from,
            to,
        });
        if (!selection) return result;
        return result.map((o) =>
            serializeSelection(o, CALENDAR_DATE_SELECTION_TREE, selection),
        );
    }

    /**
     * 定期の運行日例外を足す。TimetablePolicy を通すので、子の運休日つきの calendar_dates にも写る。
     * 臨時・運休日つきの運転日は臨時ダイヤの口（/v3/special-timetables）で書く。
     */
    async create(params: {
        calendarId: string;
        date: string;
        exceptionType: CalendarDateModel['exceptionType'];
        memo?: string | null;
    }): Promise<CalendarDateDetailsDto> {
        const { calendarId, date, exceptionType, memo } = params;
        const { result, changes } = await this.dataSource.transaction(
            async (manager) => {
                await lockTimetableWrites(manager);
                await this.#assertRegular(manager, calendarId);
                const snapshot = await this.snapshotLoader.load(
                    manager,
                    [calendarId],
                    { dates: [date] },
                );
                const regular = this.#findRegular(snapshot, calendarId);
                if (regular.props.rows.some((r) => r.date === date)) {
                    throw new UseCaseError(
                        '同一カレンダー・同一日付の運行日例外は既に登録されています',
                        { calendarId, date },
                    );
                }
                const changes = TimetablePolicy.replaceRegularRows(
                    snapshot,
                    calendarId,
                    [
                        ...regular.props.rows.map((r) => ({ ...r })),
                        { date, exceptionType },
                    ],
                );
                await persistTimetableChanges(
                    manager,
                    {
                        calendarRepository: this.calendarRepository,
                        tripCalendarCommand: this.tripCalendarCommand,
                    },
                    changes,
                );
                if (memo !== undefined && memo !== null) {
                    await this.calendarDateCommand.setMemo(
                        manager,
                        { calendarId, date },
                        memo,
                    );
                }
                const row = await this.calendarDateCommand.findRowByKey(
                    manager,
                    { calendarId, date },
                );
                if (!row) {
                    throw new UnexpectedError(
                        '書いた運行日例外が読み直せません',
                        { calendarId, date },
                    );
                }
                return { result: row, changes };
            },
        );
        await this.#invalidate(changes, date);
        return result;
    }

    async deleteOneById(params: { id: string }): Promise<void> {
        const { id } = params;
        const { date, changes } = await this.dataSource.transaction(
            async (manager) => {
                await lockTimetableWrites(manager);
                const row = await this.calendarDateCommand.findRowById(
                    manager,
                    id,
                );
                if (!row) {
                    throw new UseCaseError(
                        '指定された運行日例外が見つかりません',
                        { id },
                    );
                }
                await this.#assertRegular(manager, row.calendarId);
                const snapshot = await this.snapshotLoader.load(
                    manager,
                    [row.calendarId],
                    { dates: [row.date] },
                );
                const regular = this.#findRegular(snapshot, row.calendarId);
                const changes = TimetablePolicy.replaceRegularRows(
                    snapshot,
                    row.calendarId,
                    regular.props.rows
                        .filter((r) => r.date !== row.date)
                        .map((r) => ({ ...r })),
                );
                await persistTimetableChanges(
                    manager,
                    {
                        calendarRepository: this.calendarRepository,
                        tripCalendarCommand: this.tripCalendarCommand,
                    },
                    changes,
                );
                return { date: row.date, changes };
            },
        );
        await this.#invalidate(changes, date);
    }

    async #assertRegular(
        manager: EntityManager,
        calendarId: string,
    ): Promise<void> {
        const calendar = await this.calendarRepository.findById(
            manager,
            calendarId,
        );
        if (!calendar) {
            throw new UseCaseError('カレンダーが見つかりません', {
                calendarId,
            });
        }
        if (!(calendar instanceof RegularCalendar)) {
            throw new UseCaseError(
                '臨時・運休日つきの運転日は臨時ダイヤの口で書きます',
                { calendarId },
            );
        }
    }

    #findRegular(
        snapshot: TimetableSnapshot,
        calendarId: string,
    ): RegularCalendar {
        const regular = snapshot.regulars.find(
            (r) => r.id.value === calendarId,
        );
        if (!regular) {
            throw new UseCaseError('定期のカレンダーが見つかりません', {
                calendarId,
            });
        }
        return regular;
    }

    /**
     * そのダイヤの画面を捨てる（関わったカレンダーとその親・子の運休日つき）。
     * 過ぎた日の行なら、その日の過去の運用情報（sighting-date のタグ）も捨てる
     * （過去の運用情報は、その日のダイヤを calendar_dates も見て引くため）。
     * コミットのあとだけ呼ぶ。
     */
    async #invalidate(changes: TimetableChanges, date: string): Promise<void> {
        const tags = [
            ...calendarCacheTags(changes.touchedCalendarIds),
            ...pastDateCacheTags({ dates: [date], now: dayjs() }),
        ];
        await Promise.all([
            this.cdnInvalidation.invalidate({ tags }),
            this.sharedCache.invalidate({ tags }),
            this.socketSignal.send({ type: 'timetable' }),
        ]);
    }
}

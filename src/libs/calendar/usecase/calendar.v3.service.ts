import { Injectable } from '@nestjs/common';
import { parseFieldsOnly } from '../../../core/utils/selection/parse-selection.js';
import { serializeSelection } from '../../../core/utils/selection/serialize-selection.js';
import type { CalendarKind } from '../domain/calendar-kind.js';
import { SpecialTimetableQuery } from '../infrastructure/queries/special-timetable.query.js';
import {
    alignHolidays,
    type HolidayEntry,
} from '../domain/holiday-alignment.js';
import { CalendarQuery } from '../infrastructure/queries/calendar.query.js';
import { CALENDAR_SELECTION_TREE } from './calendar-selection.js';
import { ActiveCalendarDto } from './dtos/active-calendar.dto.js';
import { CalendarDetailsDto } from './dtos/calendar-details.dto.js';
import type { RegularTimetableDto } from './dtos/regular-timetable.dto.js';
import type { SpecialTimetableDetailsDto } from './dtos/special-timetable-details.dto.js';

/**
 * `GET /:id` の応答。種類（kind）を足し、臨時なら臨時ダイヤの詳細も足す。運休日つきなら親のダイヤ
 * （parentCalendarIds）だけを足す（足すだけで、既存の項目は変えない）
 */
export type CalendarWithKindDto = CalendarDetailsDto & {
    kind: CalendarKind;
} & Partial<
        Pick<
            SpecialTimetableDetailsDto,
            | 'parentCalendarIds'
            | 'operationMode'
            | 'operatingDates'
            | 'replacedTripIds'
        >
    >;

@Injectable()
export class CalendarV3Service {
    constructor(
        private readonly calendarQuery: CalendarQuery,
        private readonly specialTimetableQuery: SpecialTimetableQuery,
    ) {}

    /** `fields` があれば選んだ列だけを返す（docs/adr/0010-v3-include-and-fields.md） */
    async findMany(params: {
        serviceName?: string;
        include?: unknown;
        fields?: unknown;
    }): Promise<CalendarDetailsDto[] | Record<string, unknown>[]> {
        const { serviceName, include, fields } = params;
        const selection = parseFieldsOnly(
            { include, fields },
            CALENDAR_SELECTION_TREE,
        );
        const result = await this.calendarQuery.findManyByServiceName({
            serviceName,
        });
        if (!selection) return result;
        return result.map((o) =>
            serializeSelection(o, CALENDAR_SELECTION_TREE, selection),
        );
    }

    async findOne(params: {
        id: string;
        include?: unknown;
        fields?: unknown;
    }): Promise<CalendarWithKindDto | Record<string, unknown> | null> {
        const { id, include, fields } = params;
        const selection = parseFieldsOnly(
            { include, fields },
            CALENDAR_SELECTION_TREE,
        );
        const result = await this.calendarQuery.findOneById({ id });
        if (!result) return null;
        // fields で列を選んだときは、選んだ列だけを返す（kind も臨時の詳細も足さない）
        if (selection) {
            return serializeSelection(
                result,
                CALENDAR_SELECTION_TREE,
                selection,
            );
        }
        const special = await this.specialTimetableQuery.findOneById(id);
        if (special) {
            return {
                ...result,
                kind: 'special',
                parentCalendarIds: special.parentCalendarIds,
                operationMode: special.operationMode,
                operatingDates: special.operatingDates,
                replacedTripIds: special.replacedTripIds,
            };
        }
        const kind = await this.calendarQuery.findKindById({ id });
        // 運休日つきは親（運休させる元の定期）も返す。client の列車の編集画面は、親の運用を選択肢に出す
        if (kind === 'cancellable') {
            const source = await this.calendarQuery.findOneSpecialDaySource({
                id,
            });
            return {
                ...result,
                kind,
                parentCalendarIds: source.parentCalendarIds,
            };
        }
        return { ...result, kind };
    }

    async findOneBySpecificDate(params: {
        date: string;
        include?: unknown;
        fields?: unknown;
    }): Promise<CalendarDetailsDto | Record<string, unknown> | undefined> {
        const { date, include, fields } = params;
        const selection = parseFieldsOnly(
            { include, fields },
            CALENDAR_SELECTION_TREE,
        );
        const result = await this.calendarQuery.findOneBySpecificDate({
            date,
        });
        if (!selection || !result) return result;
        return serializeSelection(result, CALENDAR_SELECTION_TREE, selection);
    }

    async findManyActiveBySpecificDate(params: {
        date: string;
    }): Promise<ActiveCalendarDto[]> {
        return this.calendarQuery.findManyActiveBySpecificDate({
            date: params.date,
        });
    }

    /** 定期ダイヤの一覧（曜日の形・運用と列車の数・子の id つき） */
    async findManyRegular(): Promise<RegularTimetableDto[]> {
        return this.calendarQuery.findManyRegular();
    }

    /** 平日・土休日ダイヤの祝日を、from〜to の日ごとに突き合わせる */
    async findHolidays(params: {
        from: string;
        to: string;
    }): Promise<HolidayEntry[]> {
        const { from, to } = params;
        const { calendars, rows } = await this.calendarQuery.findHolidaySources(
            { from, to },
        );
        return alignHolidays({ calendars, rows, from, to });
    }
}

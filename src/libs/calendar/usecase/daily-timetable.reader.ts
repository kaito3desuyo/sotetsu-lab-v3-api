import { Injectable } from '@nestjs/common';
import { resolveDailyOperationCalendarIds } from '../domain/daily-operation-calendars.js';
import { CalendarQuery } from '../infrastructure/queries/calendar.query.js';
import type { ActiveCalendarDto } from './dtos/active-calendar.dto.js';

export type DailyTimetable = {
    date: string;
    /** その日に有効な定期。startDate の新しい順 */
    regulars: ActiveCalendarDto[];
    /** 列車を取るカレンダー（その日に有効なもの全部）。昇順 */
    tripCalendarIds: string[];
    /** 運用を取るカレンダー。昇順 */
    operationCalendarIds: string[];
};

/** 日付から、その日に列車と運用を取るカレンダーの組を決める。 */
@Injectable()
export class DailyTimetableReader {
    constructor(private readonly calendarQuery: CalendarQuery) {}

    /** 有効なカレンダーが 1 つも無ければ null */
    async resolve(date: string): Promise<DailyTimetable | null> {
        const active = await this.calendarQuery.findManyActiveBySpecificDate({
            date,
        });
        if (active.length === 0) {
            return null;
        }

        const regulars = active
            .filter((calendar) => calendar.kind === 'regular')
            .sort((a, b) =>
                a.startDate === b.startDate
                    ? 0
                    : a.startDate < b.startDate
                      ? 1
                      : -1,
            );

        return {
            date,
            regulars,
            tripCalendarIds: [...new Set(active.map((c) => c.id))].sort(),
            operationCalendarIds: resolveDailyOperationCalendarIds(active),
        };
    }
}

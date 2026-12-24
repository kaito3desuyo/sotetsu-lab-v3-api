import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import type { OperationMode } from '../domain/calendar-kind.js';
import type { CalendarQuery } from '../infrastructure/queries/calendar.query.js';
import { ActiveCalendarDto } from './dtos/active-calendar.dto.js';
import { DailyTimetableReader } from './daily-timetable.reader.js';

function calendar(params: {
    id: string;
    kind: ActiveCalendarDto['kind'];
    startDate?: string;
    parentCalendarIds?: string[];
    operationMode?: OperationMode | null;
}): ActiveCalendarDto {
    return Object.assign(new ActiveCalendarDto(), {
        id: params.id,
        startDate: params.startDate ?? '2026-03-14',
        kind: params.kind,
        parentCalendarIds: params.parentCalendarIds ?? [],
        operationMode: params.operationMode ?? null,
    });
}

function createReader(active: ActiveCalendarDto[]) {
    const query = {
        findManyActiveBySpecificDate: vi.fn().mockResolvedValue(active),
    };
    return {
        query,
        reader: new DailyTimetableReader(query as unknown as CalendarQuery),
    };
}

describe('DailyTimetableReader', () => {
    it('有効なカレンダーが無ければ null', async () => {
        const { reader, query } = createReader([]);
        await expect(reader.resolve('2026-12-12')).resolves.toBeNull();
        expect(query.findManyActiveBySpecificDate).toHaveBeenCalledWith({
            date: '2026-12-12',
        });
    });

    it('定期・append の臨時・運休日つきから 3 つの組を作る', async () => {
        const { reader } = createReader([
            calendar({ id: 'R', kind: 'regular' }),
            calendar({
                id: 'A',
                kind: 'special',
                parentCalendarIds: ['R'],
                operationMode: 'append',
            }),
            calendar({
                id: 'C',
                kind: 'cancellable',
                parentCalendarIds: ['R'],
            }),
        ]);
        const result = await reader.resolve('2026-12-12');
        expect(result?.date).toBe('2026-12-12');
        expect(result?.tripCalendarIds).toEqual(['A', 'C', 'R']);
        expect(result?.operationCalendarIds).toEqual(['A', 'R']);
        expect(result?.regulars.map((c) => c.id)).toEqual(['R']);
        expect(result?.specialCalendarIds).toEqual(['A']);
    });

    it('定期が複数なら startDate の新しい方が先', async () => {
        const { reader } = createReader([
            calendar({ id: 'OLD', kind: 'regular', startDate: '2026-03-14' }),
            calendar({ id: 'NEW', kind: 'regular', startDate: '2027-03-13' }),
        ]);
        const result = await reader.resolve('2027-04-01');
        expect(result?.regulars[0].id).toBe('NEW');
    });

    it('入力が id の昇順でなくても、tripCalendarIds と operationCalendarIds は昇順', async () => {
        const { reader } = createReader([
            calendar({ id: 'R', kind: 'regular' }),
            calendar({
                id: 'C',
                kind: 'cancellable',
                parentCalendarIds: ['R'],
            }),
            calendar({
                id: 'A',
                kind: 'special',
                parentCalendarIds: ['R'],
                operationMode: 'append',
            }),
        ]);
        const result = await reader.resolve('2026-12-12');
        expect(result?.tripCalendarIds).toEqual(['A', 'C', 'R']);
        expect(result?.operationCalendarIds).toEqual(['A', 'R']);
    });

    it('同じ id が 2 回入っても重ならない', async () => {
        const { reader } = createReader([
            calendar({ id: 'R', kind: 'regular' }),
            calendar({ id: 'R', kind: 'regular' }),
        ]);
        const result = await reader.resolve('2026-12-12');
        expect(result?.tripCalendarIds).toEqual(['R']);
        expect(result?.operationCalendarIds).toEqual(['R']);
    });
});

import { describe, expect, it } from 'vitest';
import {
    alignHolidays,
    type HolidaySourceCalendar,
    type HolidaySourceRow,
} from './holiday-alignment.js';

const W: HolidaySourceCalendar = { id: 'W', dayPattern: 'weekday', startDate: '2026-03-14', endDate: null };
const H: HolidaySourceCalendar = { id: 'H', dayPattern: 'holiday', startDate: '2026-03-14', endDate: null };
const row = (
    calendarId: string,
    date: string,
    exceptionType: 1 | 2,
    memo: string | null = null,
): HolidaySourceRow => ({ calendarId, calendarDateId: `${calendarId}-${date}`, date, exceptionType, memo });
const range = { from: '2026-01-01', to: '2027-12-31' };

describe('alignHolidays', () => {
    it('aligned: 平日が 2・土休日が 1', () => {
        const r = alignHolidays({
            calendars: [W, H],
            rows: [row('W', '2027-03-22', 2, '休日'), row('H', '2027-03-22', 1, '休日')],
            ...range,
        });
        expect(r).toHaveLength(1);
        expect(r[0]).toMatchObject({ status: 'aligned', memo: '休日' });
        expect(r[0].weekdayRow?.exceptionType).toBe(2);
        expect(r[0].holidayRow?.exceptionType).toBe(1);
    });

    it('weekday-only', () => {
        const r = alignHolidays({ calendars: [W, H], rows: [row('W', '2027-03-22', 2, 'a')], ...range });
        expect(r[0]).toMatchObject({ status: 'weekday-only', holidayRow: null, holidayCalendarId: 'H' });
    });

    it('holiday-only', () => {
        const r = alignHolidays({ calendars: [W, H], rows: [row('H', '2027-03-22', 1, 'h')], ...range });
        expect(r[0]).toMatchObject({ status: 'holiday-only', weekdayRow: null, memo: 'h' });
    });

    it('type-mismatch', () => {
        const r = alignHolidays({
            calendars: [W, H],
            rows: [row('W', '2027-03-22', 1), row('H', '2027-03-22', 1)],
            ...range,
        });
        expect(r[0].status).toBe('type-mismatch');
    });

    it('no-pair: 土休日の期間が終わっている', () => {
        const r = alignHolidays({
            calendars: [W, { ...H, endDate: '2027-03-12' }],
            rows: [row('W', '2027-03-21', 2)],
            ...range,
        });
        expect(r[0]).toMatchObject({ status: 'no-pair', holidayCalendarId: null });
    });

    it('期間の外の行は読まない', () => {
        const r = alignHolidays({
            calendars: [{ ...W, startDate: '2027-03-13' }, H],
            rows: [row('W', '2027-03-01', 2)],
            ...range,
        });
        expect(r.find((e) => e.date === '2027-03-01')).toBeUndefined();
    });

    it('from・to の外の行は出ない', () => {
        const r = alignHolidays({
            calendars: [W, H],
            rows: [row('W', '2027-03-22', 2), row('W', '2027-06-01', 2)],
            from: '2027-01-01',
            to: '2027-03-31',
        });
        expect(r.map((e) => e.date)).toEqual(['2027-03-22']);
    });

    it('日曜の祝日も aligned', () => {
        const r = alignHolidays({
            calendars: [W, H],
            rows: [row('W', '2026-05-03', 2), row('H', '2026-05-03', 1)],
            ...range,
        });
        expect(r[0].status).toBe('aligned');
    });

    it('期間が重なるときは start_date の新しいほうを使い、日付の昇順で返す', () => {
        const W2 = { ...W, id: 'W2', startDate: '2027-01-01' };
        const r = alignHolidays({
            calendars: [W, W2, H],
            rows: [row('W2', '2027-05-01', 2), row('W2', '2027-04-01', 2)],
            ...range,
        });
        expect(r.map((e) => e.date)).toEqual(['2027-04-01', '2027-05-01']);
        expect(r[0].weekdayCalendarId).toBe('W2');
    });

    it('選ばれなかった古いカレンダーにだけ行がある日は出さない', () => {
        const W2 = { ...W, id: 'W2', startDate: '2027-01-01' };
        const r = alignHolidays({
            calendars: [W, W2, H],
            rows: [row('W', '2027-04-01', 2)],
            ...range,
        });
        expect(r).toEqual([]);
    });
});

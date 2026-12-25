import { describe, expect, it } from 'vitest';
import {
    buildCancellableRows,
    dayPatternOf,
    isActiveOn,
    type CalendarRule,
} from './calendar-rule.js';

const weekday: CalendarRule = {
    sunday: false,
    monday: true,
    tuesday: true,
    wednesday: true,
    thursday: true,
    friday: true,
    saturday: false,
    startDate: '2027-03-01',
    endDate: '2027-03-31',
};

const holiday: CalendarRule = {
    sunday: true,
    monday: false,
    tuesday: false,
    wednesday: false,
    thursday: false,
    friday: false,
    saturday: true,
    startDate: '2027-03-01',
    endDate: '2027-03-31',
};

describe('isActiveOn', () => {
    it('曜日が合えば有効', () => {
        expect(isActiveOn(weekday, [], '2027-03-22')).toBe(true);
    });
    it('曜日が合わなければ無効', () => {
        expect(isActiveOn(weekday, [], '2027-03-21')).toBe(false);
    });
    it('期間の外は無効', () => {
        expect(isActiveOn(weekday, [], '2027-04-05')).toBe(false);
        expect(isActiveOn(weekday, [], '2027-02-22')).toBe(false);
    });
    it('期間の外は type1 があっても無効', () => {
        expect(
            isActiveOn(
                weekday,
                [{ date: '2027-04-03', exceptionType: 1 }],
                '2027-04-03',
            ),
        ).toBe(false);
    });
    it('type2 の日は無効', () => {
        expect(
            isActiveOn(
                weekday,
                [{ date: '2027-03-22', exceptionType: 2 }],
                '2027-03-22',
            ),
        ).toBe(false);
    });
    it('type1 の日は曜日が合わなくても有効', () => {
        expect(
            isActiveOn(
                weekday,
                [{ date: '2027-03-21', exceptionType: 1 }],
                '2027-03-21',
            ),
        ).toBe(true);
    });
    it('日付が null の期間は無制限', () => {
        expect(
            isActiveOn(
                { ...weekday, startDate: null, endDate: null },
                [],
                '2030-01-07',
            ),
        ).toBe(true);
    });
});

describe('buildCancellableRows', () => {
    it('運休日が親の type1 の日と曜日が合う日なら、必要な行だけ返す', () => {
        expect(
            buildCancellableRows({
                parentRule: holiday,
                parentRows: [{ date: '2027-03-22', exceptionType: 1 }],
                cancelledDates: ['2027-03-20', '2027-03-22'],
            }),
        ).toEqual([{ date: '2027-03-20', exceptionType: 2 }]);
    });
    it('運休日が空なら親の行と同じものを返す', () => {
        const parentRows = [
            { date: '2027-03-06', exceptionType: 2 as const },
            { date: '2027-03-22', exceptionType: 1 as const },
        ];
        expect(
            buildCancellableRows({
                parentRule: holiday,
                parentRows,
                cancelledDates: [],
            }),
        ).toEqual(parentRows);
    });
    it('親が type2 を持つ日が運休日にも入っても、行は type2 の 1 つ', () => {
        expect(
            buildCancellableRows({
                parentRule: holiday,
                parentRows: [{ date: '2027-03-20', exceptionType: 2 }],
                cancelledDates: ['2027-03-20'],
            }),
        ).toEqual([{ date: '2027-03-20', exceptionType: 2 }]);
    });
    it('日付の昇順で返す', () => {
        expect(
            buildCancellableRows({
                parentRule: holiday,
                parentRows: [],
                cancelledDates: ['2027-03-21', '2027-03-06', '2027-03-13'],
            }).map((r) => r.date),
        ).toEqual(['2027-03-06', '2027-03-13', '2027-03-21']);
    });
});

describe('dayPatternOf', () => {
    it('月〜金だけ true は weekday', () => {
        expect(dayPatternOf(weekday)).toBe('weekday');
    });
    it('土日だけ true は holiday', () => {
        expect(dayPatternOf(holiday)).toBe('holiday');
    });
    it('全部 false は other', () => {
        expect(
            dayPatternOf({
                ...weekday,
                monday: false,
                tuesday: false,
                wednesday: false,
                thursday: false,
                friday: false,
            }),
        ).toBe('other');
    });
    it('土曜だけ true は other', () => {
        expect(
            dayPatternOf({
                ...holiday,
                sunday: false,
            }),
        ).toBe('other');
    });
});

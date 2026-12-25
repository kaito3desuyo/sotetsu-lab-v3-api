import { describe, expect, it } from 'vitest';
import { UseCaseError } from '../../../core/classes/custom-error.js';
import { UnexpectedError } from '../../../core/classes/unexpected-error.js';
import { UniqueEntityId } from '../../../core/classes/unique-entity-id.js';
import {
    CancellableCalendar,
    RegularCalendar,
    SpecialCalendar,
} from './calendar.domain.js';
import type { CalendarRule } from './calendar-rule.js';

const weekdayRule = (
    startDate: string | null,
    endDate: string | null,
): CalendarRule => ({
    sunday: false,
    monday: true,
    tuesday: true,
    wednesday: true,
    thursday: true,
    friday: true,
    saturday: false,
    startDate,
    endDate,
});

const holidayRule: CalendarRule = {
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

const regular = (
    name: string,
    rule: CalendarRule,
    serviceId = 'svc-1',
    rows: { date: string; exceptionType: 1 | 2 }[] = [],
) =>
    RegularCalendar.reconstruct(
        { serviceId, calendarName: name, rule, rows },
        new UniqueEntityId(),
    );

describe('RegularCalendar', () => {
    it('replaceRows は同じ日の行が 2 つあると拒む', () => {
        const c = regular('平日', weekdayRule(null, null));
        expect(() =>
            c.replaceRows([
                { date: '2027-03-03', exceptionType: 1 },
                { date: '2027-03-03', exceptionType: 2 },
            ]),
        ).toThrow('同じ日の calendar_dates の行が 2 つあります');
    });

    it('create は同じ日の行が重なると UseCaseError、reconstruct は UnexpectedError', () => {
        const dup = [
            { date: '2027-03-03', exceptionType: 1 as const },
            { date: '2027-03-03', exceptionType: 2 as const },
        ];
        const props = {
            serviceId: 'svc-1',
            calendarName: '平日',
            rule: weekdayRule(null, null),
            rows: dup,
        };
        expect(() => RegularCalendar.create(props)).toThrow(UseCaseError);
        expect(() => RegularCalendar.create(props)).toThrow(
            '同じ日の calendar_dates の行が 2 つあります',
        );
        expect(() =>
            RegularCalendar.reconstruct(props, new UniqueEntityId()),
        ).toThrow(UnexpectedError);
    });

    it('replaceRows で rows が入れ替わり、isActiveOn が見る', () => {
        const c = regular('平日', weekdayRule(null, null));
        c.replaceRows([{ date: '2027-03-03', exceptionType: 2 }]);
        expect(c.props.rows).toHaveLength(1);
        expect(c.isActiveOn('2027-03-03')).toBe(false);
        expect(c.isActiveOn('2027-03-04')).toBe(true);
        expect(c.kind).toBe('regular');
    });

    it('addedDateExceptionType は weekday が 2、holiday が 1、other は拒む', () => {
        expect(
            regular('平日', weekdayRule(null, null)).addedDateExceptionType(),
        ).toBe(2);
        expect(regular('土休日', holidayRule).addedDateExceptionType()).toBe(1);
        const other = regular('他', {
            ...holidayRule,
            sunday: false,
        });
        expect(() => other.addedDateExceptionType()).toThrow(UseCaseError);
    });

    it('changeEndDate は終わりの日を変え、null も入れられる', () => {
        const c = regular('平日', weekdayRule('2027-03-01', null));
        c.changeEndDate('2027-03-12');
        expect(c.props.rule.endDate).toBe('2027-03-12');
        c.changeEndDate(null);
        expect(c.props.rule.endDate).toBeNull();
    });

    it('changeEndDate は始まりの日より前を拒む', () => {
        const c = regular('平日', weekdayRule('2027-03-13', null));
        expect(() => c.changeEndDate('2027-03-12')).toThrow(UseCaseError);
    });

    it('changeStartDate は始まりの日を変える', () => {
        const c = regular('平日', weekdayRule('2027-03-01', null));
        c.changeStartDate('2027-03-20');
        expect(c.props.rule.startDate).toBe('2027-03-20');
    });

    it('changeStartDate は終わりの日より後を拒む', () => {
        const c = regular('平日', weekdayRule('2027-03-01', '2027-03-15'));
        expect(() => c.changeStartDate('2027-03-20')).toThrow(UseCaseError);
    });
});

describe('SpecialCalendar.create', () => {
    const parent = regular('土休日', holidayRule);
    const base = {
        serviceId: 'svc-1',
        calendarName: '花博臨',
        parents: [parent],
        operationMode: 'append' as const,
        operatingDates: ['2027-03-20', '2027-03-21'],
    };

    it('新しい id・曜日すべて false・運転日の type1 の rows を作る', () => {
        const s = SpecialCalendar.create(base);
        expect(s.id.value).toBeTruthy();
        expect(s.kind).toBe('special');
        expect(s.props.parentIds).toEqual([parent.id.value]);
        expect(s.props.rule).toEqual({
            sunday: false,
            monday: false,
            tuesday: false,
            wednesday: false,
            thursday: false,
            friday: false,
            saturday: false,
            startDate: '2027-03-01',
            endDate: '2027-03-31',
        });
        expect(s.props.rows).toEqual([
            { date: '2027-03-20', exceptionType: 1 },
            { date: '2027-03-21', exceptionType: 1 },
        ]);
        expect(s.isActiveOn('2027-03-20')).toBe(true);
        expect(s.isActiveOn('2027-03-22')).toBe(false);
    });

    it('親が空なら拒む', () => {
        expect(() => SpecialCalendar.create({ ...base, parents: [] })).toThrow(
            '臨時カレンダーには親の定期が要ります',
        );
    });

    it('親どうしで serviceId が違えば拒む', () => {
        const other = regular('別', holidayRule, 'svc-2');
        expect(() =>
            SpecialCalendar.create({ ...base, parents: [parent, other] }),
        ).toThrow('親の定期の service_id がそろっていません');
    });

    it('operatingDates の重複を拒む', () => {
        expect(() =>
            SpecialCalendar.create({
                ...base,
                operatingDates: ['2027-03-20', '2027-03-20'],
            }),
        ).toThrow('運転日が重なっています');
    });

    it('replace で親が 2 つ以上なら拒む', () => {
        const p2 = regular('平日', weekdayRule('2027-03-01', '2027-03-31'));
        expect(() =>
            SpecialCalendar.create({
                ...base,
                operationMode: 'replace',
                parents: [parent, p2],
            }),
        ).toThrow('置き換えの臨時の親は 1 つだけです');
    });

    it('期間は親の最小の開始と最大の終わり。終わりが null なら null', () => {
        const a = regular('A', weekdayRule('2027-03-13', null));
        const b = regular('B', weekdayRule('2027-03-13', '2027-09-30'));
        const s = SpecialCalendar.create({ ...base, parents: [a, b] });
        expect(s.props.rule.startDate).toBe('2027-03-13');
        expect(s.props.rule.endDate).toBeNull();
    });

    it('親 2 つの append を update で replace にすると拒む', () => {
        const p2 = regular('平日', weekdayRule('2027-03-01', '2027-03-31'));
        const s = SpecialCalendar.create({ ...base, parents: [parent, p2] });
        expect(() => s.update({ operationMode: 'replace' })).toThrow(
            '置き換えの臨時の親は 1 つだけです',
        );
        expect(s.props.operationMode).toBe('append');
    });

    it('update で運転日を変えると rows が変わる。検査も同じ', () => {
        const s = SpecialCalendar.create(base);
        s.update({ operatingDates: ['2027-03-27'] });
        expect(s.props.rows).toEqual([
            { date: '2027-03-27', exceptionType: 1 },
        ]);
        expect(() =>
            s.update({ operatingDates: ['2027-03-27', '2027-03-27'] }),
        ).toThrow('運転日が重なっています');
        expect(() =>
            s.update({ operationMode: 'replace', parents: [parent, parent] }),
        ).toThrow('置き換えの臨時の親は 1 つだけです');
        s.update({ calendarName: '改名' });
        expect(s.props.calendarName).toBe('改名');
    });
});

describe('CancellableCalendar', () => {
    const parent = regular('土休日', holidayRule, 'svc-1', [
        { date: '2027-03-22', exceptionType: 1 }, // 祝日（月曜）
    ]);
    const special = (name: string, dates: string[]) =>
        SpecialCalendar.create({
            serviceId: 'svc-1',
            calendarName: name,
            parents: [parent],
            operationMode: 'replace',
            operatingDates: dates,
        });

    it('createFor は親の写し・運休日の rows・Ruling 4 の名前', () => {
        const s = special('花博臨', ['2027-03-20']);
        const c = CancellableCalendar.createFor(parent, [s]);
        expect(c.kind).toBe('cancellable');
        expect(c.props.rule).toEqual(parent.props.rule);
        expect(c.props.parentId).toBe(parent.id.value);
        expect(c.props.sourceSpecialIds).toEqual([s.id.value]);
        expect(c.props.calendarName).toBe('土休日（花博臨の日は運休）');
        expect(c.props.serviceId).toBe('svc-1');
        expect(c.props.rows).toEqual([
            { date: '2027-03-20', exceptionType: 2 },
            { date: '2027-03-22', exceptionType: 1 },
        ]);
        expect(c.sourceKey()).toBe(`${parent.id.value}|${s.id.value}`);
    });

    it('sources が空の createFor・rebuild は UnexpectedError（呼ぶ側の誤り）', () => {
        const c = CancellableCalendar.createFor(parent, [
            special('甲', ['2027-03-20']),
        ]);
        expect(() => CancellableCalendar.createFor(parent, [])).toThrow(
            UnexpectedError,
        );
        expect(() => c.rebuild(parent, [])).toThrow(UnexpectedError);
    });

    it('rebuild で sources が増えると rows と名前が変わる', () => {
        const a = special('甲', ['2027-03-20']);
        const b = special('乙', ['2027-03-21']);
        const c = CancellableCalendar.createFor(parent, [a]);
        const before = c.id.value;
        c.rebuild(parent, [a, b]);
        const sorted = [a, b].sort((x, y) =>
            x.id.value.localeCompare(y.id.value),
        );
        expect(c.id.value).toBe(before);
        expect(c.props.sourceSpecialIds).toEqual(sorted.map((s) => s.id.value));
        expect(c.props.calendarName).toBe(
            `土休日（${sorted.map((s) => s.props.calendarName).join('・')}の日は運休）`,
        );
        expect(c.props.rows).toEqual([
            { date: '2027-03-20', exceptionType: 2 },
            { date: '2027-03-21', exceptionType: 2 },
            { date: '2027-03-22', exceptionType: 1 },
        ]);
    });

    it('祝日の type1 の日に臨時が走ると運休になる（行は作らない）', () => {
        const s = special('祝日臨', ['2027-03-22']);
        const c = CancellableCalendar.createFor(parent, [s]);
        expect(c.props.rows).toEqual([]);
        expect(c.isActiveOn('2027-03-22')).toBe(false);
        expect(c.isActiveOn('2027-03-21')).toBe(true);
    });
});

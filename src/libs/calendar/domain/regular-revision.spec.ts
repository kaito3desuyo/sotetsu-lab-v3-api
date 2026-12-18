import { describe, expect, it } from 'vitest';
import { UseCaseError } from '../../../core/classes/custom-error.js';
import { UniqueEntityId } from '../../../core/classes/unique-entity-id.js';
import { RegularCalendar } from './calendar.domain.js';
import type { CalendarRule } from './calendar-rule.js';
import { findCurrentPair, findRevision } from './regular-revision.js';

const rule = (
    days: 'weekday' | 'holiday' | 'other',
    startDate: string | null,
    endDate: string | null,
): CalendarRule => {
    const w = days === 'weekday';
    const o = days === 'other';
    return {
        sunday: o ? true : !w,
        monday: o ? true : w,
        tuesday: w,
        wednesday: w,
        thursday: w,
        friday: w,
        saturday: o ? false : !w,
        startDate,
        endDate,
    };
};

const reg = (
    days: 'weekday' | 'holiday' | 'other',
    startDate: string,
    endDate: string | null,
) =>
    RegularCalendar.reconstruct(
        {
            serviceId: 'svc-1',
            calendarName: days,
            rule: rule(days, startDate, endDate),
            rows: [],
        },
        new UniqueEntityId(),
    );

describe('findCurrentPair', () => {
    it('start_date がいちばん新しい 2 行を返す（other は除く）', () => {
        const w23 = reg('weekday', '2023-03-18', '2026-03-13');
        const h23 = reg('holiday', '2023-03-18', '2026-03-13');
        const w26 = reg('weekday', '2026-03-14', null);
        const h26 = reg('holiday', '2026-03-14', null);
        const o = reg('other', '2027-01-01', null);
        const pair = findCurrentPair([w23, h23, o, w26, h26]);
        expect(pair.weekday).toBe(w26);
        expect(pair.holiday).toBe(h26);
    });

    it('holiday が無ければ 422', () => {
        expect(() =>
            findCurrentPair([reg('weekday', '2026-03-14', null)]),
        ).toThrow(UseCaseError);
    });

    it('いちばん新しい weekday が 2 つあれば 422', () => {
        expect(() =>
            findCurrentPair([
                reg('weekday', '2026-03-14', null),
                reg('weekday', '2026-03-14', null),
                reg('holiday', '2026-03-14', null),
            ]),
        ).toThrow(UseCaseError);
    });
});

describe('findRevision', () => {
    const build = (prevEnd = '2026-03-13') => {
        const w23 = reg('weekday', '2023-03-18', prevEnd);
        const h23 = reg('holiday', '2023-03-18', prevEnd);
        const w26 = reg('weekday', '2026-03-14', null);
        const h26 = reg('holiday', '2026-03-14', null);
        return { w23, h23, w26, h26, all: [w23, h23, w26, h26] };
    };

    it('latest と previous を返す', () => {
        const { w23, h23, w26, h26, all } = build();
        const r = findRevision(all, '2026-03-14');
        expect(r.latest.weekday).toBe(w26);
        expect(r.latest.holiday).toBe(h26);
        expect(r.previous.weekday).toBe(w23);
        expect(r.previous.holiday).toBe(h23);
    });

    it('いちばん新しくない改正は 422', () => {
        expect(() => findRevision(build().all, '2023-03-18')).toThrow(
            UseCaseError,
        );
    });

    it('前の組の end_date が前日でなければ 422', () => {
        expect(() =>
            findRevision(build('2026-03-10').all, '2026-03-14'),
        ).toThrow('前の組の終わりの日が、改正の前日になっていません');
    });

    it('前の組が無ければ 422', () => {
        const w = reg('weekday', '2026-03-14', null);
        const h = reg('holiday', '2026-03-14', null);
        expect(() => findRevision([w, h], '2026-03-14')).toThrow(UseCaseError);
    });
});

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
import {
    TimetablePolicy,
    type TimetableSnapshot,
} from './timetable-policy.domain.js';

const rule = (
    days: 'weekday' | 'holiday',
    startDate: string | null = null,
    endDate: string | null = null,
): CalendarRule => {
    const w = days === 'weekday';
    return {
        sunday: !w,
        monday: w,
        tuesday: w,
        wednesday: w,
        thursday: w,
        friday: w,
        saturday: !w,
        startDate,
        endDate,
    };
};

const regular = (name: string, days: 'weekday' | 'holiday') =>
    RegularCalendar.reconstruct(
        {
            serviceId: 'svc-1',
            calendarName: name,
            rule: rule(days),
            rows: [],
        },
        new UniqueEntityId(),
    );

// 2027-03-20 は土曜、03-21 は日曜、03-22 は月曜、03-23 は火曜
const setup = () => {
    const weekday = regular('平日', 'weekday');
    const holiday = regular('土休日', 'holiday');
    return { weekday, holiday };
};

const snap = (
    p: Partial<TimetableSnapshot> & { regulars: RegularCalendar[] },
) =>
    ({
        specials: [],
        cancellables: [],
        operationNumbers: new Map(),
        tripCalendarIds: new Map(),
        ...p,
    }) satisfies TimetableSnapshot;

const makeSpecial = (
    parents: RegularCalendar[],
    dates: string[],
    mode: 'replace' | 'append' | 'none' = 'append',
    name = '臨時',
) =>
    SpecialCalendar.create({
        serviceId: 'svc-1',
        calendarName: name,
        parents,
        operationMode: mode,
        operatingDates: dates,
    });

describe('TimetablePolicy.createSpecial', () => {
    it('親にない日を運転日にすると拒む', () => {
        const { weekday } = setup();
        expect(() =>
            TimetablePolicy.createSpecial(snap({ regulars: [weekday] }), {
                calendarName: '臨時',
                parentCalendarIds: [weekday.id.value],
                operationMode: 'append',
                operatingDates: ['2027-03-20'],
            }),
        ).toThrow('どの親の定期も有効でない日');
    });

    it('臨時が saved に入り、親が touchedCalendarIds に入る', () => {
        const { weekday } = setup();
        const { special, changes } = TimetablePolicy.createSpecial(
            snap({ regulars: [weekday] }),
            {
                calendarName: '臨時',
                parentCalendarIds: [weekday.id.value],
                operationMode: 'append',
                operatingDates: ['2027-03-22'],
            },
        );
        expect(changes.saved).toEqual([special]);
        expect(changes.deleted).toEqual([]);
        expect(changes.touchedCalendarIds.sort()).toEqual(
            [special.id.value, weekday.id.value].sort(),
        );
    });

    it('同じ日に replace の臨時が 2 つ有効になると拒む', () => {
        const { weekday } = setup();
        const other = makeSpecial([weekday], ['2027-03-22'], 'replace');
        expect(() =>
            TimetablePolicy.createSpecial(
                snap({ regulars: [weekday], specials: [other] }),
                {
                    calendarName: '臨時2',
                    parentCalendarIds: [weekday.id.value],
                    operationMode: 'replace',
                    operatingDates: ['2027-03-22', '2027-03-23'],
                },
            ),
        ).toThrow('置き換えの臨時を 2 つ');
    });

    it('append どうしで同じ日に同じ運用番号だと拒む', () => {
        const { weekday } = setup();
        const other = makeSpecial([weekday], ['2027-03-22']);
        const ok = TimetablePolicy.createSpecial(
            snap({
                regulars: [weekday],
                specials: [other],
                operationNumbers: new Map([[other.id.value, ['91K']]]),
            }),
            {
                calendarName: '臨時2',
                parentCalendarIds: [weekday.id.value],
                operationMode: 'append',
                operatingDates: ['2027-03-23'],
            },
        );
        expect(ok.special).toBeDefined();
        // 作った臨時の運用番号は、まだ無いので、既存どうしのぶつかりで確かめる
        const a = makeSpecial([weekday], ['2027-03-22']);
        const b = makeSpecial([weekday], ['2027-03-22']);
        expect(() =>
            TimetablePolicy.updateSpecial(
                snap({
                    regulars: [weekday],
                    specials: [a, b],
                    operationNumbers: new Map([
                        [a.id.value, ['91K']],
                        [b.id.value, ['91K']],
                    ]),
                }),
                a.id.value,
                { calendarName: '改' },
            ),
        ).toThrow('同じ運用番号');
    });
});

describe('TimetablePolicy.setReplacedTrips', () => {
    it('親ごとに運休日つきが 2 つでき、列車がそれぞれへ移る', () => {
        const { weekday, holiday } = setup();
        const sp = makeSpecial(
            [weekday, holiday],
            ['2027-03-20', '2027-03-22'],
        );
        const changes = TimetablePolicy.setReplacedTrips(
            snap({
                regulars: [weekday, holiday],
                specials: [sp],
                tripCalendarIds: new Map([
                    ['A', holiday.id.value],
                    ['B', weekday.id.value],
                ]),
            }),
            sp.id.value,
            ['A', 'B'],
        );
        const cancellables = changes.saved.filter(
            (c): c is CancellableCalendar => c.kind === 'cancellable',
        );
        expect(cancellables).toHaveLength(2);
        const forHoliday = cancellables.find(
            (c) => c.props.parentId === holiday.id.value,
        );
        const forWeekday = cancellables.find(
            (c) => c.props.parentId === weekday.id.value,
        );
        expect(changes.tripMoves).toEqual(
            expect.arrayContaining([
                { tripId: 'A', calendarId: forHoliday?.id.value },
                { tripId: 'B', calendarId: forWeekday?.id.value },
            ]),
        );
        expect(changes.tripMoves).toHaveLength(2);
        expect(changes.touchedCalendarIds).toEqual(
            expect.arrayContaining([weekday.id.value, holiday.id.value]),
        );
        expect(new Set(changes.touchedCalendarIds).size).toBe(
            changes.touchedCalendarIds.length,
        );
    });

    it('空にすると列車は親へ戻り、運休日つきは deleted に入る', () => {
        const { weekday } = setup();
        const sp = makeSpecial([weekday], ['2027-03-22']);
        const cancel = CancellableCalendar.createFor(weekday, [sp]);
        const changes = TimetablePolicy.setReplacedTrips(
            snap({
                regulars: [weekday],
                specials: [sp],
                cancellables: [cancel],
                tripCalendarIds: new Map([['B', cancel.id.value]]),
            }),
            sp.id.value,
            [],
        );
        expect(changes.tripMoves).toEqual([
            { tripId: 'B', calendarId: weekday.id.value },
        ]);
        expect(changes.deleted).toEqual([cancel]);
        expect(changes.saved).toEqual([]);
    });

    it('臨時の列車を対象にすると拒む', () => {
        const { weekday } = setup();
        const sp = makeSpecial([weekday], ['2027-03-22']);
        expect(() =>
            TimetablePolicy.setReplacedTrips(
                snap({
                    regulars: [weekday],
                    specials: [sp],
                    tripCalendarIds: new Map([['X', sp.id.value]]),
                }),
                sp.id.value,
                ['X'],
            ),
        ).toThrow('定期か運休日つきの列車だけ');
    });

    it('臨時の親ではない定期の列車は、その旨のメッセージで拒む', () => {
        const { weekday, holiday } = setup();
        const sp = makeSpecial([weekday], ['2027-03-22']);
        const run = () =>
            TimetablePolicy.setReplacedTrips(
                snap({
                    regulars: [weekday],
                    specials: [sp],
                    tripCalendarIds: new Map([['H', holiday.id.value]]),
                }),
                sp.id.value,
                ['H'],
            );
        expect(run).toThrow(UseCaseError);
        expect(run).toThrow(
            '列車の定期ダイヤが、この臨時の親の定期ではありません',
        );
        expect(run).not.toThrow('定期か運休日つきの列車だけ');
    });

    it('知らない列車は拒む', () => {
        const { weekday } = setup();
        const sp = makeSpecial([weekday], ['2027-03-22']);
        expect(() =>
            TimetablePolicy.setReplacedTrips(
                snap({ regulars: [weekday], specials: [sp] }),
                sp.id.value,
                ['nope'],
            ),
        ).toThrow('列車が見つかりません');
    });

    it('既にある同じ集まりの運休日つきを使い回す', () => {
        const { weekday } = setup();
        const sp = makeSpecial([weekday], ['2027-03-22']);
        const cancel = CancellableCalendar.createFor(weekday, [sp]);
        const changes = TimetablePolicy.setReplacedTrips(
            snap({
                regulars: [weekday],
                specials: [sp],
                cancellables: [cancel],
                tripCalendarIds: new Map([
                    ['B', cancel.id.value],
                    ['C', weekday.id.value],
                ]),
            }),
            sp.id.value,
            ['B', 'C'],
        );
        expect(changes.tripMoves).toEqual([
            { tripId: 'C', calendarId: cancel.id.value },
        ]);
        expect(changes.saved).toEqual([]);
        expect(changes.touchedCalendarIds).toEqual(
            expect.arrayContaining([
                weekday.id.value,
                cancel.id.value,
                sp.id.value,
            ]),
        );
    });

    it('列車を使い回すだけでも、付け替えた列車の元と先が touchedCalendarIds に入る', () => {
        const { weekday } = setup();
        const sp = makeSpecial([weekday], ['2027-03-22']);
        const cancel = CancellableCalendar.createFor(weekday, [sp]);
        const changes = TimetablePolicy.setReplacedTrips(
            snap({
                regulars: [weekday],
                specials: [sp],
                cancellables: [cancel],
                tripCalendarIds: new Map([
                    ['B', cancel.id.value],
                    ['C', weekday.id.value],
                ]),
            }),
            sp.id.value,
            ['B', 'C'],
        );
        expect(changes.saved).toEqual([]);
        expect(changes.deleted).toEqual([]);
        expect(changes.touchedCalendarIds.sort()).toEqual(
            [weekday.id.value, cancel.id.value, sp.id.value].sort(),
        );
    });

    it('一部だけ外すと、列車はもう片方だけの運休日つきへ移り、関わるカレンダーが touched に入る', () => {
        const { weekday } = setup();
        const s1 = makeSpecial([weekday], ['2027-03-22'], 'append', '一');
        const s2 = makeSpecial([weekday], ['2027-03-23'], 'append', '二');
        const both = CancellableCalendar.createFor(weekday, [s1, s2]);
        const changes = TimetablePolicy.setReplacedTrips(
            snap({
                regulars: [weekday],
                specials: [s1, s2],
                cancellables: [both],
                tripCalendarIds: new Map([['B', both.id.value]]),
            }),
            s1.id.value,
            [],
        );
        const created = changes.saved.filter(
            (c): c is CancellableCalendar => c.kind === 'cancellable',
        );
        expect(created).toHaveLength(1);
        expect(created[0].props.sourceSpecialIds).toEqual([s2.id.value]);
        expect(changes.tripMoves).toEqual([
            { tripId: 'B', calendarId: created[0].id.value },
        ]);
        expect(changes.deleted).toEqual([both]);
        expect(changes.touchedCalendarIds).toEqual(
            expect.arrayContaining([
                weekday.id.value,
                both.id.value,
                created[0].id.value,
                s1.id.value,
                s2.id.value,
            ]),
        );
    });
});

describe('TimetablePolicy.updateSpecial', () => {
    it('運転日を外すと両方の運休日つきが saved に入り、その日が rows から消える', () => {
        const { weekday, holiday } = setup();
        const sp = makeSpecial(
            [weekday, holiday],
            ['2027-03-21', '2027-03-22', '2027-03-23'],
        );
        const cw = CancellableCalendar.createFor(weekday, [sp]);
        const ch = CancellableCalendar.createFor(holiday, [sp]);
        const changes = TimetablePolicy.updateSpecial(
            snap({
                regulars: [weekday, holiday],
                specials: [sp],
                cancellables: [cw, ch],
                tripCalendarIds: new Map([
                    ['A', ch.id.value],
                    ['B', cw.id.value],
                ]),
            }),
            sp.id.value,
            { operatingDates: ['2027-03-22'] },
        );
        expect(changes.saved).toEqual(expect.arrayContaining([sp, cw, ch]));
        expect(ch.props.rows.some((r) => r.date === '2027-03-21')).toBe(false);
        expect(cw.props.rows.some((r) => r.date === '2027-03-23')).toBe(false);
        expect(changes.tripMoves).toEqual([]);
    });

    it('親を付け替えると、前の親と新しい親の両方を touchedCalendarIds に入れる', () => {
        const { weekday, holiday } = setup();
        const sp = makeSpecial([weekday], ['2027-03-20']);
        const changes = TimetablePolicy.updateSpecial(
            snap({
                regulars: [weekday, holiday],
                specials: [sp],
                cancellables: [],
                tripCalendarIds: new Map(),
            }),
            sp.id.value,
            { parentCalendarIds: [holiday.id.value] },
        );
        expect(changes.touchedCalendarIds).toEqual(
            expect.arrayContaining([
                sp.id.value,
                weekday.id.value,
                holiday.id.value,
            ]),
        );
    });

    it('列車が残る親を外すと、先に置き換える列車から外すよう伝えて拒む', () => {
        const { weekday, holiday } = setup();
        const sp = makeSpecial([weekday, holiday], ['2027-03-22']);
        const cw = CancellableCalendar.createFor(weekday, [sp]);
        const run = () =>
            TimetablePolicy.updateSpecial(
                snap({
                    regulars: [weekday, holiday],
                    specials: [sp],
                    cancellables: [cw],
                    tripCalendarIds: new Map([['A', cw.id.value]]),
                }),
                sp.id.value,
                { parentCalendarIds: [holiday.id.value], operatingDates: [] },
            );
        expect(run).toThrow(UseCaseError);
        expect(run).toThrow('先に置き換える列車から外してください');
    });

    it('運転日を親が有効でない日にすると拒む', () => {
        const { weekday } = setup();
        const sp = makeSpecial([weekday], ['2027-03-22']);
        expect(() =>
            TimetablePolicy.updateSpecial(
                snap({ regulars: [weekday], specials: [sp] }),
                sp.id.value,
                { operatingDates: ['2027-03-20'] },
            ),
        ).toThrow('どの親の定期も有効でない日');
    });
});

describe('TimetablePolicy.deleteSpecial', () => {
    it('2 つの臨時が置き換えた列車は、片方を消すともう片方だけの運休日つきへ移る', () => {
        const { weekday } = setup();
        const s1 = makeSpecial([weekday], ['2027-03-22'], 'append', '一');
        const s2 = makeSpecial([weekday], ['2027-03-23'], 'append', '二');
        const both = CancellableCalendar.createFor(weekday, [s1, s2]);
        expect(both.props.sourceSpecialIds).toHaveLength(2);
        const changes = TimetablePolicy.deleteSpecial(
            snap({
                regulars: [weekday],
                specials: [s1, s2],
                cancellables: [both],
                tripCalendarIds: new Map([['A', both.id.value]]),
            }),
            s1.id.value,
            { tripCount: 0, sightingCount: 0 },
        );
        expect(changes.deleted).toEqual(expect.arrayContaining([s1, both]));
        const created = changes.saved.filter(
            (c): c is CancellableCalendar => c.kind === 'cancellable',
        );
        expect(created).toHaveLength(1);
        expect(created[0].props.sourceSpecialIds).toEqual([s2.id.value]);
        expect(changes.tripMoves).toEqual([
            { tripId: 'A', calendarId: created[0].id.value },
        ]);
    });

    it('2 つの臨時が同じ列車を置き換えると運休日つきは 1 つで sources は 2 つ', () => {
        const { weekday } = setup();
        const s1 = makeSpecial([weekday], ['2027-03-22']);
        const s2 = makeSpecial([weekday], ['2027-03-23']);
        const cancel = CancellableCalendar.createFor(weekday, [s1]);
        const changes = TimetablePolicy.setReplacedTrips(
            snap({
                regulars: [weekday],
                specials: [s1, s2],
                cancellables: [cancel],
                tripCalendarIds: new Map([['A', cancel.id.value]]),
            }),
            s2.id.value,
            ['A'],
        );
        const created = changes.saved.filter(
            (c): c is CancellableCalendar => c.kind === 'cancellable',
        );
        expect(created).toHaveLength(1);
        expect(created[0].props.sourceSpecialIds).toHaveLength(2);
        expect(changes.deleted).toEqual([cancel]);
    });

    it('列車か目撃が残る臨時は消せない', () => {
        const { weekday } = setup();
        const sp = makeSpecial([weekday], ['2027-03-22']);
        expect(() =>
            TimetablePolicy.deleteSpecial(
                snap({ regulars: [weekday], specials: [sp] }),
                sp.id.value,
                { tripCount: 1, sightingCount: 0 },
            ),
        ).toThrow('列車が残っている');
        expect(() =>
            TimetablePolicy.deleteSpecial(
                snap({ regulars: [weekday], specials: [sp] }),
                sp.id.value,
                { tripCount: 0, sightingCount: 2 },
            ),
        ).toThrow('目撃が残っている');
    });

    it('運用だけが残っていても（目撃が無ければ）消せて、親も失効の対象になる', () => {
        const { weekday } = setup();
        const sp = makeSpecial([weekday], ['2027-03-22']);
        const changes = TimetablePolicy.deleteSpecial(
            snap({ regulars: [weekday], specials: [sp] }),
            sp.id.value,
            { tripCount: 0, sightingCount: 0 },
        );
        expect(changes.deleted).toContain(sp);
        expect(changes.touchedCalendarIds).toEqual(
            expect.arrayContaining([sp.id.value, weekday.id.value]),
        );
    });
});

describe('TimetablePolicy 親が 2 つの臨時', () => {
    // 2027-03-20（土）は休日の定期だけが有効、03-22（月）は平日の定期だけが有効
    it('片方の親の行を替えて、どの親も有効でない日ができると拒む', () => {
        const { weekday, holiday } = setup();
        const sp = makeSpecial([weekday, holiday], ['2027-03-22']);
        expect(() =>
            TimetablePolicy.addDates(
                snap({ regulars: [weekday, holiday], specials: [sp] }),
                { calendarId: weekday.id.value, dates: ['2027-03-22'] },
            ),
        ).toThrow('どの親の定期も有効でない日');
    });

    it('もう片方の親が有効な日なら通る', () => {
        const { weekday, holiday } = setup();
        const sp = makeSpecial([weekday, holiday], ['2027-03-20']);
        const changes = TimetablePolicy.addDates(
            snap({ regulars: [weekday, holiday], specials: [sp] }),
            { calendarId: weekday.id.value, dates: ['2027-03-22'] },
        );
        expect(changes.touchedCalendarIds).toEqual(
            expect.arrayContaining([weekday.id.value]),
        );
    });

    it('読んだ臨時の親がスナップショットに無ければ UnexpectedError（臨時と欠けた親の id が context に入る）', () => {
        const { weekday, holiday } = setup();
        const sp = makeSpecial([weekday, holiday], ['2027-03-22']);
        try {
            TimetablePolicy.addDates(
                snap({ regulars: [weekday], specials: [sp] }),
                { calendarId: weekday.id.value, dates: ['2027-03-23'] },
            );
            expect.unreachable();
        } catch (e) {
            expect(e).toBeInstanceOf(UnexpectedError);
            expect((e as UnexpectedError).context).toEqual({
                specialId: sp.id.value,
                missingParentIds: [holiday.id.value],
            });
        }
        expect(() =>
            TimetablePolicy.addDates(
                snap({ regulars: [weekday], specials: [sp] }),
                { calendarId: weekday.id.value, dates: ['2027-03-24'] },
            ),
        ).toThrow('臨時の親の定期がスナップショットに入っていません');
    });
});

describe('TimetablePolicy 運用の足す・消す・写す', () => {
    const withOps = (
        mode: 'replace' | 'append' | 'none',
        dates = ['2027-03-22'],
    ) => {
        const { weekday } = setup();
        const sp = makeSpecial([weekday], dates, mode);
        return { weekday, sp };
    };
    const s = (
        weekday: RegularCalendar,
        sp: SpecialCalendar,
        nums: Record<string, string[]> = {},
        extra: SpecialCalendar[] = [],
    ) =>
        snap({
            regulars: [weekday],
            specials: [sp, ...extra],
            operationNumbers: new Map(Object.entries(nums)),
        });

    it('append に運用を足せて、親も touched に入る', () => {
        const { weekday, sp } = withOps('append');
        const c = TimetablePolicy.addOperations(s(weekday, sp), {
            specialId: sp.id.value,
            operationNumbers: ['91K', '92K'],
        });
        expect(c.operationsToCreate).toEqual([
            { calendarId: sp.id.value, operationNumber: '91K' },
            { calendarId: sp.id.value, operationNumber: '92K' },
        ]);
        expect(c.touchedCalendarIds).toContain(weekday.id.value);
        expect(c.touchedCalendarIds).toContain(sp.id.value);
    });

    it('none には足せない', () => {
        const { weekday, sp } = withOps('none');
        expect(() =>
            TimetablePolicy.addOperations(s(weekday, sp), {
                specialId: sp.id.value,
                operationNumbers: ['91K'],
            }),
        ).toThrow(UseCaseError);
    });

    it('同じ臨時の中で番号が重なると拒む（入力どうし・既存と）', () => {
        const { weekday, sp } = withOps('append');
        expect(() =>
            TimetablePolicy.addOperations(s(weekday, sp), {
                specialId: sp.id.value,
                operationNumbers: ['91K', '91K'],
            }),
        ).toThrow('重なって');
        expect(() =>
            TimetablePolicy.addOperations(
                s(weekday, sp, { [sp.id.value]: ['91K'] }),
                { specialId: sp.id.value, operationNumbers: ['91K'] },
            ),
        ).toThrow('重なって');
    });

    it('append の番号が親の運用番号と同じなら拒み、replace なら通す', () => {
        const a = withOps('append');
        expect(() =>
            TimetablePolicy.addOperations(
                s(a.weekday, a.sp, { [a.weekday.id.value]: ['10'] }),
                { specialId: a.sp.id.value, operationNumbers: ['10'] },
            ),
        ).toThrow('親の定期と同じ');
        const r = withOps('replace');
        expect(
            TimetablePolicy.addOperations(
                s(r.weekday, r.sp, { [r.weekday.id.value]: ['10'] }),
                { specialId: r.sp.id.value, operationNumbers: ['10'] },
            ).operationsToCreate,
        ).toHaveLength(1);
    });

    it('append どうしが同じ日に同じ番号なら拒み、別の日なら通す', () => {
        const a = withOps('append', ['2027-03-22']);
        const other = makeSpecial([a.weekday], ['2027-03-22'], 'append', '別');
        expect(() =>
            TimetablePolicy.addOperations(
                s(a.weekday, a.sp, { [other.id.value]: ['91K'] }, [other]),
                { specialId: a.sp.id.value, operationNumbers: ['91K'] },
            ),
        ).toThrow('同じ日に同じ運用番号');
        const later = makeSpecial([a.weekday], ['2027-03-23'], 'append', '別');
        expect(
            TimetablePolicy.addOperations(
                s(a.weekday, a.sp, { [later.id.value]: ['91K'] }, [later]),
                { specialId: a.sp.id.value, operationNumbers: ['91K'] },
            ).operationsToCreate,
        ).toHaveLength(1);
    });

    it('append に足す番号が、同じ日に有効な replace の臨時の番号と重なると拒み、別の日なら通す', () => {
        const a = withOps('append', ['2027-03-22']);
        const rep = makeSpecial([a.weekday], ['2027-03-22'], 'replace', '置換');
        expect(() =>
            TimetablePolicy.addOperations(
                s(a.weekday, a.sp, { [rep.id.value]: ['91K'] }, [rep]),
                { specialId: a.sp.id.value, operationNumbers: ['91K'] },
            ),
        ).toThrow('追加と置き換えの臨時で運用番号が重なって');
        const later = makeSpecial(
            [a.weekday],
            ['2027-03-23'],
            'replace',
            '置換',
        );
        expect(
            TimetablePolicy.addOperations(
                s(a.weekday, a.sp, { [later.id.value]: ['91K'] }, [later]),
                { specialId: a.sp.id.value, operationNumbers: ['91K'] },
            ).operationsToCreate,
        ).toHaveLength(1);
    });

    it('replace に足す番号が、同じ日に有効な append の臨時の番号と重なると拒み、別の日なら通す', () => {
        const r = withOps('replace', ['2027-03-22']);
        const app = makeSpecial([r.weekday], ['2027-03-22'], 'append', '追加');
        expect(() =>
            TimetablePolicy.addOperations(
                s(r.weekday, r.sp, { [app.id.value]: ['91K'] }, [app]),
                { specialId: r.sp.id.value, operationNumbers: ['91K'] },
            ),
        ).toThrow('追加と置き換えの臨時で運用番号が重なって');
        const later = makeSpecial(
            [r.weekday],
            ['2027-03-23'],
            'append',
            '追加',
        );
        expect(
            TimetablePolicy.addOperations(
                s(r.weekday, r.sp, { [later.id.value]: ['91K'] }, [later]),
                { specialId: r.sp.id.value, operationNumbers: ['91K'] },
            ).operationsToCreate,
        ).toHaveLength(1);
    });

    it('update: 運転日を替えて、逆の扱いの臨時と番号が重なる日になるなら拒む', () => {
        const a = withOps('append', ['2027-03-22']);
        const rep = makeSpecial([a.weekday], ['2027-03-23'], 'replace', '置換');
        const snapshot = s(
            a.weekday,
            a.sp,
            { [a.sp.id.value]: ['91K'], [rep.id.value]: ['91K'] },
            [rep],
        );
        expect(() =>
            TimetablePolicy.updateSpecial(snapshot, a.sp.id.value, {
                operatingDates: ['2027-03-23'],
            }),
        ).toThrow('追加と置き換えの臨時で運用番号が重なって');
    });

    it('update: 運用が残る置き換えの臨時は親を替えられず、同じ親なら通す', () => {
        const { weekday, holiday } = setup();
        const sp = makeSpecial([weekday], ['2027-03-22'], 'replace');
        const snapshot = snap({
            regulars: [weekday, holiday],
            specials: [sp],
            operationNumbers: new Map([[sp.id.value, ['1']]]),
        });
        expect(() =>
            TimetablePolicy.updateSpecial(snapshot, sp.id.value, {
                parentCalendarIds: [holiday.id.value],
            }),
        ).toThrow('親を替えられません');
        expect(() =>
            TimetablePolicy.updateSpecial(snapshot, sp.id.value, {
                parentCalendarIds: [weekday.id.value],
            }),
        ).not.toThrow();
    });

    it('setReplacedTrips: この臨時の運用が割り当てている列車は置き換えられない', () => {
        const { weekday } = setup();
        const sp = makeSpecial([weekday], ['2027-03-22'], 'replace');
        const snapshot = snap({
            regulars: [weekday],
            specials: [sp],
            tripCalendarIds: new Map([['t1', weekday.id.value]]),
        });
        expect(() =>
            TimetablePolicy.setReplacedTrips(
                snapshot,
                sp.id.value,
                ['t1'],
                new Set(['t1']),
            ),
        ).toThrow('運用が割り当てられている');
        expect(
            TimetablePolicy.setReplacedTrips(snapshot, sp.id.value, ['t1']),
        ).toBeDefined();
    });

    const usage = (
        operationNumber: string,
        tripOperationListCount = 0,
        sightingCount = 0,
    ) => ({
        operationId: `op-${operationNumber}`,
        operationNumber,
        tripOperationListCount,
        sightingCount,
    });

    it('定期に運用を足すと operationsToCreate に入る', () => {
        const { weekday, sp } = withOps('append');
        const c = TimetablePolicy.addRegularOperations(
            s(weekday, sp, { [weekday.id.value]: ['1'] }),
            { regularId: weekday.id.value, operationNumbers: ['71', '72K'] },
        );
        expect(c.operationsToCreate).toEqual([
            { calendarId: weekday.id.value, operationNumber: '71' },
            { calendarId: weekday.id.value, operationNumber: '72K' },
        ]);
        expect(c.touchedCalendarIds).toEqual(
            expect.arrayContaining([weekday.id.value, sp.id.value]),
        );
    });

    it('すでにある番号・送った中の重なりは 422', () => {
        const { weekday, sp } = withOps('append');
        const snapshot = s(weekday, sp, { [weekday.id.value]: ['1'] });
        expect(() =>
            TimetablePolicy.addRegularOperations(snapshot, {
                regularId: weekday.id.value,
                operationNumbers: ['1'],
            }),
        ).toThrow('同じダイヤの中で運用番号が重なっています: 1');
        expect(() =>
            TimetablePolicy.addRegularOperations(snapshot, {
                regularId: weekday.id.value,
                operationNumbers: ['2', '2'],
            }),
        ).toThrow('同じダイヤの中で運用番号が重なっています: 2');
    });

    it('子の追加の臨時と同じ番号は 422、置き換えの臨時と同じ番号は通る', () => {
        const a = withOps('append');
        expect(() =>
            TimetablePolicy.addRegularOperations(
                s(a.weekday, a.sp, { [a.sp.id.value]: ['91K'] }),
                { regularId: a.weekday.id.value, operationNumbers: ['91K'] },
            ),
        ).toThrow(
            '追加の臨時ダイヤと同じ運用番号は、親の定期ダイヤには足せません: 91K',
        );
        const r = withOps('replace');
        expect(() =>
            TimetablePolicy.addRegularOperations(
                s(r.weekday, r.sp, { [r.sp.id.value]: ['91K'] }),
                { regularId: r.weekday.id.value, operationNumbers: ['91K'] },
            ),
        ).not.toThrow();
    });

    it('removeOperations は 1 つでも使われていれば何も消さずに 422 で、番号が message に入る', () => {
        const { weekday, sp } = withOps('append');
        expect(() =>
            TimetablePolicy.removeOperations(s(weekday, sp), {
                calendarId: sp.id.value,
                operations: [usage('71'), usage('72K', 0, 1)],
            }),
        ).toThrow('列車か目撃が残っている運用は削除できません: 72K');
        expect(() =>
            TimetablePolicy.removeOperations(s(weekday, sp), {
                calendarId: sp.id.value,
                operations: [usage('71', 1), usage('72K', 0, 1)],
            }),
        ).toThrow('列車か目撃が残っている運用は削除できません: 71, 72K');
    });

    it('removeOperations は定期でも臨時でも operationIdsToDelete に全部入れる', () => {
        const { weekday, sp } = withOps('append');
        const ops = [usage('71'), usage('72K')];
        const cs = TimetablePolicy.removeOperations(s(weekday, sp), {
            calendarId: sp.id.value,
            operations: ops,
        });
        expect(cs.operationIdsToDelete).toEqual(['op-71', 'op-72K']);
        expect(cs.touchedCalendarIds).toEqual(
            expect.arrayContaining([sp.id.value, weekday.id.value]),
        );
        const cr = TimetablePolicy.removeOperations(s(weekday, sp), {
            calendarId: weekday.id.value,
            operations: ops,
        });
        expect(cr.operationIdsToDelete).toEqual(['op-71', 'op-72K']);
        expect(cr.touchedCalendarIds).toEqual(
            expect.arrayContaining([weekday.id.value, sp.id.value]),
        );
        expect(() =>
            TimetablePolicy.removeOperations(s(weekday, sp), {
                calendarId: 'nope',
                operations: ops,
            }),
        ).toThrow(UseCaseError);
    });

    it('親から写す: replace で運用が空なら指示を返す', () => {
        const { weekday, sp } = withOps('replace');
        const c = TimetablePolicy.copyParentOperations(s(weekday, sp), {
            specialId: sp.id.value,
        });
        expect(c.operationCopy).toEqual({
            fromCalendarId: weekday.id.value,
            toCalendarId: sp.id.value,
        });
    });

    it('親から写せない: replace でない・運用が既にある', () => {
        const a = withOps('append');
        expect(() =>
            TimetablePolicy.copyParentOperations(s(a.weekday, a.sp), {
                specialId: a.sp.id.value,
            }),
        ).toThrow(UseCaseError);
        const r = withOps('replace');
        expect(() =>
            TimetablePolicy.copyParentOperations(
                s(r.weekday, r.sp, { [r.sp.id.value]: ['1'] }),
                { specialId: r.sp.id.value },
            ),
        ).toThrow('既にある');
    });

    it('update: 運用が残っていると operationMode を替えられず、なければ替えられる', () => {
        const { weekday, sp } = withOps('append');
        for (const mode of ['replace', 'none'] as const) {
            expect(() =>
                TimetablePolicy.updateSpecial(
                    s(weekday, sp, { [sp.id.value]: ['91K'] }),
                    sp.id.value,
                    { operationMode: mode },
                ),
            ).toThrow('運用が残っている');
        }
        // 同じ値なら通る
        TimetablePolicy.updateSpecial(
            s(weekday, sp, { [sp.id.value]: ['91K'] }),
            sp.id.value,
            { operationMode: 'append' },
        );
        const free = withOps('append');
        TimetablePolicy.updateSpecial(
            s(free.weekday, free.sp),
            free.sp.id.value,
            {
                operationMode: 'replace',
            },
        );
    });

    it('update: 運用のある append の親を、同じ番号の運用を持つ親へ付け替えると拒む', () => {
        const { weekday, holiday } = setup();
        const sp = makeSpecial([weekday], ['2027-03-22'], 'append');
        const snapshot = snap({
            regulars: [weekday, holiday],
            specials: [sp],
            operationNumbers: new Map([
                [sp.id.value, ['91K']],
                [holiday.id.value, ['91K']],
            ]),
        });
        expect(() =>
            TimetablePolicy.updateSpecial(snapshot, sp.id.value, {
                parentCalendarIds: [holiday.id.value],
            }),
        ).toThrow('新しい親');
    });

    it('update: 番号が重ならない付け替えは通る', () => {
        const { weekday, holiday } = setup();
        const sp = makeSpecial([weekday], ['2027-03-22'], 'append');
        const snapshot = snap({
            regulars: [weekday, holiday],
            specials: [sp],
            operationNumbers: new Map([
                [sp.id.value, ['91K']],
                [holiday.id.value, ['10']],
            ]),
        });
        // 運転日が新しい親で有効でなければ別の理由で拒まれるので、運転日は変えず親を足すだけにする
        expect(() =>
            TimetablePolicy.updateSpecial(snapshot, sp.id.value, {
                parentCalendarIds: [weekday.id.value, holiday.id.value],
            }),
        ).not.toThrow();
    });
});

// ---- ダイヤ改正 ----
const TODAY = '2026-12-18';

const revReg = (
    name: string,
    days: 'weekday' | 'holiday' | 'other',
    startDate: string,
    endDate: string | null,
    rows: { date: string; exceptionType: 1 | 2 }[] = [],
) => {
    const w = days === 'weekday';
    const o = days === 'other';
    return RegularCalendar.reconstruct(
        {
            serviceId: 'svc-1',
            calendarName: name,
            rule: {
                sunday: o ? true : !w,
                monday: o ? true : w,
                tuesday: w,
                wednesday: w,
                thursday: w,
                friday: w,
                saturday: o ? false : !w,
                startDate,
                endDate,
            },
            rows,
        },
        new UniqueEntityId(),
    );
};

const revSetup = (
    wRows: { date: string; exceptionType: 1 | 2 }[] = [],
    hRows: { date: string; exceptionType: 1 | 2 }[] = [],
) => {
    const W = revReg('平日', 'weekday', '2026-03-14', null, wRows);
    const H = revReg('土休日', 'holiday', '2026-03-14', null, hRows);
    return { W, H };
};

const createInput = (
    W: RegularCalendar,
    H: RegularCalendar,
    over: Partial<{
        startDate: string;
        copyOperations: boolean;
        copyHolidays: boolean;
    }> = {},
) => ({
    currentIds: { weekdayId: W.id.value, holidayId: H.id.value },
    startDate: '2027-03-13',
    today: TODAY,
    copyOperations: true,
    copyHolidays: true,
    ...over,
});

describe('TimetablePolicy.createRevision', () => {
    it('新しい 2 行を作り、今の組の end_date を前日にする', () => {
        const { W, H } = revSetup();
        const { changes, revision } = TimetablePolicy.createRevision(
            snap({ regulars: [W, H] }),
            createInput(W, H),
        );
        expect(revision.created).toHaveLength(2);
        for (const c of revision.created) {
            expect(c.props.rule.startDate).toBe('2027-03-13');
            expect(c.props.rule.endDate).toBeNull();
        }
        expect(revision.created.map((c) => c.props.calendarName)).toEqual([
            '平日',
            '土休日',
        ]);
        expect(revision.created[0].dayPattern()).toBe('weekday');
        expect(revision.created[1].dayPattern()).toBe('holiday');
        expect(revision.ended.map((c) => c.props.rule.endDate)).toEqual([
            '2027-03-12',
            '2027-03-12',
        ]);
        expect(changes.saved).toHaveLength(4);
    });

    it('運用番号を全部写す（100 も）', () => {
        const { W, H } = revSetup();
        const snapshot = snap({
            regulars: [W, H],
            operationNumbers: new Map([[W.id.value, ['71', '100']]]),
        });
        const { changes, revision } = TimetablePolicy.createRevision(
            snapshot,
            createInput(W, H),
        );
        const newW = revision.created[0].id.value;
        expect(changes.operationsToCreate).toEqual([
            { calendarId: newW, operationNumber: '71' },
            { calendarId: newW, operationNumber: '100' },
        ]);
        // 1 回目で W・H の end_date が動いたので、作り直して渡す
        const { W: W2, H: H2 } = revSetup();
        const off = TimetablePolicy.createRevision(
            snap({
                regulars: [W2, H2],
                operationNumbers: new Map([[W2.id.value, ['71', '100']]]),
            }),
            createInput(W2, H2, { copyOperations: false }),
        );
        expect(off.changes.operationsToCreate ?? []).toEqual([]);
    });

    it('startDate 以後の祝日を同じ type で写す', () => {
        const { W, H } = revSetup([
            { date: '2027-03-12', exceptionType: 2 },
            { date: '2027-03-13', exceptionType: 2 },
            { date: '2027-03-22', exceptionType: 2 },
        ]);
        const { changes, revision } = TimetablePolicy.createRevision(
            snap({ regulars: [W, H] }),
            createInput(W, H),
        );
        expect(revision.created[0].props.rows).toEqual([
            { date: '2027-03-13', exceptionType: 2 },
            { date: '2027-03-22', exceptionType: 2 },
        ]);
        expect(revision.copiedHolidayDates).toEqual([
            '2027-03-13',
            '2027-03-22',
        ]);
        expect(changes.calendarDateMemoCopies).toEqual([
            {
                fromCalendarId: W.id.value,
                toCalendarId: revision.created[0].id.value,
                dates: ['2027-03-13', '2027-03-22'],
            },
        ]);
    });

    it('copyHolidays が false なら写さない', () => {
        const { W, H } = revSetup([{ date: '2027-03-22', exceptionType: 2 }]);
        const { changes, revision } = TimetablePolicy.createRevision(
            snap({ regulars: [W, H] }),
            createInput(W, H, { copyHolidays: false }),
        );
        expect(revision.created[0].props.rows).toEqual([]);
        expect(revision.copiedHolidayDates).toEqual([]);
        expect(changes.calendarDateMemoCopies ?? []).toEqual([]);
    });

    it('始まりの日が今日以前・今の組の start_date 以前・end_date が入っていれば 422', () => {
        const { W, H } = revSetup();
        const run = (s: RegularCalendar[], startDate: string) =>
            TimetablePolicy.createRevision(
                snap({ regulars: s }),
                createInput(s[0], s[1], { startDate }),
            );
        expect(() => run([W, H], '2026-12-18')).toThrow(UseCaseError);
        const old = revSetup();
        expect(() => run([old.W, old.H], '2026-03-14')).toThrow(UseCaseError);
        const ended = revReg('平日', 'weekday', '2026-03-14', '2027-12-31');
        const h2 = revReg('土休日', 'holiday', '2026-03-14', null);
        expect(() => run([ended, h2], '2027-03-13')).toThrow(UseCaseError);
    });

    it('改正をまたぐ臨時があれば 422', () => {
        const { W, H } = revSetup();
        const sp = makeSpecial([W], ['2027-03-15']);
        expect(() =>
            TimetablePolicy.createRevision(
                snap({ regulars: [W, H], specials: [sp] }),
                createInput(W, H),
            ),
        ).toThrow('どの親の定期も有効でない日は運転日にできません');
    });

    it('子の運休日つきの end_date と、子の臨時の期間が新しい終わりの日になる', () => {
        const { W, H } = revSetup();
        const sp = makeSpecial([W, H], ['2027-03-01']);
        const sp2 = makeSpecial([W], ['2027-03-02'], 'append', '別');
        const cancellable = CancellableCalendar.createFor(W, [sp2]);
        const tripId = 'trip-1';
        const { changes } = TimetablePolicy.createRevision(
            snap({
                regulars: [W, H],
                specials: [sp, sp2],
                cancellables: [cancellable],
                tripCalendarIds: new Map([[tripId, cancellable.id.value]]),
            }),
            createInput(W, H),
        );
        expect(cancellable.props.rule.endDate).toBe('2027-03-12');
        expect(sp.props.rule.endDate).toBe('2027-03-12');
        for (const c of [cancellable, sp, sp2]) {
            expect(changes.saved).toContain(c);
            expect(changes.touchedCalendarIds).toContain(c.id.value);
        }
    });

    it('other の定期には触らない', () => {
        const { W, H } = revSetup();
        const o = revReg('その他', 'other', '2026-03-14', null);
        const { changes } = TimetablePolicy.createRevision(
            snap({ regulars: [W, H, o] }),
            createInput(W, H),
        );
        expect(changes.saved).not.toContain(o);
        expect(changes.deleted).not.toContain(o);
    });
});

describe('TimetablePolicy.moveRevision', () => {
    const pairs = (
        prevWRows: { date: string; exceptionType: 1 | 2 }[] = [],
        newWRows: { date: string; exceptionType: 1 | 2 }[] = [],
    ) => {
        const pW = revReg(
            '平日',
            'weekday',
            '2023-03-18',
            '2027-03-12',
            prevWRows,
        );
        const pH = revReg('土休日', 'holiday', '2023-03-18', '2027-03-12');
        const nW = revReg('平日', 'weekday', '2027-03-13', null, newWRows);
        const nH = revReg('土休日', 'holiday', '2027-03-13', null);
        return { pW, pH, nW, nH };
    };
    const moveInput = (
        p: ReturnType<typeof pairs>,
        from: string,
        to: string,
        today = TODAY,
    ) => ({
        latestIds: { weekdayId: p.nW.id.value, holidayId: p.nH.id.value },
        previousIds: { weekdayId: p.pW.id.value, holidayId: p.pH.id.value },
        from,
        to,
        today,
    });
    const all = (p: ReturnType<typeof pairs>) => [p.pW, p.pH, p.nW, p.nH];

    it('後ろへ動かすと、新しい組の start_date と前の組の end_date が一緒に動く', () => {
        const p = pairs([], [{ date: '2027-03-15', exceptionType: 2 }]);
        const { revision } = TimetablePolicy.moveRevision(
            snap({ regulars: all(p) }),
            moveInput(p, '2027-03-13', '2027-03-20'),
        );
        expect(revision.created[0].props.rule.startDate).toBe('2027-03-20');
        expect(revision.ended[0].props.rule.endDate).toBe('2027-03-19');
        expect(revision.created[0].props.rows).toEqual([
            { date: '2027-03-15', exceptionType: 2 },
        ]);
        expect(revision.created).toEqual([p.nW, p.nH]);
        expect(revision.ended).toEqual([p.pW, p.pH]);
    });

    it('前へ動かすと、新しく入った日の祝日を前の組から写す', () => {
        const p = pairs([{ date: '2027-03-08', exceptionType: 2 }]);
        const { changes, revision } = TimetablePolicy.moveRevision(
            snap({ regulars: all(p) }),
            moveInput(p, '2027-03-13', '2027-03-06'),
        );
        expect(revision.created[0].props.rows).toEqual([
            { date: '2027-03-08', exceptionType: 2 },
        ]);
        expect(revision.copiedHolidayDates).toEqual(['2027-03-08']);
        expect(changes.calendarDateMemoCopies).toEqual([
            {
                fromCalendarId: p.pW.id.value,
                toCalendarId: p.nW.id.value,
                dates: ['2027-03-08'],
            },
        ]);
        expect(p.nW.props.rule.startDate).toBe('2027-03-06');
        expect(p.pW.props.rule.endDate).toBe('2027-03-05');
    });

    it('後ろへ動かすと、新しい組にだけある [from, to) の祝日を前の組へ写し、memo も写す', () => {
        const p = pairs(
            [{ date: '2027-03-01', exceptionType: 2 }],
            [
                { date: '2027-03-15', exceptionType: 2 },
                { date: '2027-03-25', exceptionType: 2 },
            ],
        );
        const { changes, revision } = TimetablePolicy.moveRevision(
            snap({ regulars: all(p) }),
            moveInput(p, '2027-03-13', '2027-03-20'),
        );
        expect(p.pW.props.rows).toEqual([
            { date: '2027-03-01', exceptionType: 2 },
            { date: '2027-03-15', exceptionType: 2 },
        ]);
        expect(p.nW.props.rows).toEqual([
            { date: '2027-03-15', exceptionType: 2 },
            { date: '2027-03-25', exceptionType: 2 },
        ]);
        expect(revision.copiedHolidayDates).toEqual(['2027-03-15']);
        expect(changes.calendarDateMemoCopies).toEqual([
            {
                fromCalendarId: p.nW.id.value,
                toCalendarId: p.pW.id.value,
                dates: ['2027-03-15'],
            },
        ]);
    });

    it('新しい組にその日の行があれば写さない', () => {
        const p = pairs(
            [{ date: '2027-03-08', exceptionType: 2 }],
            [{ date: '2027-03-08', exceptionType: 2 }],
        );
        const { changes, revision } = TimetablePolicy.moveRevision(
            snap({ regulars: all(p) }),
            moveInput(p, '2027-03-13', '2027-03-06'),
        );
        expect(revision.created[0].props.rows).toHaveLength(1);
        expect(revision.copiedHolidayDates).toEqual([]);
        expect(changes.calendarDateMemoCopies ?? []).toEqual([]);
    });

    it('from か to が今日以前、to が前の組の start_date 以前、to が from と同じなら 422', () => {
        const run = (from: string, to: string, today = TODAY) => {
            const p = pairs();
            return () =>
                TimetablePolicy.moveRevision(
                    snap({ regulars: all(p) }),
                    moveInput(p, from, to, today),
                );
        };
        expect(run('2027-03-13', '2026-12-18')).toThrow(UseCaseError);
        expect(run('2027-03-13', '2027-03-20', '2027-03-13')).toThrow(
            UseCaseError,
        );
        expect(run('2027-03-13', '2023-03-18')).toThrow(UseCaseError);
        expect(run('2027-03-13', '2027-03-13')).toThrow(UseCaseError);
    });
});

describe('TimetablePolicy.cancelRevision', () => {
    const base = () => {
        const pW = revReg('平日', 'weekday', '2023-03-18', '2027-03-12');
        const pH = revReg('土休日', 'holiday', '2023-03-18', '2027-03-12');
        const nW = revReg('平日', 'weekday', '2027-03-13', null);
        const nH = revReg('土休日', 'holiday', '2027-03-13', null);
        return { pW, pH, nW, nH };
    };
    const input = (
        p: ReturnType<typeof base>,
        over: {
            startDate?: string;
            usage?: Partial<{
                tripCount: number;
                tripOperationListCount: number;
                sightingCount: number;
            }>;
        } = {},
    ) => ({
        latestIds: { weekdayId: p.nW.id.value, holidayId: p.nH.id.value },
        previousIds: { weekdayId: p.pW.id.value, holidayId: p.pH.id.value },
        startDate: over.startDate ?? '2027-03-13',
        today: TODAY,
        usage: {
            tripCount: 0,
            tripOperationListCount: 0,
            sightingCount: 0,
            ...over.usage,
        },
    });

    it('2 行を deleted に入れ、前の組の end_date を null に戻す', () => {
        const p = base();
        const changes = TimetablePolicy.cancelRevision(
            snap({ regulars: [p.pW, p.pH, p.nW, p.nH] }),
            input(p),
        );
        expect(changes.deleted).toEqual([p.nW, p.nH]);
        expect(p.pW.props.rule.endDate).toBeNull();
        expect(p.pH.props.rule.endDate).toBeNull();
        expect(changes.saved).toEqual([p.pW, p.pH]);
        expect(changes.touchedCalendarIds).toContain(p.nW.id.value);
    });

    it('前の組を親に持つ臨時の end_date を取り消したあとで計算し直す', () => {
        const p = base();
        const sp = makeSpecial([p.pW], ['2027-03-10']);
        expect(sp.props.rule.endDate).toBe('2027-03-12');
        TimetablePolicy.cancelRevision(
            snap({ regulars: [p.pW, p.pH, p.nW, p.nH], specials: [sp] }),
            input(p),
        );
        expect(sp.props.rule.endDate).toBeNull();
    });

    it('列車・子・目撃・運用の割り当てがあれば 422', () => {
        const expectReject = (
            usage: Partial<{
                tripCount: number;
                tripOperationListCount: number;
                sightingCount: number;
            }>,
            extra: Partial<TimetableSnapshot> = {},
        ) => {
            const p = base();
            expect(() =>
                TimetablePolicy.cancelRevision(
                    snap({ regulars: [p.pW, p.pH, p.nW, p.nH], ...extra }),
                    input(p, { usage }),
                ),
            ).toThrow(UseCaseError);
        };
        expectReject({ tripCount: 1 });
        expectReject({ sightingCount: 1 });
        expectReject({ tripOperationListCount: 1 });
        const p = base();
        const sp = makeSpecial([p.nW], ['2027-03-22']);
        expect(() =>
            TimetablePolicy.cancelRevision(
                snap({
                    regulars: [p.pW, p.pH, p.nW, p.nH],
                    specials: [sp],
                }),
                input(p),
            ),
        ).toThrow(UseCaseError);
        const q = base();
        const sp2 = makeSpecial([q.nW], ['2027-03-22']);
        const cc = CancellableCalendar.createFor(q.nW, [sp2]);
        expect(() =>
            TimetablePolicy.cancelRevision(
                snap({
                    regulars: [q.pW, q.pH, q.nW, q.nH],
                    cancellables: [cc],
                }),
                input(q),
            ),
        ).toThrow(UseCaseError);
    });

    it('startDate が今日以前なら 422', () => {
        const p = base();
        expect(() =>
            TimetablePolicy.cancelRevision(
                snap({ regulars: [p.pW, p.pH, p.nW, p.nH] }),
                input(p, { startDate: '2026-12-18' }),
            ),
        ).toThrow(UseCaseError);
    });
});

describe('TimetablePolicy.addDates・removeDates', () => {
    const regularWith = (
        days: 'weekday' | 'holiday',
        rows: { date: string; exceptionType: 1 | 2 }[] = [],
        startDate: string | null = null,
        endDate: string | null = null,
    ) =>
        RegularCalendar.reconstruct(
            {
                serviceId: 'svc-1',
                calendarName: days === 'weekday' ? '平日' : '土休日',
                rule: rule(days, startDate, endDate),
                rows,
            },
            new UniqueEntityId(),
        );
    const rowsOf = (c: {
        props: { rows: readonly { date: string; exceptionType: number }[] };
    }) => c.props.rows.map((r) => [r.date, r.exceptionType]);

    it('weekday には type2、holiday と臨時には type1 で足す', () => {
        const fresh = () => {
            const w = regularWith('weekday');
            const h = regularWith('holiday');
            const s = makeSpecial([w], ['2027-03-22']);
            return { w, h, s, base: snap({ regulars: [w, h], specials: [s] }) };
        };
        const a = fresh();
        const cw = TimetablePolicy.addDates(a.base, {
            calendarId: a.w.id.value,
            dates: ['2027-03-24'],
        });
        expect(cw.saved).toContain(a.w);
        expect(rowsOf(a.w)).toEqual([['2027-03-24', 2]]);
        const b = fresh();
        const ch = TimetablePolicy.addDates(b.base, {
            calendarId: b.h.id.value,
            dates: ['2027-03-24'],
        });
        expect(ch.saved).toContain(b.h);
        expect(rowsOf(b.h)).toEqual([['2027-03-24', 1]]);
        const c = fresh();
        const cs = TimetablePolicy.addDates(c.base, {
            calendarId: c.s.id.value,
            dates: ['2027-03-23'],
        });
        expect(cs.saved).toContain(c.s);
        expect(rowsOf(c.s)).toEqual([
            ['2027-03-22', 1],
            ['2027-03-23', 1],
        ]);
    });

    it('other の定期は 422', () => {
        const o = RegularCalendar.reconstruct(
            {
                serviceId: 'svc-1',
                calendarName: '他',
                rule: { ...rule('weekday'), monday: false },
                rows: [],
            },
            new UniqueEntityId(),
        );
        expect(() =>
            TimetablePolicy.addDates(snap({ regulars: [o] }), {
                calendarId: o.id.value,
                dates: ['2027-03-23'],
            }),
        ).toThrow(UseCaseError);
    });

    it('どちらでもないカレンダーは 422', () => {
        const w = regularWith('weekday');
        expect(() =>
            TimetablePolicy.addDates(snap({ regulars: [w] }), {
                calendarId: 'nothing',
                dates: ['2027-03-23'],
            }),
        ).toThrow('日付を書けるのは定期ダイヤと臨時ダイヤだけです');
    });

    it('重なり・すでにある日・期間の外は 422 で、当たった日付が message に入る', () => {
        const w = regularWith(
            'weekday',
            [{ date: '2028-02-11', exceptionType: 2 }],
            '2028-01-01',
            '2028-12-31',
        );
        const base = snap({ regulars: [w] });
        const id = w.id.value;
        expect(() =>
            TimetablePolicy.addDates(base, {
                calendarId: id,
                dates: ['2028-01-10', '2028-02-11'],
            }),
        ).toThrow('すでに日付があります: 2028-02-11');
        expect(rowsOf(w)).toEqual([['2028-02-11', 2]]);
        expect(() =>
            TimetablePolicy.addDates(base, {
                calendarId: id,
                dates: ['2028-01-10', '2028-01-10', '2028-01-12', '2028-01-12'],
            }),
        ).toThrow('同じ日付が重なっています: 2028-01-10, 2028-01-12');
        expect(() =>
            TimetablePolicy.addDates(base, {
                calendarId: id,
                dates: ['2027-12-31', '2029-01-01', '2028-03-01'],
            }),
        ).toThrow('ダイヤの期間の外の日付です: 2027-12-31, 2029-01-01');
        expect(rowsOf(w)).toEqual([['2028-02-11', 2]]);
    });

    it('remove で無い日は 422', () => {
        const w = regularWith('weekday', [
            { date: '2028-02-11', exceptionType: 2 },
        ]);
        expect(() =>
            TimetablePolicy.removeDates(snap({ regulars: [w] }), {
                calendarId: w.id.value,
                dates: ['2028-02-11', '2028-02-12'],
            }),
        ).toThrow('日付がありません: 2028-02-12');
        expect(rowsOf(w)).toEqual([['2028-02-11', 2]]);
    });

    it('定期の remove は行を外して saved に入れる', () => {
        const w = regularWith('weekday', [
            { date: '2028-02-11', exceptionType: 2 },
            { date: '2028-02-12', exceptionType: 2 },
        ]);
        const c = TimetablePolicy.removeDates(snap({ regulars: [w] }), {
            calendarId: w.id.value,
            dates: ['2028-02-11'],
        });
        expect(c.saved).toContain(w);
        expect(rowsOf(w)).toEqual([['2028-02-12', 2]]);
    });

    it('臨時の運転日を外すと、結んだ運休日つきの type2 からも外れる', () => {
        const h = regularWith('holiday');
        const s = makeSpecial([h], ['2027-03-20', '2027-03-21'], 'replace');
        const cancel = CancellableCalendar.createFor(h, [s]);
        expect(cancel.props.rows.map((r) => r.date)).toContain('2027-03-21');
        const changes = TimetablePolicy.removeDates(
            snap({
                regulars: [h],
                specials: [s],
                cancellables: [cancel],
                tripCalendarIds: new Map([['t1', cancel.id.value]]),
            }),
            { calendarId: s.id.value, dates: ['2027-03-21'] },
        );
        expect(cancel.props.rows.map((r) => r.date)).not.toContain(
            '2027-03-21',
        );
        expect(cancel.props.rows.map((r) => r.date)).toContain('2027-03-20');
        expect(changes.saved).toContain(cancel);
    });

    it('平日ダイヤに運休日を先に足すと、両方を親にした臨時の運転日が 422', () => {
        const w = regularWith('weekday');
        const h = regularWith('holiday');
        const s = makeSpecial([w, h], ['2028-01-10']);
        expect(() =>
            TimetablePolicy.addDates(
                snap({ regulars: [w, h], specials: [s] }),
                { calendarId: w.id.value, dates: ['2028-01-10'] },
            ),
        ).toThrow('どの親の定期も有効でない日は運転日にできません');
    });

    it('土休日ダイヤを先に足すと通り、そのあと平日ダイヤに足しても通る', () => {
        const w = regularWith('weekday');
        const h = regularWith('holiday');
        const s = makeSpecial([w, h], ['2028-01-10']);
        expect(() =>
            TimetablePolicy.addDates(
                snap({ regulars: [w, h], specials: [s] }),
                { calendarId: h.id.value, dates: ['2028-01-10'] },
            ),
        ).not.toThrow();
        const w2 = regularWith('weekday');
        const h2 = regularWith('holiday', [
            { date: '2028-01-10', exceptionType: 1 },
        ]);
        const s2 = makeSpecial([w2, h2], ['2028-01-10']);
        expect(() =>
            TimetablePolicy.addDates(
                snap({ regulars: [w2, h2], specials: [s2] }),
                { calendarId: w2.id.value, dates: ['2028-01-10'] },
            ),
        ).not.toThrow();
    });

    it('臨時の運転日を足して、同じ日に置き換えが 2 つ・追加どうしの番号の重なり・追加と置き換えの番号の重なりになれば 422', () => {
        const w = regularWith('weekday');
        // 置き換えが 2 つ
        const r1 = makeSpecial([w], ['2027-03-22'], 'replace', 'R1');
        const r2 = makeSpecial([w], ['2027-03-23'], 'replace', 'R2');
        expect(() =>
            TimetablePolicy.addDates(
                snap({ regulars: [w], specials: [r1, r2] }),
                { calendarId: r2.id.value, dates: ['2027-03-22'] },
            ),
        ).toThrow('同じ日に置き換えの臨時を 2 つ有効にはできません');
        // 追加どうし
        const a1 = makeSpecial([w], ['2027-03-22'], 'append', 'A1');
        const a2 = makeSpecial([w], ['2027-03-23'], 'append', 'A2');
        expect(() =>
            TimetablePolicy.addDates(
                snap({
                    regulars: [w],
                    specials: [a1, a2],
                    operationNumbers: new Map([
                        [a1.id.value, ['91K']],
                        [a2.id.value, ['91K']],
                    ]),
                }),
                { calendarId: a2.id.value, dates: ['2027-03-22'] },
            ),
        ).toThrow('同じ日に同じ運用番号の臨時が重なっています');
        // 追加と置き換え
        const r3 = makeSpecial([w], ['2027-03-22'], 'replace', 'R3');
        const a3 = makeSpecial([w], ['2027-03-23'], 'append', 'A3');
        expect(() =>
            TimetablePolicy.addDates(
                snap({
                    regulars: [w],
                    specials: [r3, a3],
                    operationNumbers: new Map([
                        [r3.id.value, ['91K']],
                        [a3.id.value, ['91K']],
                    ]),
                }),
                { calendarId: a3.id.value, dates: ['2027-03-22'] },
            ),
        ).toThrow('追加と置き換えの臨時で運用番号が重なっています');
    });

    it('臨時の運転日を全部外すと 422', () => {
        const w = regularWith('weekday');
        const s = makeSpecial([w], ['2027-03-22']);
        expect(() =>
            TimetablePolicy.removeDates(
                snap({ regulars: [w], specials: [s] }),
                { calendarId: s.id.value, dates: ['2027-03-22'] },
            ),
        ).toThrow('運転日をすべては外せません。臨時ダイヤを消してください');
        expect(s.props.operatingDates).toEqual(['2027-03-22']);
    });

    it('touchedCalendarIds に、そのカレンダー・親・子の運休日つきが入る', () => {
        const w = regularWith('weekday');
        const s = makeSpecial([w], ['2027-03-22'], 'replace');
        const cancel = CancellableCalendar.createFor(w, [s]);
        const changes = TimetablePolicy.addDates(
            snap({
                regulars: [w],
                specials: [s],
                cancellables: [cancel],
                tripCalendarIds: new Map([['t1', cancel.id.value]]),
            }),
            { calendarId: s.id.value, dates: ['2027-03-23'] },
        );
        expect(changes.touchedCalendarIds).toEqual(
            expect.arrayContaining([s.id.value, w.id.value, cancel.id.value]),
        );
    });
});

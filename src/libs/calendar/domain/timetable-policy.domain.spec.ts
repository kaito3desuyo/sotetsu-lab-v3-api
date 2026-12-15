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

describe('TimetablePolicy.replaceRegularRows', () => {
    it('定期の行を替えると運休日つきも作り直され saved に入る', () => {
        const { weekday } = setup();
        const sp = makeSpecial([weekday], ['2027-03-22']);
        const cancel = CancellableCalendar.createFor(weekday, [sp]);
        const changes = TimetablePolicy.replaceRegularRows(
            snap({
                regulars: [weekday],
                specials: [sp],
                cancellables: [cancel],
                tripCalendarIds: new Map([['B', cancel.id.value]]),
            }),
            weekday.id.value,
            [{ date: '2027-03-24', exceptionType: 2 }],
        );
        expect(changes.saved).toEqual(
            expect.arrayContaining([weekday, cancel]),
        );
        expect(cancel.props.rows).toContainEqual({
            date: '2027-03-24',
            exceptionType: 2,
        });
    });

    it('臨時の運転日が無効になる行の差し替えは拒む', () => {
        const { weekday } = setup();
        const sp = makeSpecial([weekday], ['2027-03-22']);
        expect(() =>
            TimetablePolicy.replaceRegularRows(
                snap({ regulars: [weekday], specials: [sp] }),
                weekday.id.value,
                [{ date: '2027-03-22', exceptionType: 2 }],
            ),
        ).toThrow('どの親の定期も有効でない日');
    });
});

describe('TimetablePolicy 親が 2 つの臨時', () => {
    // 2027-03-20（土）は休日の定期だけが有効、03-22（月）は平日の定期だけが有効
    it('片方の親の行を替えて、どの親も有効でない日ができると拒む', () => {
        const { weekday, holiday } = setup();
        const sp = makeSpecial([weekday, holiday], ['2027-03-22']);
        expect(() =>
            TimetablePolicy.replaceRegularRows(
                snap({ regulars: [weekday, holiday], specials: [sp] }),
                weekday.id.value,
                [{ date: '2027-03-22', exceptionType: 2 }],
            ),
        ).toThrow('どの親の定期も有効でない日');
    });

    it('もう片方の親が有効な日なら通る', () => {
        const { weekday, holiday } = setup();
        const sp = makeSpecial([weekday, holiday], ['2027-03-20']);
        const changes = TimetablePolicy.replaceRegularRows(
            snap({ regulars: [weekday, holiday], specials: [sp] }),
            weekday.id.value,
            [{ date: '2027-03-22', exceptionType: 2 }],
        );
        expect(changes.touchedCalendarIds).toEqual(
            expect.arrayContaining([weekday.id.value]),
        );
    });

    it('読んだ臨時の親がスナップショットに無ければ UnexpectedError（臨時と欠けた親の id が context に入る）', () => {
        const { weekday, holiday } = setup();
        const sp = makeSpecial([weekday, holiday], ['2027-03-22']);
        try {
            TimetablePolicy.replaceRegularRows(
                snap({ regulars: [weekday], specials: [sp] }),
                weekday.id.value,
                [],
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
            TimetablePolicy.replaceRegularRows(
                snap({ regulars: [weekday], specials: [sp] }),
                weekday.id.value,
                [],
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

    it('運用の削除: 割り当てか目撃が残れば拒み、なければ id を返す', () => {
        const { weekday, sp } = withOps('append');
        const base = { specialId: sp.id.value, operationId: 'op-1' };
        for (const usage of [
            { tripOperationListCount: 1, sightingCount: 0 },
            { tripOperationListCount: 0, sightingCount: 2 },
        ]) {
            expect(() =>
                TimetablePolicy.removeOperation(s(weekday, sp), {
                    ...base,
                    usage,
                }),
            ).toThrow(UseCaseError);
        }
        const c = TimetablePolicy.removeOperation(s(weekday, sp), {
            ...base,
            usage: { tripOperationListCount: 0, sightingCount: 0 },
        });
        expect(c.operationIdsToDelete).toEqual(['op-1']);
        expect(c.touchedCalendarIds).toContain(weekday.id.value);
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

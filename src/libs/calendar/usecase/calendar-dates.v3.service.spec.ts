import { ConflictException } from '@nestjs/common';
import { UseCaseError } from '../../../core/classes/custom-error.js';
import { UniqueEntityId } from '../../../core/classes/unique-entity-id.js';
import {
    CancellableCalendar,
    RegularCalendar,
    SpecialCalendar,
} from '../domain/calendar.domain.js';
import {
    TimetablePolicy,
    type TimetableSnapshot,
} from '../domain/timetable-policy.domain.js';
import { CalendarDatesV3Service } from './calendar-dates.v3.service.js';
import { TimetableCommitEffects } from './timetable-commit-effects.js';

const REGULAR = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const LOCK = "query:SELECT pg_advisory_xact_lock(hashtext('timetable-write'))";

const holidayRule = {
    sunday: true,
    monday: false,
    tuesday: false,
    wednesday: false,
    thursday: false,
    friday: false,
    saturday: true,
    startDate: '2026-01-01',
    endDate: null as string | null,
};
const regular = (
    rows: { date: string; exceptionType: 1 | 2 }[] = [],
    rule = holidayRule,
) =>
    RegularCalendar.reconstruct(
        { serviceId: 's', calendarName: '土休日', rule, rows },
        new UniqueEntityId(REGULAR),
    );

describe('CalendarDatesV3Service', () => {
    let calls: string[];
    let found: unknown;
    let snapshot: TimetableSnapshot;
    let current: { date: string; memo: string | null }[];
    let deps: ReturnType<typeof makeDeps>;
    let service: CalendarDatesV3Service;
    const manager = {
        query: vi.fn(async (sql: string) => {
            calls.push(`query:${sql}`);
        }),
    };

    function makeDeps() {
        return {
            dataSource: {
                transaction: vi.fn(async (cb: (m: unknown) => unknown) => {
                    calls.push('begin');
                    const r = await cb(manager);
                    calls.push('commit');
                    return r;
                }),
            },
            repository: {
                findById: vi.fn(async () => {
                    calls.push('findById');
                    return found;
                }),
                save: vi.fn(async () => {
                    calls.push('save');
                }),
                delete: vi.fn(async () => {
                    calls.push('delete');
                }),
            },
            loader: {
                load: vi.fn(async () => {
                    calls.push('load');
                    return snapshot;
                }),
            },
            trips: { moveTrips: vi.fn(async () => undefined) },
            dates: {
                setMemos: vi.fn(async () => {
                    calls.push('setMemos');
                }),
                findRowsByCalendarId: vi.fn(async () => {
                    calls.push('findRows');
                    return current;
                }),
            },
            cdn: { invalidate: vi.fn(async () => true) },
            shared: {
                invalidateAfterWrite: vi.fn(async () => new Map()),
                forgetWrite: vi.fn(async () => undefined),
            },
            socket: { send: vi.fn(async () => undefined) },
        };
    }

    beforeEach(() => {
        calls = [];
        current = [];
        found = regular();
        snapshot = {
            regulars: [],
            specials: [],
            cancellables: [],
            operationNumbers: new Map(),
            tripCalendarIds: new Map(),
        };
        deps = makeDeps();
        service = new CalendarDatesV3Service(
            deps.dataSource as never,
            deps.repository as never,
            deps.loader as never,
            deps.trips as never,
            deps.dates as never,
            new TimetableCommitEffects(
                deps.cdn as never,
                deps.shared as never,
                deps.socket as never,
            ),
        );
        // 今は 2026-10-27 04:30（運行日は 10-27）
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-10-27T04:30:00+09:00'));
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    const tagsOf = () =>
        (
            deps.cdn.invalidate.mock.calls as unknown as [{ tags: string[] }][]
        )[0][0].tags;

    const setup = (
        rows: { date: string; memo: string | null }[],
        reg = regular(),
    ) => {
        current = rows;
        reg.replaceRows(
            rows.map((r) => ({ date: r.date, exceptionType: 1 as const })),
        );
        found = reg;
        snapshot.regulars = [reg];
        return reg;
    };

    it('足す日・消す日・memo の変わる日を 1 回で書き、変わった日の分だけ失効する', async () => {
        setup([
            { date: '2026-10-01', memo: '古い' },
            { date: '2026-11-03', memo: null },
            { date: '2027-01-01', memo: '同じ' },
        ]);
        await service.replaceDates(REGULAR, [
            { date: '2026-11-03', memo: '祝' },
            { date: '2027-01-01', memo: '同じ' },
            { date: '2027-11-24' },
            { date: '2027-12-01', memo: null },
        ]);

        expect(deps.loader.load).toHaveBeenCalledWith(manager, [REGULAR], {
            dates: expect.arrayContaining([
                '2026-10-01',
                '2026-11-03',
                '2027-11-24',
            ]),
        });
        expect(calls).toEqual([
            'begin',
            LOCK,
            'findById',
            'findRows',
            'load',
            'save',
            'setMemos',
            'commit',
        ]);
        // memo は変わる日だけ（同じ値・新しい日の null は書かない）
        expect(deps.dates.setMemos).toHaveBeenCalledWith(manager, REGULAR, [
            { date: '2026-11-03', memo: '祝' },
        ]);
        const saved = (
            deps.repository.save.mock.calls as unknown as [
                unknown,
                RegularCalendar,
            ][]
        )[0][1];
        expect(saved.props.rows.map((r) => r.date)).toEqual([
            '2026-11-03',
            '2027-01-01',
            '2027-11-24',
            '2027-12-01',
        ]);
        // 2026-10-01 は消えた日で、過ぎている。2027 年の日は未来なのでタグ無し
        expect(tagsOf()).toEqual([
            `calendar:${REGULAR}`,
            'sighting-date:2026-10-01',
        ]);
        expect(deps.shared.invalidateAfterWrite).toHaveBeenCalledWith(
            expect.objectContaining({
                tags: tagsOf(),
            }),
        );
        expect(deps.socket.send).toHaveBeenCalledWith({ type: 'timetable' });
    });

    it('memo を省いた日は memo を空にする', async () => {
        setup([{ date: '2027-01-01', memo: '消す' }]);
        await service.replaceDates(REGULAR, [{ date: '2027-01-01' }]);
        expect(deps.dates.setMemos).toHaveBeenCalledWith(manager, REGULAR, [
            { date: '2027-01-01', memo: null },
        ]);
        // memo だけの変更でも、そのダイヤの画面のタグを捨てる
        expect(tagsOf()).toContain(`calendar:${REGULAR}`);
        expect(deps.repository.save).not.toHaveBeenCalledWith(
            manager,
            expect.anything(),
        );
    });

    it('変わる日が無ければ何も書かず、失効もしない（冪等）', async () => {
        setup([
            { date: '2027-01-01', memo: 'a' },
            { date: '2027-01-02', memo: null },
        ]);
        await expect(
            service.replaceDates(REGULAR, [
                { date: '2027-01-02' },
                { date: '2027-01-01', memo: 'a' },
            ]),
        ).resolves.toBeUndefined();
        expect(deps.repository.save).not.toHaveBeenCalled();
        expect(deps.repository.delete).not.toHaveBeenCalled();
        expect(deps.dates.setMemos).not.toHaveBeenCalled();
        expect(deps.cdn.invalidate).not.toHaveBeenCalled();
        expect(deps.shared.invalidateAfterWrite).not.toHaveBeenCalled();
        expect(deps.socket.send).not.toHaveBeenCalled();
    });

    it('定期は空の一覧を受け、全部消す', async () => {
        setup([{ date: '2027-01-01', memo: null }]);
        await service.replaceDates(REGULAR, []);
        const saved = (
            deps.repository.save.mock.calls as unknown as [
                unknown,
                RegularCalendar,
            ][]
        )[0][1];
        expect(saved.props.rows).toEqual([]);
    });

    it('同じ日の重なりは 422 で何も書かない', async () => {
        setup([]);
        await expect(
            service.replaceDates(REGULAR, [
                { date: '2027-01-01' },
                { date: '2027-01-01' },
            ]),
        ).rejects.toThrow('同じ日付が重なっています');
        expect(deps.repository.save).not.toHaveBeenCalled();
        expect(deps.dates.setMemos).not.toHaveBeenCalled();
        expect(deps.cdn.invalidate).not.toHaveBeenCalled();
    });

    it('足す日が期間の外なら 422。今ある行は期間の外でも残せる', async () => {
        const bounded = { ...holidayRule, endDate: '2026-12-31' };
        setup([{ date: '2027-02-01', memo: null }], regular([], bounded));
        await expect(
            service.replaceDates(REGULAR, [
                { date: '2027-02-01' },
                { date: '2027-03-01' },
            ]),
        ).rejects.toThrow('ダイヤの期間の外の日付です: 2027-03-01');
        expect(deps.repository.save).not.toHaveBeenCalled();

        // 今ある行を残したまま、期間内の日を足すのは通る
        await service.replaceDates(REGULAR, [
            { date: '2027-02-01' },
            { date: '2026-12-24' },
        ]);
        expect(deps.repository.save).toHaveBeenCalledTimes(1);
    });

    describe('読んだときの一覧（expectedDates）', () => {
        it('今の一覧と同じなら書く（並びと、memo の省略と null は区別しない）', async () => {
            setup([
                { date: '2027-01-01', memo: 'a' },
                { date: '2027-01-02', memo: null },
            ]);
            await service.replaceDates(
                REGULAR,
                [{ date: '2027-01-01', memo: 'a' }],
                [{ date: '2027-01-02' }, { date: '2027-01-01', memo: 'a' }],
            );
            expect(deps.repository.save).toHaveBeenCalledTimes(1);
        });

        it.each([
            [
                '日が足されている',
                [{ date: '2027-01-01', memo: null }],
                [
                    { date: '2027-01-01', memo: null },
                    { date: '2027-01-02', memo: null },
                ],
            ],
            [
                '日が消えている',
                [
                    { date: '2027-01-01', memo: null },
                    { date: '2027-01-02', memo: null },
                ],
                [{ date: '2027-01-01', memo: null }],
            ],
            [
                'memo が変わっている',
                [{ date: '2027-01-01', memo: '古い' }],
                [{ date: '2027-01-01', memo: '新しい' }],
            ],
        ])(
            '%s なら、ロックの中で今の行を読んでから 409 で断り、何も書かない',
            async (_name, expected, now) => {
                setup(now);
                const rejection = service.replaceDates(
                    REGULAR,
                    [{ date: '2027-03-01' }],
                    expected,
                );
                await expect(rejection).rejects.toBeInstanceOf(
                    ConflictException,
                );
                expect(calls).toEqual(['begin', LOCK, 'findById', 'findRows']);
                expect(deps.loader.load).not.toHaveBeenCalled();
                expect(deps.repository.save).not.toHaveBeenCalled();
                expect(deps.dates.setMemos).not.toHaveBeenCalled();
                expect(deps.cdn.invalidate).not.toHaveBeenCalled();
                expect(deps.socket.send).not.toHaveBeenCalled();
            },
        );

        it('送られた一覧が今と同じでも、読んだときの一覧が古ければ 409', async () => {
            setup([{ date: '2027-01-01', memo: null }]);
            await expect(
                service.replaceDates(REGULAR, [{ date: '2027-01-01' }], []),
            ).rejects.toBeInstanceOf(ConflictException);
        });
    });

    describe('臨時', () => {
        const makeSpecial = (dates: string[]) => {
            const parent = regular();
            const special = SpecialCalendar.create({
                serviceId: 's',
                calendarName: '臨時',
                parents: [parent],
                operationMode: 'append',
                operatingDates: dates,
            });
            found = special;
            current = dates.map((date) => ({ date, memo: null }));
            snapshot.regulars = [parent];
            snapshot.specials = [special];
            return special;
        };

        it('親の id で load し、一覧が空なら 422', async () => {
            const special = makeSpecial(['2027-03-20']);
            await expect(
                service.replaceDates(special.id.value, []),
            ).rejects.toBeInstanceOf(UseCaseError);
            expect(deps.loader.load).toHaveBeenCalledWith(manager, [REGULAR], {
                dates: ['2027-03-20'],
            });
            expect(deps.repository.save).not.toHaveBeenCalled();
            expect(deps.cdn.invalidate).not.toHaveBeenCalled();
        });

        it('全部入れ替えても途中で 0 日にならず、422 にならない', async () => {
            const special = makeSpecial(['2027-03-20']);
            await service.replaceDates(special.id.value, [
                { date: '2027-04-03' },
                { date: '2027-04-10', memo: 'm' },
            ]);
            expect(deps.repository.save).toHaveBeenCalledTimes(1);
            expect(special.props.operatingDates).toEqual([
                '2027-04-03',
                '2027-04-10',
            ]);
            expect(deps.dates.setMemos).toHaveBeenCalledWith(
                manager,
                special.id.value,
                [{ date: '2027-04-10', memo: 'm' }],
            );
        });
    });

    it.each([
        ['運休日つき', 'cancel'],
        ['無いカレンダー', 'none'],
    ])('%s は 422 で、load も失効もしない', async (_n, kind) => {
        found =
            kind === 'none'
                ? null
                : CancellableCalendar.reconstruct(
                      {
                          serviceId: 's',
                          calendarName: 'c',
                          rule: holidayRule,
                          rows: [],
                          parentId: REGULAR,
                          sourceSpecialIds: [],
                      },
                      new UniqueEntityId(OTHER),
                  );
        const rejection = service.replaceDates(OTHER, [{ date: '2027-07-20' }]);
        await expect(rejection).rejects.toBeInstanceOf(UseCaseError);
        if (kind === 'cancel') {
            await expect(rejection).rejects.toThrow(
                '運休日つきダイヤには日付を書けません',
            );
        }
        expect(deps.loader.load).not.toHaveBeenCalled();
        expect(deps.cdn.invalidate).not.toHaveBeenCalled();
        expect(deps.socket.send).not.toHaveBeenCalled();
    });

    it('policy が投げたら memo も失効もしない', async () => {
        setup([]);
        vi.spyOn(TimetablePolicy, 'replaceDates').mockImplementation(() => {
            throw new UseCaseError('だめ');
        });
        await expect(
            service.replaceDates(REGULAR, [{ date: '2027-07-20', memo: 'm' }]),
        ).rejects.toBeInstanceOf(UseCaseError);
        expect(deps.dates.setMemos).not.toHaveBeenCalled();
        expect(deps.cdn.invalidate).not.toHaveBeenCalled();
        expect(deps.socket.send).not.toHaveBeenCalled();
    });
});

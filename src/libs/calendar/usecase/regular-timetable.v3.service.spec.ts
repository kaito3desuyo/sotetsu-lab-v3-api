import { UseCaseError } from '../../../core/classes/custom-error.js';
import { UniqueEntityId } from '../../../core/classes/unique-entity-id.js';
import { RegularCalendar } from '../domain/calendar.domain.js';
import type { CalendarRule } from '../domain/calendar-rule.js';
import { TimetablePolicy } from '../domain/timetable-policy.domain.js';
import type { TimetableSnapshot } from '../domain/timetable-policy.domain.js';
import { RegularTimetableV3Service } from './regular-timetable.v3.service.js';
import { TimetableCommitEffects } from './timetable-commit-effects.js';

const WK_OLD = '11111111-1111-4111-8111-111111111111';
const HD_OLD = '22222222-2222-4222-8222-222222222222';
const WK_NEW = '33333333-3333-4333-8333-333333333333';
const HD_NEW = '44444444-4444-4444-8444-444444444444';

const weekdayRule = (
    startDate: string,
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
const holidayRule = (
    startDate: string,
    endDate: string | null,
): CalendarRule => ({
    sunday: true,
    monday: false,
    tuesday: false,
    wednesday: false,
    thursday: false,
    friday: false,
    saturday: true,
    startDate,
    endDate,
});
const regular = (
    id: string,
    name: string,
    rule: CalendarRule,
    rows: { date: string; exceptionType: 1 | 2 }[] = [],
) =>
    RegularCalendar.reconstruct(
        { serviceId: 's', calendarName: name, rule, rows },
        new UniqueEntityId(id),
    );

const LOCK = "query:SELECT pg_advisory_xact_lock(hashtext('timetable-write'))";

describe('RegularTimetableV3Service', () => {
    const manager = {
        query: vi.fn(async (sql: string) => {
            calls.push(`query:${sql}`);
        }),
    };
    let calls: string[];
    let snapshot: TimetableSnapshot;
    let regulars: RegularCalendar[];
    let deps: ReturnType<typeof makeDeps>;
    let service: RegularTimetableV3Service;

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
                findRegulars: vi.fn(async () => {
                    calls.push('findRegulars');
                    return regulars;
                }),
                save: vi.fn(async (_m: unknown, c: { kind: string }) => {
                    calls.push(`save:${c.kind}`);
                }),
                delete: vi.fn(async (_m: unknown, c: { kind: string }) => {
                    calls.push(`delete:${c.kind}`);
                }),
                countUsage: vi.fn(async () => ({ tripCount: 0 })),
            },
            loader: {
                load: vi.fn(async () => {
                    calls.push('load');
                    return snapshot;
                }),
            },
            trips: {
                moveTrips: vi.fn(async () => {
                    calls.push('moveTrips');
                }),
            },
            operations: {
                insertMany: vi.fn(async () => {
                    calls.push('insertOperations');
                    return [];
                }),
                deleteByIds: vi.fn(async () => {
                    calls.push('deleteOperations');
                }),
                findIdsByCalendarId: vi.fn(async (_m: unknown, id: string) => {
                    calls.push('lockOperations');
                    return [`op-of-${id}`];
                }),
                countSightingsByOperationIds: vi.fn(async () => 0),
                countTripOperationListsByOperationIds: vi.fn(async () => 0),
            },
            dates: {
                copyMemos: vi.fn(async () => {
                    calls.push('copyMemos');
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
        regulars = [
            regular(WK_OLD, '平日ダイヤ', weekdayRule('2026-03-14', null)),
            regular(HD_OLD, '土休日ダイヤ', holidayRule('2026-03-14', null), [
                { date: '2099-04-29', exceptionType: 1 },
            ]),
        ];
        snapshot = {
            regulars,
            specials: [],
            cancellables: [],
            operationNumbers: new Map([
                [WK_OLD, ['105']],
                [HD_OLD, ['94']],
            ]),
            tripCalendarIds: new Map(),
        };
        deps = makeDeps();
        service = new RegularTimetableV3Service(
            deps.dataSource as never,
            deps.repository as never,
            deps.loader as never,
            deps.trips as never,
            deps.operations as never,
            deps.dates as never,
            new TimetableCommitEffects(
                deps.cdn as never,
                deps.shared as never,
                deps.socket as never,
            ),
        );
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('createRevision はロック → 今の組を読む → load → 保存 → 運用 → memo の順で呼び、コミットのあとに 4 行と子のタグで捨てる', async () => {
        snapshot.specials = [];
        const result = await service.createRevision({
            startDate: '2099-03-13',
            copyOperations: true,
            copyHolidays: true,
        });

        expect(deps.loader.load).toHaveBeenCalledWith(
            manager,
            [WK_OLD, HD_OLD],
            { dates: ['2099-04-29'] },
        );
        const firstSave = calls.indexOf('save:regular');
        expect(calls.slice(0, 4)).toEqual([
            'begin',
            LOCK,
            'findRegulars',
            'load',
        ]);
        expect(firstSave).toBe(4);
        expect(calls.slice(-3)).toEqual([
            'insertOperations',
            'copyMemos',
            'commit',
        ]);
        expect(calls.indexOf('moveTrips')).toBeGreaterThan(firstSave);
        expect(calls.indexOf('insertOperations')).toBeGreaterThan(
            calls.indexOf('moveTrips'),
        );

        const [, items] = deps.operations.insertMany.mock
            .calls[0] as unknown as [
            unknown,
            { calendarId: string; operationNumber: string }[],
        ];
        expect(items.map((i) => i.operationNumber).sort()).toEqual([
            '105',
            '94',
        ]);
        const [, memo] = deps.dates.copyMemos.mock.calls[0] as unknown as [
            unknown,
            { fromCalendarId: string; dates: string[] },
        ];
        expect(memo).toMatchObject({
            fromCalendarId: HD_OLD,
            dates: ['2099-04-29'],
        });

        const tagCalls = deps.cdn.invalidate.mock.calls as unknown as [
            { tags: string[] },
        ][];
        const tags = tagCalls[0][0].tags;
        expect(tags).toEqual(
            expect.arrayContaining([
                `calendar:${WK_OLD}`,
                `calendar:${HD_OLD}`,
                ...result.created.map((c) => `calendar:${c.calendarId}`),
            ]),
        );
        expect(tags).toHaveLength(4);
        expect(deps.shared.invalidateAfterWrite).toHaveBeenCalledWith(
            expect.objectContaining({ tags }),
        );
        expect(deps.socket.send).toHaveBeenCalledWith({ type: 'timetable' });

        expect(result.ended).toEqual([
            {
                calendarId: WK_OLD,
                calendarName: '平日ダイヤ',
                endDate: '2099-03-12',
            },
            {
                calendarId: HD_OLD,
                calendarName: '土休日ダイヤ',
                endDate: '2099-03-12',
            },
        ]);
        expect(
            result.created.map((c) => [c.dayPattern, c.operationCount]),
        ).toEqual([
            ['weekday', 1],
            ['holiday', 1],
        ]);
        expect(result.copiedHolidayDates).toEqual(['2099-04-29']);
    });

    it('policy が投げたら失効も socket もしない', async () => {
        const error = new UseCaseError('だめ', {});
        vi.spyOn(TimetablePolicy, 'createRevision').mockImplementation(() => {
            throw error;
        });

        await expect(
            service.createRevision({
                startDate: '2099-03-13',
                copyOperations: true,
                copyHolidays: true,
            }),
        ).rejects.toBe(error);
        expect(deps.repository.save).not.toHaveBeenCalled();
        expect(deps.operations.insertMany).not.toHaveBeenCalled();
        expect(deps.cdn.invalidate).not.toHaveBeenCalled();
        expect(deps.shared.invalidateAfterWrite).not.toHaveBeenCalled();
        expect(deps.socket.send).not.toHaveBeenCalled();
    });

    describe('改正がある状態', () => {
        beforeEach(() => {
            const oldWk = regular(
                WK_OLD,
                '平日ダイヤ',
                weekdayRule('2026-03-14', '2099-03-12'),
            );
            const oldHd = regular(
                HD_OLD,
                '土休日ダイヤ',
                holidayRule('2026-03-14', '2099-03-12'),
            );
            const newWk = regular(
                WK_NEW,
                '平日ダイヤ',
                weekdayRule('2099-03-13', null),
            );
            const newHd = regular(
                HD_NEW,
                '土休日ダイヤ',
                holidayRule('2099-03-13', null),
            );
            regulars = [oldWk, oldHd, newWk, newHd];
            snapshot = {
                regulars,
                specials: [],
                cancellables: [],
                operationNumbers: new Map([
                    [WK_NEW, ['105', '106']],
                    [HD_NEW, ['94']],
                ]),
                tripCalendarIds: new Map(),
            };
        });

        it('cancelRevision は運用を消してからカレンダーを消す', async () => {
            await service.cancelRevision('2099-03-13');

            expect(deps.loader.load).toHaveBeenCalledWith(
                manager,
                expect.arrayContaining([WK_OLD, HD_OLD, WK_NEW, HD_NEW]),
            );
            expect(deps.operations.findIdsByCalendarId).toHaveBeenCalledWith(
                manager,
                WK_NEW,
                { lock: true },
            );
            expect(deps.operations.deleteByIds).toHaveBeenCalledWith(manager, [
                `op-of-${WK_NEW}`,
                `op-of-${HD_NEW}`,
            ]);
            const del = calls.indexOf('deleteOperations');
            expect(del).toBeGreaterThan(calls.indexOf('load'));
            expect(calls.indexOf('save:regular')).toBeGreaterThan(del);
            expect(calls.indexOf('delete:regular')).toBeGreaterThan(
                calls.indexOf('save:regular'),
            );
            expect(calls.lastIndexOf('delete:regular')).toBeLessThan(
                calls.indexOf('commit'),
            );
            expect(deps.repository.countUsage).toHaveBeenCalledTimes(2);
            expect(deps.socket.send).toHaveBeenCalled();
        });

        it('cancelRevision は目撃が残っていれば何も消さず失効もしない', async () => {
            deps.operations.countSightingsByOperationIds.mockResolvedValue(1);

            await expect(
                service.cancelRevision('2099-03-13'),
            ).rejects.toBeInstanceOf(UseCaseError);
            expect(deps.operations.deleteByIds).not.toHaveBeenCalled();
            expect(deps.repository.delete).not.toHaveBeenCalled();
            expect(deps.socket.send).not.toHaveBeenCalled();
        });

        it('moveRevision は動かす幅が 366 日を超えたら load の前に 422、366 日までは通る', async () => {
            await expect(
                service.moveRevision('2099-03-13', { startDate: '2100-03-15' }),
            ).rejects.toBeInstanceOf(UseCaseError);
            expect(deps.loader.load).not.toHaveBeenCalled();
            expect(deps.socket.send).not.toHaveBeenCalled();

            await expect(
                service.moveRevision('2099-03-13', { startDate: '2100-03-14' }),
            ).resolves.toBeDefined();
            expect(deps.loader.load).toHaveBeenCalledTimes(1);
        });

        it('moveRevision は from〜to の日を load に渡し、operationCount は snapshot の運用番号の数', async () => {
            const result = await service.moveRevision('2099-03-13', {
                startDate: '2099-03-15',
            });

            expect(deps.loader.load).toHaveBeenCalledWith(
                manager,
                expect.arrayContaining([WK_OLD, HD_OLD, WK_NEW, HD_NEW]),
                {
                    dates: ['2099-03-13', '2099-03-14', '2099-03-15'],
                },
            );
            expect(result.created).toEqual([
                expect.objectContaining({
                    calendarId: WK_NEW,
                    startDate: '2099-03-15',
                    endDate: null,
                    operationCount: 2,
                }),
                expect.objectContaining({
                    calendarId: HD_NEW,
                    startDate: '2099-03-15',
                    operationCount: 1,
                }),
            ]);
            expect(result.ended.map((e) => e.endDate)).toEqual([
                '2099-03-14',
                '2099-03-14',
            ]);
            expect(deps.socket.send).toHaveBeenCalled();
        });
    });
});

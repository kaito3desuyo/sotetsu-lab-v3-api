import type { MockedFunction } from 'vitest';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { CalendarDateModel } from '../models/calendar-date.model.js';
import { CalendarModel } from '../models/calendar.model.js';
import { CalendarParentModel } from '../models/calendar-parent.model.js';
import { CalendarSpecialSettingModel } from '../models/calendar-special-setting.model.js';
import { CalendarCancellationSourceModel } from '../models/calendar-cancellation-source.model.js';
import { CalendarQuery } from './calendar.query.js';

type AnyMock = MockedFunction<(...args: any[]) => any>;

function buildQueryBuilderMock(getManyResult: AnyMock) {
    const qb: Record<string, AnyMock> = {
        select: vi.fn(),
        where: vi.fn(),
        andWhere: vi.fn(),
        orderBy: vi.fn(),
        addOrderBy: vi.fn(),
        subQuery: vi.fn(),
        from: vi.fn(),
        getQuery: vi.fn(),
        getMany: getManyResult,
    };
    qb.select.mockReturnValue(qb);
    qb.where.mockReturnValue(qb);
    qb.andWhere.mockReturnValue(qb);
    qb.orderBy.mockReturnValue(qb);
    qb.addOrderBy.mockReturnValue(qb);
    qb.subQuery.mockReturnValue(qb);
    qb.from.mockReturnValue(qb);
    qb.getQuery.mockReturnValue('(SUB)');
    return qb;
}

function buildWeekdayCalendar(id: string): Partial<CalendarModel> {
    return {
        id,
        serviceId: 'service-1',
        calendarName: '平日ダイヤ',
        sunday: false,
        monday: true,
        tuesday: true,
        wednesday: true,
        thursday: true,
        friday: true,
        saturday: false,
        startDate: '2020-01-01',
        endDate: null,
    };
}

function buildHolidayCalendar(id: string): Partial<CalendarModel> {
    return {
        id,
        serviceId: 'service-1',
        calendarName: '休日ダイヤ',
        sunday: true,
        monday: false,
        tuesday: false,
        wednesday: false,
        thursday: false,
        friday: false,
        saturday: false,
        startDate: '2020-01-01',
        endDate: null,
    };
}

describe('CalendarQuery - findOneBySpecificDate', () => {
    let calendarGetMany: AnyMock;
    let calendarDateGetMany: AnyMock;
    let calendarCreateQueryBuilder: AnyMock;
    let calendarDateCreateQueryBuilder: AnyMock;
    let parentGetMany: AnyMock;
    let settingGetMany: AnyMock;
    let parentCreateQueryBuilder: AnyMock;
    let settingCreateQueryBuilder: AnyMock;
    let query: CalendarQuery;

    beforeEach(async () => {
        calendarGetMany = vi.fn();
        calendarDateGetMany = vi.fn().mockResolvedValue([]);
        calendarCreateQueryBuilder = vi
            .fn()
            .mockImplementation(() => buildQueryBuilderMock(calendarGetMany));
        calendarDateCreateQueryBuilder = vi
            .fn()
            .mockImplementation(() =>
                buildQueryBuilderMock(calendarDateGetMany),
            );

        const mockCalendarRepository = {
            createQueryBuilder: calendarCreateQueryBuilder,
        };
        const mockCalendarDateRepository = {
            createQueryBuilder: calendarDateCreateQueryBuilder,
        };
        parentGetMany = vi.fn().mockResolvedValue([]);
        settingGetMany = vi.fn().mockResolvedValue([]);
        parentCreateQueryBuilder = vi
            .fn()
            .mockImplementation(() => buildQueryBuilderMock(parentGetMany));
        settingCreateQueryBuilder = vi
            .fn()
            .mockImplementation(() => buildQueryBuilderMock(settingGetMany));

        const module: TestingModule = await Test.createTestingModule({
            providers: [
                CalendarQuery,
                {
                    provide: getRepositoryToken(CalendarModel),
                    useValue: mockCalendarRepository,
                },
                {
                    provide: getRepositoryToken(CalendarDateModel),
                    useValue: mockCalendarDateRepository,
                },
                {
                    provide: getRepositoryToken(CalendarParentModel),
                    useValue: {
                        createQueryBuilder: parentCreateQueryBuilder,
                    },
                },
                {
                    provide: getRepositoryToken(CalendarSpecialSettingModel),
                    useValue: {
                        createQueryBuilder: settingCreateQueryBuilder,
                    },
                },
                {
                    provide: getRepositoryToken(
                        CalendarCancellationSourceModel,
                    ),
                    useValue: {},
                },
            ],
        }).compile();

        query = module.get<CalendarQuery>(CalendarQuery);
    });

    it('例外0件・平日（非祝日）の場合、曜日規則にマッチする平日ダイヤを返す（リグレッションなし）', async () => {
        const weekday = buildWeekdayCalendar('weekday-id');
        const holiday = buildHolidayCalendar('holiday-id');
        calendarGetMany.mockResolvedValue([weekday, holiday]);
        calendarDateGetMany.mockResolvedValue([]);

        const result = await query.findOneBySpecificDate({
            date: '2027-07-19', // Monday, 祝日一覧・特別ダイヤ一覧に含まれない日
        });

        expect(result?.id).toBe('weekday-id');
    });

    it('平日ダイヤの祝日（未登録の新規祝日）に type2 + 休日ダイヤに type1 を登録すると休日ダイヤ判定になる', async () => {
        const weekday = buildWeekdayCalendar('weekday-id');
        const holiday = buildHolidayCalendar('holiday-id');
        calendarGetMany.mockResolvedValue([weekday, holiday]);
        calendarDateGetMany.mockResolvedValue([
            {
                calendarId: 'weekday-id',
                date: '2027-07-19',
                exceptionType: 2,
            },
            {
                calendarId: 'holiday-id',
                date: '2027-07-19',
                exceptionType: 1,
            },
        ]);

        const result = await query.findOneBySpecificDate({
            date: '2027-07-19', // Monday
        });

        expect(result?.id).toBe('holiday-id');
    });

    it('土曜（曜日規則では非該当）に type1 を登録すると、当該カレンダーが判定に含まれる', async () => {
        const specialEvent: Partial<CalendarModel> = {
            ...buildWeekdayCalendar('special-event-id'),
            monday: false,
            tuesday: false,
            wednesday: false,
            thursday: false,
            friday: false,
            saturday: false,
            calendarName: '臨時ダイヤ',
        };
        calendarGetMany.mockResolvedValue([specialEvent]);
        calendarDateGetMany.mockResolvedValue([
            {
                calendarId: 'special-event-id',
                date: '2027-08-14',
                exceptionType: 1,
            },
        ]);

        const result = await query.findOneBySpecificDate({
            date: '2027-08-14', // Saturday
        });

        expect(result?.id).toBe('special-event-id');
    });

    it('期間内に候補カレンダーが存在しない場合は例外テーブルへの IN 句クエリを発行しない', async () => {
        calendarGetMany.mockResolvedValue([]);

        await query.findOneBySpecificDate({ date: '2027-07-19' });

        expect(calendarDateCreateQueryBuilder).not.toHaveBeenCalled();
    });

    /** qb の where / andWhere に渡された関数を実行し、NOT EXISTS の文字列を集める */
    function collectNotExists(qb: Record<string, AnyMock>): string[] {
        return [...qb.where.mock.calls, ...qb.andWhere.mock.calls]
            .map(([arg]) => arg)
            .filter((arg) => typeof arg === 'function')
            .map((fn) => fn(qb) as string)
            .filter((text) => text.startsWith('NOT EXISTS'));
    }

    it('findOneBySpecificDate は候補を定期だけにする NOT EXISTS を 2 つ渡す', async () => {
        calendarGetMany.mockResolvedValue([]);
        await query.findOneBySpecificDate({ date: '2027-07-19' });

        const qb = calendarCreateQueryBuilder.mock.results[0].value;
        expect(collectNotExists(qb)).toHaveLength(2);
        expect(qb.from).toHaveBeenCalledWith(CalendarParentModel, 'sub');
        expect(qb.from).toHaveBeenCalledWith(
            CalendarSpecialSettingModel,
            'sub',
        );
        expect(qb.where).toHaveBeenCalledWith('sub.calendar_id = calendar.id');
    });

    it('候補の取得は開始日・id の順で並べる', async () => {
        calendarGetMany.mockResolvedValue([]);
        await query.findManyActiveBySpecificDate({ date: '2027-07-19' });

        const qb = calendarCreateQueryBuilder.mock.results[0].value;
        expect(qb.orderBy).toHaveBeenCalledWith('calendar.startDate', 'ASC');
        expect(qb.addOrderBy).toHaveBeenCalledWith('calendar.id', 'ASC');
    });

    it('findManyByServiceName は NOT EXISTS を 2 つ渡す', async () => {
        calendarGetMany.mockResolvedValue([]);
        const qb = buildQueryBuilderMock(calendarGetMany);
        for (const name of ['innerJoin', 'orderBy', 'addOrderBy']) {
            qb[name] = vi.fn().mockReturnValue(qb);
        }
        calendarCreateQueryBuilder.mockImplementation(() => qb);

        await query.findManyByServiceName({ serviceName: 'sotetsu' });

        expect(collectNotExists(qb)).toHaveLength(2);
        expect(qb.where).toHaveBeenCalledWith('sub.calendar_id = calendar.id');
    });

    describe('findManyActiveBySpecificDate', () => {
        const date = '2027-07-18'; // Sunday

        function buildSpecial(id: string): Partial<CalendarModel> {
            return {
                ...buildHolidayCalendar(id),
                sunday: false,
                calendarName: '臨時',
            };
        }

        it('定期・臨時を種類つきで返し、運休日つきは除く', async () => {
            const holiday = buildHolidayCalendar('holiday');
            const weekday = buildWeekdayCalendar('weekday');
            const special = buildSpecial('special');
            const cancellable = buildHolidayCalendar('cancellable');
            calendarGetMany.mockResolvedValue([
                cancellable,
                special,
                holiday,
                weekday,
            ]);
            calendarDateGetMany.mockResolvedValue([
                { calendarId: 'special', date, exceptionType: 1 },
                { calendarId: 'cancellable', date, exceptionType: 2 },
            ]);
            parentGetMany.mockResolvedValue([
                { calendarId: 'special', parentCalendarId: 'weekday' },
                { calendarId: 'special', parentCalendarId: 'holiday' },
                { calendarId: 'cancellable', parentCalendarId: 'holiday' },
            ]);
            settingGetMany.mockResolvedValue([
                { calendarId: 'special', operationMode: 'append' },
            ]);

            const result = await query.findManyActiveBySpecificDate({ date });

            expect(result).toEqual([
                expect.objectContaining({
                    id: 'holiday',
                    kind: 'regular',
                    parentCalendarIds: [],
                    operationMode: null,
                }),
                expect.objectContaining({
                    id: 'special',
                    kind: 'special',
                    parentCalendarIds: ['holiday', 'weekday'],
                    operationMode: 'append',
                }),
            ]);
        });

        it('期間の外の type1 だけを持つ臨時は返らない', async () => {
            calendarGetMany.mockResolvedValue([
                buildHolidayCalendar('holiday'),
            ]);
            calendarDateGetMany.mockResolvedValue([
                { calendarId: 'special', date, exceptionType: 1 },
            ]);

            const result = await query.findManyActiveBySpecificDate({ date });

            expect(result.map((r) => r.id)).toEqual(['holiday']);
        });

        it('有効な id が無ければ子表を問い合わせず空を返す', async () => {
            calendarGetMany.mockResolvedValue([
                buildWeekdayCalendar('weekday'),
            ]);

            const result = await query.findManyActiveBySpecificDate({ date });

            expect(result).toEqual([]);
            expect(parentCreateQueryBuilder).not.toHaveBeenCalled();
            expect(settingCreateQueryBuilder).not.toHaveBeenCalled();
        });
    });
});

describe('CalendarQuery - findChildCalendarIds', () => {
    function build(rows: { calendarId: string; special: boolean }[]) {
        const qb: Record<string, AnyMock> = {};
        for (const m of [
            'select',
            'addSelect',
            'innerJoin',
            'leftJoin',
            'where',
            'andWhere',
            'orderBy',
        ]) {
            qb[m] = vi.fn().mockReturnValue(qb);
        }
        qb.getRawMany = vi
            .fn()
            .mockResolvedValue(
                rows.map((r) => ({ id: r.calendarId, special: r.special })),
            );
        const parentRepo = { createQueryBuilder: vi.fn().mockReturnValue(qb) };
        const query = new CalendarQuery(
            {} as never,
            {} as never,
            parentRepo as never,
            {} as never,
            {} as never,
        );
        return { qb, query, parentRepo };
    }

    it('子を calendar_parents から引き、special_settings の有無で運休日つきと臨時に分ける', async () => {
        const { query, qb } = build([
            { calendarId: 'a', special: false },
            { calendarId: 'b', special: true },
            { calendarId: 'c', special: false },
        ]);

        expect(
            await query.findChildCalendarIds({
                parentCalendarId: 'R',
                kinds: ['cancellable'],
            }),
        ).toEqual(['a', 'c']);
        expect(
            await query.findChildCalendarIds({
                parentCalendarId: 'R',
                kinds: ['special'],
            }),
        ).toEqual(['b']);
        expect(
            await query.findChildCalendarIds({
                parentCalendarId: 'R',
                kinds: ['special', 'cancellable'],
            }),
        ).toEqual(['a', 'b', 'c']);
        expect(qb.where).toHaveBeenCalledWith(
            'parent.parent_calendar_id = :parentCalendarId',
            { parentCalendarId: 'R' },
        );
    });

    it('kinds が空なら問い合わせず空', async () => {
        const { query, parentRepo } = build([]);

        expect(
            await query.findChildCalendarIds({
                parentCalendarId: 'R',
                kinds: [],
            }),
        ).toEqual([]);
        expect(parentRepo.createQueryBuilder).not.toHaveBeenCalled();
    });
});

describe('CalendarQuery - findOneSpecialDaySource', () => {
    function repo(method: 'getOne' | 'getMany', result: unknown) {
        const qb: Record<string, AnyMock> = {};
        for (const m of ['select', 'where', 'orderBy']) {
            qb[m] = vi.fn().mockReturnValue(qb);
        }
        qb[method] = vi.fn().mockResolvedValue(result);
        return { createQueryBuilder: vi.fn().mockReturnValue(qb) };
    }

    function build(params: {
        parents: unknown[];
        setting: unknown;
        cancellations: unknown[];
    }) {
        return new CalendarQuery(
            {} as never,
            {} as never,
            repo('getMany', params.parents) as never,
            repo('getOne', params.setting) as never,
            repo('getMany', params.cancellations) as never,
        );
    }

    it('親・設定・運休させる元を読み、昇順で返す', async () => {
        const query = build({
            parents: [{ parentCalendarId: 'p2' }, { parentCalendarId: 'p1' }],
            setting: { calendarId: 'S', operationMode: 'append' },
            cancellations: [
                { cancellableCalendarId: 'c2' },
                { cancellableCalendarId: 'c1' },
            ],
        });

        expect(await query.findOneSpecialDaySource({ id: 'S' })).toEqual({
            id: 'S',
            kind: 'special',
            parentCalendarIds: ['p1', 'p2'],
            operationMode: 'append',
            cancelledCalendarIds: ['c1', 'c2'],
        });
    });

    it('カレンダーが無ければ（設定も親も無いので）regular で返す', async () => {
        const query = build({
            parents: [],
            setting: null,
            cancellations: [],
        });

        expect(await query.findOneSpecialDaySource({ id: 'S' })).toEqual({
            id: 'S',
            kind: 'regular',
            parentCalendarIds: [],
            operationMode: null,
            cancelledCalendarIds: [],
        });
    });

    it('臨時でなくても返す（設定が無く親があれば cancellable）', async () => {
        const query = build({
            parents: [{ parentCalendarId: 'p1' }],
            setting: null,
            cancellations: [],
        });

        expect(await query.findOneSpecialDaySource({ id: 'C' })).toEqual({
            id: 'C',
            kind: 'cancellable',
            parentCalendarIds: ['p1'],
            operationMode: null,
            cancelledCalendarIds: [],
        });
    });

    it('manager を渡すと、トランザクションの接続だけで読む', async () => {
        const inTransaction: Record<string, unknown> = {
            CalendarParentModel: repo('getMany', [{ parentCalendarId: 'p1' }]),
            CalendarSpecialSettingModel: repo('getOne', {
                operationMode: 'append',
            }),
            CalendarCancellationSourceModel: repo('getMany', []),
        };
        const manager = {
            getRepository: (model: { name: string }) =>
                inTransaction[model.name],
        };
        // 外の接続には何も無い。触れば createQueryBuilder が無くて落ちる
        const outside = {} as never;
        const query = new CalendarQuery(
            outside,
            outside,
            outside,
            outside,
            outside,
        );

        expect(
            await query.findOneSpecialDaySource({ id: 'S' }, manager as never),
        ).toMatchObject({
            kind: 'special',
            parentCalendarIds: ['p1'],
            operationMode: 'append',
        });
    });
});

import type { MockedFunction } from 'vitest';
import dayjs from 'dayjs';
import customParseFormat from 'dayjs/plugin/customParseFormat.js';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { OperationModel } from '../models/operation.model.js';
import { parseSelection } from '../../../../core/utils/selection/parse-selection.js';
import { OPERATION_WITH_TRIPS_SELECTION_TREE } from '../../usecase/operation-with-trips-selection.js';
import { OPERATIONS_BY_PERIOD_SELECTION_TREE } from '../../usecase/operations-by-period-selection.js';
import {
    CASE_CALENDARS,
    TRIP_CASES,
    type TripCase,
} from '../../domain/special-day-trip-cases.fixture-spec.js';
import { OperationQuery } from './operation.query.js';

dayjs.extend(customParseFormat);

type AnyMock = MockedFunction<(...args: any[]) => any>;

const mockGetOne: AnyMock = vi.fn();
const mockGetMany: AnyMock = vi.fn();

function buildSubQueryBuilder(): any {
    const sub: any = {};
    for (const method of ['select', 'from', 'innerJoin', 'where', 'andWhere']) {
        sub[method] = vi.fn().mockReturnValue(sub);
    }
    sub.getQuery = vi.fn().mockReturnValue('(SUBQUERY)');
    return sub;
}

function buildChainableQueryBuilder(): any {
    const qb: any = {};
    for (const method of [
        'select',
        'leftJoinAndSelect',
        'where',
        'andWhere',
        'orderBy',
        'addOrderBy',
    ]) {
        qb[method] = vi.fn().mockReturnValue(qb);
    }
    qb.subQuery = vi.fn().mockReturnValue(buildSubQueryBuilder());
    qb.getOne = mockGetOne;
    qb.getMany = mockGetMany;
    return qb;
}

let currentQueryBuilder: any;
const mockCreateQueryBuilder: AnyMock = vi.fn();
const mockFind: AnyMock = vi.fn();
const mockFindOne: AnyMock = vi.fn();
const mockRepository = {
    createQueryBuilder: mockCreateQueryBuilder,
    find: mockFind,
    findOne: mockFindOne,
};

async function buildQuery(): Promise<OperationQuery> {
    const module: TestingModule = await Test.createTestingModule({
        providers: [
            OperationQuery,
            {
                provide: getRepositoryToken(OperationModel),
                useValue: mockRepository,
            },
        ],
    }).compile();
    return module.get<OperationQuery>(OperationQuery);
}

// 現在位置の計算に要る結合と並び（リポジトリの find を使っていた頃と同じ中身）
function expectCurrentPositionJoinsAndOrder(): void {
    expect(mockCreateQueryBuilder).toHaveBeenCalledWith('operation');
    expect(currentQueryBuilder.leftJoinAndSelect).toHaveBeenCalledWith(
        'operation.tripOperationLists',
        'tripOperationLists',
    );
    expect(currentQueryBuilder.leftJoinAndSelect).toHaveBeenCalledWith(
        'tripOperationLists.trip',
        'trip',
    );
    expect(currentQueryBuilder.leftJoinAndSelect).toHaveBeenCalledWith(
        'tripOperationLists.startTime',
        'startTime',
    );
    expect(currentQueryBuilder.leftJoinAndSelect).toHaveBeenCalledWith(
        'tripOperationLists.endTime',
        'endTime',
    );
    expect(currentQueryBuilder.orderBy).toHaveBeenCalledWith(
        'startTime.departureDays',
        'ASC',
        'NULLS LAST',
    );
    expect(currentQueryBuilder.addOrderBy.mock.calls).toEqual([
        ['startTime.departureTime', 'ASC', 'NULLS LAST'],
        ['endTime.arrivalDays', 'ASC', 'NULLS LAST'],
        ['endTime.arrivalTime', 'ASC', 'NULLS LAST'],
    ]);
    // find 系は relations 付きだと DISTINCT の問い合わせが余分に走るので使わない
    expect(mockFind).not.toHaveBeenCalled();
    expect(mockFindOne).not.toHaveBeenCalled();
}

const operationWithoutTrips = {
    id: 'op-1',
    calendarId: 'cal-1',
    operationNumber: '100',
    tripOperationLists: [],
};

describe('OperationQuery - findOneForCurrentPosition', () => {
    let query: OperationQuery;

    beforeEach(async () => {
        vi.clearAllMocks();
        currentQueryBuilder = buildChainableQueryBuilder();
        mockCreateQueryBuilder.mockReturnValue(currentQueryBuilder);
        query = await buildQuery();
    });

    it('クエリビルダーで列車と時刻を結合し、時刻順に 1 件引く', async () => {
        mockGetOne.mockResolvedValue(null);

        await query.findOneForCurrentPosition({ operationId: 'op-1' });

        expectCurrentPositionJoinsAndOrder();
        expect(currentQueryBuilder.where).toHaveBeenCalledWith(
            'operation.id = :operationId',
            { operationId: 'op-1' },
        );
    });

    it('運用が無ければ null を返す', async () => {
        mockGetOne.mockResolvedValue(null);

        const result = await query.findOneForCurrentPosition({
            operationId: 'op-1',
        });

        expect(result).toBeNull();
    });

    it('引いた model をそのまま返す（判定は read-model が行う）', async () => {
        mockGetOne.mockResolvedValue(operationWithoutTrips);

        const result = await query.findOneForCurrentPosition({
            operationId: 'op-1',
        });

        expect(result).toBe(operationWithoutTrips);
    });
});

describe('OperationQuery - findManyByCalendarIds', () => {
    let query: OperationQuery;

    beforeEach(async () => {
        vi.clearAllMocks();
        currentQueryBuilder = buildChainableQueryBuilder();
        mockCreateQueryBuilder.mockReturnValue(currentQueryBuilder);
        query = await buildQuery();
    });

    it('複数のカレンダーの運用を IN で引き、運用番号の長さ・番号の順に並べる', async () => {
        mockGetMany.mockResolvedValue([operationWithoutTrips]);

        const result = await query.findManyByCalendarIds({
            calendarIds: ['cal-1', 'cal-sp'],
        });

        expect(currentQueryBuilder.where).toHaveBeenCalledWith(
            'operation.calendar_id IN (:...calendarIds)',
            { calendarIds: ['cal-1', 'cal-sp'] },
        );
        expect(currentQueryBuilder.orderBy).toHaveBeenCalledWith(
            "regexp_replace(operation.operation_number , '\\d', '', 'g')",
        );
        expect(currentQueryBuilder.addOrderBy).toHaveBeenNthCalledWith(
            1,
            'length(operation.operation_number)',
        );
        expect(currentQueryBuilder.addOrderBy).toHaveBeenNthCalledWith(
            2,
            'operation.operation_number',
        );
        expect(result).toHaveLength(1);
    });

    it('カレンダーが空なら問い合わせずに空配列を返す', async () => {
        const result = await query.findManyByCalendarIds({ calendarIds: [] });

        expect(result).toEqual([]);
        expect(mockCreateQueryBuilder).not.toHaveBeenCalled();
    });
});

describe('OperationQuery - findManyByCalendarIdsAndOperationNumber', () => {
    let query: OperationQuery;

    beforeEach(async () => {
        vi.clearAllMocks();
        currentQueryBuilder = buildChainableQueryBuilder();
        mockCreateQueryBuilder.mockReturnValue(currentQueryBuilder);
        query = await buildQuery();
    });

    it('複数のカレンダーから、運用番号が一致する運用を引く', async () => {
        mockGetMany.mockResolvedValue([operationWithoutTrips]);

        const result = await query.findManyByCalendarIdsAndOperationNumber({
            calendarIds: ['cal-1', 'cal-sp'],
            operationNumber: '100',
        });

        expect(currentQueryBuilder.where).toHaveBeenCalledWith(
            'operation.calendar_id IN (:...calendarIds)',
            { calendarIds: ['cal-1', 'cal-sp'] },
        );
        expect(currentQueryBuilder.andWhere).toHaveBeenCalledWith(
            'operation.operation_number = :operationNumber',
            { operationNumber: '100' },
        );
        expect(result).toHaveLength(1);
    });

    it('カレンダーが空なら問い合わせずに空配列を返す', async () => {
        const result = await query.findManyByCalendarIdsAndOperationNumber({
            calendarIds: [],
            operationNumber: '100',
        });

        expect(result).toEqual([]);
        expect(mockCreateQueryBuilder).not.toHaveBeenCalled();
    });
});

describe('OperationQuery - findManyForCurrentPosition', () => {
    let query: OperationQuery;

    beforeEach(async () => {
        vi.clearAllMocks();
        currentQueryBuilder = buildChainableQueryBuilder();
        mockCreateQueryBuilder.mockReturnValue(currentQueryBuilder);
        query = await buildQuery();
    });

    it('クエリビルダーで列車と時刻を結合し、運用 ID の一覧でまとめて引く', async () => {
        mockGetMany.mockResolvedValue([]);

        await query.findManyForCurrentPosition({
            operationIds: ['op-1', 'op-2'],
        });

        expectCurrentPositionJoinsAndOrder();
        expect(currentQueryBuilder.where).toHaveBeenCalledWith(
            'operation.id IN (:...operationIds)',
            { operationIds: ['op-1', 'op-2'] },
        );
    });

    it('運用 ID が空なら問い合わせずに空配列を返す', async () => {
        const result = await query.findManyForCurrentPosition({
            operationIds: [],
        });

        expect(result).toEqual([]);
        expect(mockCreateQueryBuilder).not.toHaveBeenCalled();
    });

    it('入力の順で返し、見つからない運用は省く', async () => {
        mockGetMany.mockResolvedValue([
            { ...operationWithoutTrips, id: 'op-2' },
            { ...operationWithoutTrips, id: 'op-1' },
        ]);

        const result = await query.findManyForCurrentPosition({
            operationIds: ['op-1', 'op-missing', 'op-2'],
        });

        expect(result.map((r) => r.id)).toEqual(['op-1', 'op-2']);
    });
});

describe('OperationQuery - findCalendarIdByOperationIds', () => {
    let query: OperationQuery;
    let qb: any;

    beforeEach(async () => {
        vi.clearAllMocks();
        qb = {};
        for (const method of [
            'select',
            'addSelect',
            'distinct',
            'leftJoin',
            'where',
        ]) {
            qb[method] = vi.fn().mockReturnValue(qb);
        }
        qb.getRawMany = vi.fn().mockResolvedValue([
            { operationId: 'op-1', calendarId: 'c1', tripCalendarId: 'c1' },
            { operationId: 'op-2', calendarId: 'c2', tripCalendarId: null },
        ]);
        mockCreateQueryBuilder.mockReturnValue(qb);
        query = await buildQuery();
    });

    it('運用 id と、そのダイヤ（calendar_id）の組を引く', async () => {
        const result = await query.findCalendarIdByOperationIds({
            operationIds: ['op-1', 'op-2'],
        });

        expect(result).toEqual([
            { operationId: 'op-1', calendarId: 'c1', tripCalendarId: 'c1' },
            { operationId: 'op-2', calendarId: 'c2', tripCalendarId: null },
        ]);
        expect(mockCreateQueryBuilder).toHaveBeenCalledWith('operation');
        expect(qb.distinct).toHaveBeenCalledWith(true);
        expect(qb.leftJoin).toHaveBeenCalledWith(
            'operation.tripOperationLists',
            'tripOperationList',
        );
        expect(qb.leftJoin).toHaveBeenCalledWith(
            'tripOperationList.trip',
            'trip',
        );
        expect(qb.addSelect).toHaveBeenCalledWith(
            'trip.calendarId',
            'tripCalendarId',
        );
        expect(qb.select).toHaveBeenCalledWith('operation.id', 'operationId');
        expect(qb.addSelect).toHaveBeenCalledWith(
            'operation.calendarId',
            'calendarId',
        );
        expect(qb.where).toHaveBeenCalledWith(
            'operation.id IN (:...operationIds)',
            { operationIds: ['op-1', 'op-2'] },
        );
    });

    it('運用 id が空なら問い合わせずに空配列を返す', async () => {
        const result = await query.findCalendarIdByOperationIds({
            operationIds: [],
        });

        expect(result).toEqual([]);
        expect(mockCreateQueryBuilder).not.toHaveBeenCalled();
    });

    it('manager を渡すと、そのトランザクションで読む', async () => {
        const manager = {
            getRepository: vi.fn().mockReturnValue({
                createQueryBuilder: vi.fn().mockReturnValue(qb),
            }),
        };

        await query.findCalendarIdByOperationIds(
            { operationIds: ['op-1'] },
            manager as never,
        );

        expect(manager.getRepository).toHaveBeenCalledWith(OperationModel);
        expect(mockCreateQueryBuilder).not.toHaveBeenCalled();
    });
});

describe('OperationQuery - findManyWithTripsWithSelection', () => {
    let qb: any;
    let query: OperationQuery;

    const select = (raw: { include?: unknown; fields?: unknown }) =>
        parseSelection(raw, OPERATION_WITH_TRIPS_SELECTION_TREE)!;

    beforeEach(async () => {
        qb = {};
        for (const method of [
            'select',
            'addSelect',
            'leftJoin',
            'where',
            'orderBy',
            'addOrderBy',
        ]) {
            qb[method] = vi.fn().mockReturnValue(qb);
        }
        qb.subQuery = vi.fn().mockReturnValue(buildSubQueryBuilder());
        qb.getMany = vi.fn().mockResolvedValue([
            {
                id: 'op1',
                operationNumber: '54',
                calendarId: 'c1',
                tripOperationLists: [
                    {
                        id: 'tol1',
                        tripId: 't1',
                        nextTripOperationListId: null,
                        trip: { id: 't1', tripNumber: '6000', depotOut: true },
                        startTime: {
                            id: 'tm1',
                            stationId: 's1',
                            departureTime: '04:39:00',
                            arrivalTime: null,
                        },
                    },
                ],
            },
        ]);
        mockCreateQueryBuilder.mockReturnValue(qb);
        query = await buildQuery();
    });

    afterEach(() => vi.clearAllMocks());

    it('運用だけ（空の include）なら区間を結合せず、並べ替えもしない', async () => {
        const result = await query.findManyWithTripsWithSelection(
            { calendarIds: ['c1'] },
            select({ include: '', fields: { operation: 'operationNumber' } }),
        );

        expect(qb.select).toHaveBeenCalledWith([
            'operation.id',
            'operation.operationNumber',
        ]);
        expect(qb.where).toHaveBeenCalledWith(
            'operation.calendar_id IN (:...calendarIds)',
            { calendarIds: ['c1'] },
        );
        expect(qb.leftJoin).not.toHaveBeenCalled();
        expect(qb.orderBy).not.toHaveBeenCalled();
        expect(result).toEqual([
            { operation: { id: 'op1', operationNumber: '54' } },
        ]);
    });

    it('calendarIds が空なら問い合わせず空を返す', async () => {
        const result = await query.findManyWithTripsWithSelection(
            { calendarIds: [] },
            select({ include: 'trips' }),
        );

        expect(result).toEqual([]);
        expect(qb.getMany).not.toHaveBeenCalled();
    });

    it('時刻を返さなくても、区間は今と同じ出発 → 到着の時刻順', async () => {
        await query.findManyWithTripsWithSelection(
            { calendarIds: ['c1'] },
            select({ include: 'trips' }),
        );

        expect(qb.leftJoin).toHaveBeenCalledWith(
            'operation.tripOperationLists',
            'tripOperationLists',
            'NOT EXISTS (SUBQUERY)',
        );
        expect(qb.leftJoin).toHaveBeenCalledWith(
            'tripOperationLists.startTime',
            'startTime',
        );
        expect(qb.leftJoin).toHaveBeenCalledWith(
            'tripOperationLists.endTime',
            'endTime',
        );
        expect(qb.orderBy).toHaveBeenCalledWith(
            'startTime.departureDays',
            'ASC',
            'NULLS LAST',
        );
        expect(qb.addOrderBy).toHaveBeenCalledWith(
            'startTime.departureTime',
            'ASC',
            'NULLS LAST',
        );
        expect(qb.addOrderBy).toHaveBeenCalledWith(
            'endTime.arrivalDays',
            'ASC',
            'NULLS LAST',
        );
        expect(qb.addOrderBy).toHaveBeenCalledWith(
            'endTime.arrivalTime',
            'ASC',
            'NULLS LAST',
        );
        // 時刻の列は選ばない
        expect(qb.addSelect).not.toHaveBeenCalledWith(
            expect.arrayContaining(['startTime.id']),
        );
        expect(qb.leftJoin).not.toHaveBeenCalledWith(
            'tripOperationLists.trip',
            'trip',
        );
    });

    it('列車と出発の時刻を挙げれば、指定の列だけで返す', async () => {
        const result = await query.findManyWithTripsWithSelection(
            { calendarIds: ['c1'] },
            select({
                include: 'trips.trip,trips.startTime',
                fields: {
                    operation: 'operationNumber',
                    tripOperationList: 'tripId',
                    trip: 'tripNumber,depotOut',
                    time: 'stationId,departureTime',
                },
            }),
        );

        expect(qb.addSelect).toHaveBeenCalledWith([
            'tripOperationLists.id',
            'tripOperationLists.tripId',
        ]);
        expect(qb.leftJoin).toHaveBeenCalledWith(
            'tripOperationLists.trip',
            'trip',
        );
        expect(qb.addSelect).toHaveBeenCalledWith([
            'trip.id',
            'trip.tripNumber',
            'trip.depotOut',
        ]);
        expect(qb.addSelect).toHaveBeenCalledWith([
            'startTime.id',
            'startTime.stationId',
            'startTime.departureTime',
        ]);
        expect(qb.leftJoin).not.toHaveBeenCalledWith(
            'trip.tripClass',
            'tripClass',
        );
        expect(result).toEqual([
            {
                operation: { id: 'op1', operationNumber: '54' },
                trips: [
                    {
                        id: 'tol1',
                        tripId: 't1',
                        trip: { id: 't1', tripNumber: '6000', depotOut: true },
                        startTime: {
                            id: 'tm1',
                            stationId: 's1',
                            departureTime: '04:39:00',
                        },
                    },
                ],
            },
        ]);
    });

    it('ダイヤと種別を挙げればそれぞれ結合する', async () => {
        await query.findManyWithTripsWithSelection(
            { calendarIds: ['c1'] },
            select({ include: 'operation.calendar,trips.trip.tripClass' }),
        );

        expect(qb.leftJoin).toHaveBeenCalledWith(
            'operation.calendar',
            'calendar',
        );
        expect(qb.leftJoin).toHaveBeenCalledWith('trip.tripClass', 'tripClass');
    });
});

describe('OperationQuery - findManyBySpecificPeriodWithSelection', () => {
    let qb: any;
    let query: OperationQuery;

    beforeEach(async () => {
        qb = {};
        for (const method of [
            'select',
            'addSelect',
            'leftJoin',
            'where',
            'andWhere',
        ]) {
            qb[method] = vi.fn().mockReturnValue(qb);
        }
        qb.getMany = vi.fn().mockResolvedValue([
            {
                id: 'op1',
                operationNumber: '54',
                calendar: { id: 'c1', calendarName: '平日' },
            },
        ]);
        mockCreateQueryBuilder.mockReturnValue(qb);
        query = await buildQuery();
    });

    afterEach(() => vi.clearAllMocks());

    it('ダイヤを返さないときも、期間の絞り込みのため結合だけはする', async () => {
        const result = await query.findManyBySpecificPeriodWithSelection(
            { start: '2026-10-24', end: '2026-10-24' },
            parseSelection(
                { fields: { operation: 'operationNumber' } },
                OPERATIONS_BY_PERIOD_SELECTION_TREE,
            )!,
        );

        expect(qb.select).toHaveBeenCalledWith([
            'operation.id',
            'operation.operationNumber',
        ]);
        expect(qb.leftJoin).toHaveBeenCalledWith(
            'operation.calendar',
            'calendar',
        );
        expect(qb.addSelect).not.toHaveBeenCalled();
        expect(qb.where).toHaveBeenCalledWith(
            '(calendar.start_date <= :endDate OR calendar.start_date IS NULL)',
            { endDate: '2026-10-24' },
        );
        expect(qb.andWhere).toHaveBeenCalledWith(
            '(calendar.end_date >= :startDate OR calendar.end_date IS NULL)',
            { startDate: '2026-10-24' },
        );
        expect(result).toEqual([{ id: 'op1', operationNumber: '54' }]);
    });

    it('include=calendar ならダイヤの列も選んで返す', async () => {
        const result = await query.findManyBySpecificPeriodWithSelection(
            { start: '2026-10-24', end: '2026-10-24' },
            parseSelection(
                {
                    include: 'calendar',
                    fields: {
                        operation: 'operationNumber',
                        calendar: 'calendarName',
                    },
                },
                OPERATIONS_BY_PERIOD_SELECTION_TREE,
            )!,
        );

        expect(qb.addSelect).toHaveBeenCalledWith([
            'calendar.id',
            'calendar.calendarName',
        ]);
        expect(result).toEqual([
            {
                id: 'op1',
                operationNumber: '54',
                calendar: { id: 'c1', calendarName: '平日' },
            },
        ]);
    });
});

describe('OperationQuery - findOneWithTripsWithSelection', () => {
    let qb: any;
    let query: OperationQuery;

    beforeEach(async () => {
        qb = {};
        for (const method of [
            'select',
            'addSelect',
            'leftJoin',
            'where',
            'orderBy',
            'addOrderBy',
        ]) {
            qb[method] = vi.fn().mockReturnValue(qb);
        }
        qb.subQuery = vi.fn().mockReturnValue(buildSubQueryBuilder());
        qb.getOne = vi.fn();
        mockCreateQueryBuilder.mockReturnValue(qb);
        query = await buildQuery();
    });

    afterEach(() => vi.clearAllMocks());

    it('運用 1 件を、運用表の trips と同じ形で返す', async () => {
        qb.getOne.mockResolvedValue({
            id: 'op1',
            operationNumber: '54',
            tripOperationLists: [{ id: 'tol1', tripId: 't1' }],
        });

        const result = await query.findOneWithTripsWithSelection(
            { operationId: 'op1' },
            parseSelection(
                {
                    include: 'trips',
                    fields: {
                        operation: 'operationNumber',
                        tripOperationList: 'tripId',
                    },
                },
                OPERATION_WITH_TRIPS_SELECTION_TREE,
            )!,
        );

        expect(qb.where).toHaveBeenCalledWith('operation.id = :operationId', {
            operationId: 'op1',
        });
        expect(qb.orderBy).toHaveBeenCalledWith(
            'startTime.departureDays',
            'ASC',
            'NULLS LAST',
        );
        expect(result).toEqual({
            operation: { id: 'op1', operationNumber: '54' },
            trips: [{ id: 'tol1', tripId: 't1' }],
        });
    });

    it('見つからなければ null', async () => {
        qb.getOne.mockResolvedValue(null);

        const result = await query.findOneWithTripsWithSelection(
            { operationId: 'none' },
            parseSelection(
                { include: '' },
                OPERATION_WITH_TRIPS_SELECTION_TREE,
            )!,
        );

        expect(result).toBeNull();
    });
});

// 運用の列車一覧に、ほかの臨時ダイヤの列車を混ぜない（運用の calendar_id と違う臨時の列車の行を外す）
describe('OperationQuery - 運用の列車一覧からほかの臨時ダイヤの列車を外す', () => {
    let qb: any;
    let sub: any;
    let query: OperationQuery;

    beforeEach(async () => {
        sub = {};
        for (const method of [
            'select',
            'from',
            'innerJoin',
            'where',
            'andWhere',
        ]) {
            sub[method] = vi.fn().mockReturnValue(sub);
        }
        sub.getQuery = vi.fn().mockReturnValue('(SUBQUERY)');
        qb = {};
        for (const method of [
            'select',
            'addSelect',
            'leftJoin',
            'leftJoinAndSelect',
            'where',
            'orderBy',
            'addOrderBy',
        ]) {
            qb[method] = vi.fn().mockReturnValue(qb);
        }
        qb.subQuery = vi.fn().mockReturnValue(sub);
        qb.getOne = vi.fn().mockResolvedValue(null);
        qb.getMany = vi.fn().mockResolvedValue([]);
        mockCreateQueryBuilder.mockReturnValue(qb);
        query = await buildQuery();
    });

    afterEach(() => vi.clearAllMocks());

    const selection = () =>
        parseSelection(
            { include: 'trips' },
            OPERATION_WITH_TRIPS_SELECTION_TREE,
        )!;

    /** tripOperationLists の結合の ON に NOT EXISTS が入り、WHERE には入っていないこと */
    function expectOtherSpecialTripsExcluded(
        joinMethod: 'leftJoin' | 'leftJoinAndSelect',
    ): void {
        const call = qb[joinMethod].mock.calls.find(
            (c: unknown[]) => c[0] === 'operation.tripOperationLists',
        );
        expect(call).toBeDefined();
        expect(call[1]).toBe('tripOperationLists');
        expect(call[2]).toBe('NOT EXISTS (SUBQUERY)');

        // trip_operation_lists.trip_id から trips を引き、臨時の設定を持ち、運用のダイヤと違う行だけを対象にする
        expect(sub.where).toHaveBeenCalledWith(
            'otherTrip.id = tripOperationLists.tripId',
        );
        expect(sub.andWhere).toHaveBeenCalledWith(
            'otherTrip.calendarId <> operation.calendarId',
        );
        expect(sub.innerJoin).toHaveBeenCalledWith(
            expect.anything(),
            'otherSetting',
            'otherSetting.calendarId = otherTrip.calendarId',
        );

        // 列車が全部外れた運用が消えないよう、WHERE には入れない
        for (const c of qb.where.mock.calls) {
            expect(String(c[0])).not.toContain('NOT EXISTS');
        }
    }

    it('findOneWithTrips', async () => {
        await query.findOneWithTrips({ operationId: 'op1' });
        expectOtherSpecialTripsExcluded('leftJoinAndSelect');
    });

    it('findManyWithTrips', async () => {
        await query.findManyWithTrips({ calendarIds: ['c1'] });
        expectOtherSpecialTripsExcluded('leftJoinAndSelect');
    });

    it('findOneWithTripsWithSelection', async () => {
        await query.findOneWithTripsWithSelection(
            { operationId: 'op1' },
            selection(),
        );
        expectOtherSpecialTripsExcluded('leftJoin');
    });

    it('findManyWithTripsWithSelection', async () => {
        await query.findManyWithTripsWithSelection(
            { calendarIds: ['c1'] },
            selection(),
        );
        expectOtherSpecialTripsExcluded('leftJoin');
    });

    describe('臨時ダイヤの日の scope', () => {
        beforeEach(() => {
            qb.setParameter = vi.fn().mockReturnValue(qb);
            sub.getQuery
                .mockReturnValueOnce('(OTHER)')
                .mockReturnValueOnce('(CANCELLED)');
        });

        it('scope を付けると S 以外の臨時の列車だけを外し、運休日つきの列車も外す', async () => {
            await query.findManyWithTrips({
                calendarIds: ['r', 's'],
                scope: { specialCalendarId: 's', cancelledCalendarIds: ['c1'] },
            });

            const call = qb.leftJoinAndSelect.mock.calls.find(
                (c: unknown[]) => c[0] === 'operation.tripOperationLists',
            );
            expect(call[2]).toBe(
                'NOT EXISTS (OTHER) AND NOT (operation.calendarId <> :specialDaySpecialId AND EXISTS (CANCELLED))',
            );
            expect(sub.andWhere).toHaveBeenCalledWith(
                'otherTrip.calendarId <> :specialDaySpecialId',
            );
            expect(qb.setParameter).toHaveBeenCalledWith(
                'specialDaySpecialId',
                's',
            );
            expect(qb.setParameter).toHaveBeenCalledWith(
                'specialDayCancelledIds',
                ['c1'],
            );
        });

        it('運休させる元が無ければ、運休日つきの条件も IN () も付けない', async () => {
            await query.findOneWithTrips({
                operationId: 'op1',
                scope: { specialCalendarId: 's', cancelledCalendarIds: [] },
            });

            const call = qb.leftJoinAndSelect.mock.calls.find(
                (c: unknown[]) => c[0] === 'operation.tripOperationLists',
            );
            expect(call[2]).toBe('NOT EXISTS (OTHER)');
            expect(qb.setParameter).not.toHaveBeenCalledWith(
                'specialDayCancelledIds',
                expect.anything(),
            );
        });

        it('scope が無ければ specialDay のパラメーターを使わない', async () => {
            sub.getQuery.mockReset().mockReturnValue('(SUBQUERY)');
            await query.findManyWithTripsWithSelection(
                { calendarIds: ['c1'] },
                selection(),
            );
            expect(qb.setParameter).not.toHaveBeenCalled();
        });

        it('calendarIds が空なら問い合わせず空を返す', async () => {
            expect(await query.findManyWithTrips({ calendarIds: [] })).toEqual(
                [],
            );
            expect(qb.getMany).not.toHaveBeenCalled();
        });
    });
});

/**
 * 一覧の SQL が、区間の絞り込み（filterSegmentsForDay）と同じ例で同じ答えになることの確かめ。
 * SQL は実行できないので、組み立てた SQL の断片を読み、その意味を例に当てて評価する。
 * 断片が変わると expected の文字列で落ち、意味が変わると例で落ちる。DB 越しの確認は test/operation-trips.e2e-spec.ts。
 */
describe('OperationQuery - 区間の絞り込みと同じ例', () => {
    async function build(scope: TripCase['scope']) {
        const sub: any = {};
        for (const m of ['select', 'from', 'innerJoin', 'where', 'andWhere']) {
            sub[m] = vi.fn().mockReturnValue(sub);
        }
        sub.getQuery = vi
            .fn()
            .mockReturnValueOnce('(OTHER)')
            .mockReturnValueOnce('(CANCELLED)');
        const qb: any = {};
        for (const m of [
            'select',
            'leftJoinAndSelect',
            'where',
            'orderBy',
            'addOrderBy',
        ]) {
            qb[m] = vi.fn().mockReturnValue(qb);
        }
        qb.setParameter = vi.fn().mockReturnValue(qb);
        qb.subQuery = vi.fn().mockReturnValue(sub);
        qb.getMany = vi.fn().mockResolvedValue([]);
        mockCreateQueryBuilder.mockReturnValue(qb);
        await (
            await buildQuery()
        ).findManyWithTrips({
            calendarIds: ['P'],
            ...(scope ? { scope } : {}),
        });
        const join = qb.leftJoinAndSelect.mock.calls.find(
            (c: unknown[]) => c[0] === 'operation.tripOperationLists',
        );
        return {
            condition: join[2] as string,
            wheres: sub.andWhere.mock.calls.map((c: unknown[]) => c[0]),
            params: new Map<string, unknown>(
                qb.setParameter.mock.calls.map((c: unknown[]) => [
                    c[0] as string,
                    c[1],
                ]),
            ),
        };
    }

    /** 組み立てた SQL の断片の意味を、列車 1 本に当てる（true なら一覧に残る） */
    function keptBySql(
        sql: Awaited<ReturnType<typeof build>>,
        c: TripCase,
    ): boolean {
        const tripCal = c.tripCalendarId;
        // otherSub: 臨時の設定を持つ列車のダイヤで、運用のダイヤと違う（scope があれば S とも違う）行
        let other =
            tripCal !== null &&
            (CASE_CALENDARS.special as readonly string[]).includes(tripCal) &&
            sql.wheres.includes(
                'otherTrip.calendarId <> operation.calendarId',
            ) &&
            tripCal !== c.operationCalendarId;
        if (
            sql.wheres.includes('otherTrip.calendarId <> :specialDaySpecialId')
        ) {
            other = other && tripCal !== sql.params.get('specialDaySpecialId');
        }
        let kept = !other;
        // 運休日つき: 運用のダイヤが S でなく、列車のダイヤが S の運休させるダイヤ
        if (
            sql.condition.includes(
                'operation.calendarId <> :specialDaySpecialId AND EXISTS (CANCELLED)',
            )
        ) {
            const cancelled =
                tripCal !== null &&
                (sql.params.get('specialDayCancelledIds') as string[]).includes(
                    tripCal,
                ) &&
                c.operationCalendarId !== sql.params.get('specialDaySpecialId');
            kept = kept && !cancelled;
        }
        return kept;
    }

    it('断片の形（定期の日）', async () => {
        const sql = await build(null);
        expect(sql.condition).toBe('NOT EXISTS (OTHER)');
        expect(sql.wheres).toEqual([
            'otherTrip.calendarId <> operation.calendarId',
        ]);
    });

    it.each(TRIP_CASES)('$name', async (c) => {
        const sql = await build(c.scope);
        expect(keptBySql(sql, c)).toBe(c.kept);
    });

    describe('絞らない日（臨時が 2 件以上）', () => {
        async function joinCondition(scope?: { unfiltered: true }) {
            const sub: any = {};
            for (const m of [
                'select',
                'from',
                'innerJoin',
                'where',
                'andWhere',
            ]) {
                sub[m] = vi.fn().mockReturnValue(sub);
            }
            sub.getQuery = vi.fn().mockReturnValue('(OTHER)');
            const qb: any = {};
            for (const m of [
                'select',
                'leftJoinAndSelect',
                'where',
                'orderBy',
                'addOrderBy',
            ]) {
                qb[m] = vi.fn().mockReturnValue(qb);
            }
            qb.setParameter = vi.fn().mockReturnValue(qb);
            qb.subQuery = vi.fn().mockReturnValue(sub);
            qb.getOne = vi.fn().mockResolvedValue(null);
            mockCreateQueryBuilder.mockReturnValue(qb);
            await (
                await buildQuery()
            ).findOneWithTrips({
                operationId: 'op',
                ...(scope ? { scope } : {}),
            });
            return qb.leftJoinAndSelect.mock.calls.find(
                (c: unknown[]) => c[0] === 'operation.tripOperationLists',
            )[2] as string;
        }

        it('明示したときだけ、どの列車も外さない結合条件になる', async () => {
            expect(await joinCondition({ unfiltered: true })).toBe('TRUE');
        });

        it('scope なしは今までどおり定期の日の決まり（絞らない扱いにならない）', async () => {
            expect(await joinCondition()).toBe('NOT EXISTS (OTHER)');
        });
    });
});

import type { MockedFunction } from 'vitest';
import { Test, TestingModule } from '@nestjs/testing';
import dayjs from 'dayjs';
import { getRepositoryToken } from '@nestjs/typeorm';
import { OperationSightingModel } from '../models/operation-sighting.model.js';
import { OperationSightingQuery } from './operation-sighting.query.js';

type AnyMock = MockedFunction<(...args: any[]) => any>;

const mockGetOne: AnyMock = vi.fn();
const mockGetMany: AnyMock = vi.fn();

function buildChainableQueryBuilder(): any {
    const qb: any = {};
    for (const method of ['leftJoinAndSelect', 'innerJoin', 'where', 'andWhere', 'orderBy', 'addOrderBy']) {
        qb[method] = vi.fn().mockReturnValue(qb);
    }
    qb.getOne = mockGetOne;
    qb.getMany = mockGetMany;
    return qb;
}

let currentQueryBuilder: any;
const mockCreateQueryBuilder: AnyMock = vi.fn();
const mockRawQuery: AnyMock = vi.fn();
const mockFind: AnyMock = vi.fn();
const mockRepository = {
    createQueryBuilder: mockCreateQueryBuilder,
    query: mockRawQuery,
    find: mockFind,
    manager: {
        dataSource: {
            getMetadata: (target: { name: string }) => ({
                tableName: target.name,
            }),
        },
    },
    metadata: { tableName: 'operation_sightings' },
};

async function buildQuery(): Promise<OperationSightingQuery> {
    const module: TestingModule = await Test.createTestingModule({
        providers: [
            OperationSightingQuery,
            {
                provide: getRepositoryToken(OperationSightingModel),
                useValue: mockRepository,
            },
        ],
    }).compile();
    return module.get<OperationSightingQuery>(OperationSightingQuery);
}

describe('OperationSightingQuery - findOneById', () => {
    let query: OperationSightingQuery;

    beforeEach(async () => {
        vi.clearAllMocks();
        currentQueryBuilder = buildChainableQueryBuilder();
        mockCreateQueryBuilder.mockReturnValue(currentQueryBuilder);
        mockGetOne.mockResolvedValue(null);
        query = await buildQuery();
    });

    it('operation と formation リレーションを含めて取得する（リグレッション）', async () => {
        await query.findOneById({ id: 'test-id' });

        expect(currentQueryBuilder.leftJoinAndSelect).toHaveBeenCalledWith(
            'sighting.operation',
            'operation',
        );
        expect(currentQueryBuilder.leftJoinAndSelect).toHaveBeenCalledWith(
            'sighting.formation',
            'formation',
        );
        expect(currentQueryBuilder.where).toHaveBeenCalledWith(
            'sighting.id = :id',
            { id: 'test-id' },
        );
    });

    it('モデルが存在しない場合は null を返す', async () => {
        mockGetOne.mockResolvedValue(null);

        const result = await query.findOneById({ id: 'test-id' });

        expect(result).toBeNull();
    });

    it('モデルが存在する場合は operationSightingId にモデルの id が入った DTO を返す', async () => {
        const mockModel: Partial<OperationSightingModel> = {
            id: 'sighting-uuid',
            formationId: 'formation-uuid',
            operationId: 'operation-uuid',
            sightingTime: new Date('2024-01-01T00:00:00Z'),
            invalidations: [],
            managementLogs: [],
        };
        mockGetOne.mockResolvedValue(mockModel);

        const result = await query.findOneById({ id: 'sighting-uuid' });

        expect(result).not.toBeNull();
        expect(result?.operationSightingId).toBe('sighting-uuid');
    });
});

describe('OperationSightingQuery - findManyLatestByOperationNumbersAndBeforeSightingTime', () => {
    let query: OperationSightingQuery;

    beforeEach(async () => {
        vi.clearAllMocks();
        currentQueryBuilder = buildChainableQueryBuilder();
        mockCreateQueryBuilder.mockReturnValue(currentQueryBuilder);
        query = await buildQuery();
    });

    it('番号ごとの最新の ID を引いたあと、本体はクエリビルダーで運用・編成と結合して引く', async () => {
        mockRawQuery.mockResolvedValue([{ id: 's-1' }, { id: 's-2' }]);
        mockGetMany.mockResolvedValue([
            { id: 's-1', operation: { operationNumber: '11' } },
            { id: 's-2', operation: { operationNumber: '51' } },
        ]);

        const result =
            await query.findManyLatestByOperationNumbersAndBeforeSightingTime({
                operationNumbers: ['11', '51'],
                sightingTime: dayjs('2026-10-05T13:00:00+09:00'),
            });

        expect(mockCreateQueryBuilder).toHaveBeenCalledWith('sighting');
        expect(currentQueryBuilder.leftJoinAndSelect).toHaveBeenCalledWith(
            'sighting.operation',
            'operation',
        );
        expect(currentQueryBuilder.leftJoinAndSelect).toHaveBeenCalledWith(
            'sighting.formation',
            'formation',
        );
        expect(currentQueryBuilder.where).toHaveBeenCalledWith(
            'sighting.id IN (:...ids)',
            { ids: ['s-1', 's-2'] },
        );
        expect(mockFind).not.toHaveBeenCalled();
        expect([...result.keys()]).toEqual(['11', '51']);
    });

    it('該当が無ければ本体を引かずに空を返す', async () => {
        mockRawQuery.mockResolvedValue([]);

        const result =
            await query.findManyLatestByOperationNumbersAndBeforeSightingTime({
                operationNumbers: ['11'],
                sightingTime: dayjs('2026-10-05T13:00:00+09:00'),
            });

        expect(result.size).toBe(0);
        expect(mockCreateQueryBuilder).not.toHaveBeenCalled();
    });

    it('番号から運用の行を先に引き、行ごとに目撃の最新を引く 2 段の SQL を渡す', async () => {
        mockRawQuery.mockResolvedValue([]);

        await query.findManyLatestByOperationNumbersAndBeforeSightingTime({
            operationNumbers: ['11'],
            sightingTime: dayjs('2026-10-05T13:00:00+09:00'),
        });

        const sql: string = mockRawQuery.mock.calls[0][0];
        expect(sql).toContain('s.operation_id = j.id');
        expect(sql).toContain('j.operation_number = k.key');
        expect(sql).not.toMatch(/JOIN "[^"]+" j ON j\.id = s\.operation_id/);
    });
});

describe('OperationSightingQuery - findManyLatestByFormationNumbersAndBeforeSightingTime', () => {
    let query: OperationSightingQuery;

    beforeEach(async () => {
        vi.clearAllMocks();
        currentQueryBuilder = buildChainableQueryBuilder();
        mockCreateQueryBuilder.mockReturnValue(currentQueryBuilder);
        query = await buildQuery();
    });

    it('番号から編成の行を先に引き、行ごとに目撃の最新を引く 2 段の SQL を渡す', async () => {
        mockRawQuery.mockResolvedValue([]);

        await query.findManyLatestByFormationNumbersAndBeforeSightingTime({
            formationNumbers: ['8701'],
            sightingTime: dayjs('2026-10-05T13:00:00+09:00'),
        });

        const sql: string = mockRawQuery.mock.calls[0][0];
        expect(sql).toContain('s.formation_id = j.id');
        expect(sql).toContain('j.formation_number = k.key');
        expect(sql).not.toMatch(/JOIN "[^"]+" j ON j\.id = s\.formation_id/);
    });
});

describe('OperationSightingQuery - findManyBySightingTimeRange', () => {
    let query: OperationSightingQuery;

    beforeEach(async () => {
        vi.clearAllMocks();
        currentQueryBuilder = buildChainableQueryBuilder();
        mockCreateQueryBuilder.mockReturnValue(currentQueryBuilder);
        mockGetMany.mockResolvedValue([]);
        query = await buildQuery();
    });

    it('無効化を NOT EXISTS で除き、運用・編成つきで新しい順に引く', async () => {
        await query.findManyBySightingTimeRange({
            start: dayjs('2026-10-12T04:00:00+09:00'),
            end: dayjs('2026-10-12T09:00:00+09:00'),
        });

        expect(currentQueryBuilder.leftJoinAndSelect).toHaveBeenCalledWith('sighting.operation', 'operation');
        expect(currentQueryBuilder.leftJoinAndSelect).toHaveBeenCalledWith('sighting.formation', 'formation');
        expect(currentQueryBuilder.where).toHaveBeenCalledWith(
            'sighting.sightingTime BETWEEN :start AND :end',
            expect.any(Object),
        );
        const subQuery = {
            select: vi.fn().mockReturnThis(),
            from: vi.fn().mockReturnThis(),
            where: vi.fn().mockReturnThis(),
            getQuery: vi.fn().mockReturnValue('(SELECT 1)'),
        };
        const callback = currentQueryBuilder.andWhere.mock.calls[0][0];
        expect(callback({ subQuery: () => subQuery })).toBe('NOT EXISTS (SELECT 1)');
        expect(currentQueryBuilder.orderBy).toHaveBeenCalledWith('sighting.sightingTime', 'DESC');
        expect(currentQueryBuilder.addOrderBy).toHaveBeenCalledWith('sighting.updatedAt', 'DESC');
    });

    it('includeInvalidated なら無効化も含め、無効化の情報もつけて引く', async () => {
        await query.findManyBySightingTimeRange({
            start: dayjs('2026-10-12T04:00:00+09:00'),
            end: dayjs('2026-10-12T09:00:00+09:00'),
            includeInvalidated: true,
        });

        expect(currentQueryBuilder.leftJoinAndSelect).toHaveBeenCalledWith('sighting.invalidations', 'invalidations');
        expect(currentQueryBuilder.andWhere).not.toHaveBeenCalled();
    });
});

describe('OperationSightingQuery - findManyBySpecificPeriod', () => {
    let query: OperationSightingQuery;

    beforeEach(async () => {
        vi.clearAllMocks();
        currentQueryBuilder = buildChainableQueryBuilder();
        mockCreateQueryBuilder.mockReturnValue(currentQueryBuilder);
        mockGetMany.mockResolvedValue([]);
        query = await buildQuery();
    });

    it('ゲストも読む一覧なので、管理の記録（無効化した人と理由）は引かない', async () => {
        await query.findManyBySpecificPeriod({
            start: '2026-11-01',
            end: '2026-11-12',
            includeInvalidated: true,
        });

        expect(currentQueryBuilder.leftJoinAndSelect).toHaveBeenCalledWith('sighting.invalidations', 'invalidations');
        expect(currentQueryBuilder.leftJoinAndSelect).not.toHaveBeenCalledWith(
            'sighting.managementLogs',
            'managementLogs',
        );
    });

    it('formationNumber があれば編成を選んで番号で絞る', async () => {
        await query.findManyBySpecificPeriod({
            start: '2026-11-01',
            end: '2026-11-12',
            formationNumber: '10701',
        });

        expect(currentQueryBuilder.leftJoinAndSelect).toHaveBeenCalledWith(
            'sighting.formation',
            'formation',
        );
        expect(currentQueryBuilder.andWhere).toHaveBeenCalledWith('formation.formationNumber = :formationNumber', {
            formationNumber: '10701',
        });
    });

    it('formationNumber があれば運用も選ぶ（直接の目撃にも operation を付ける）', async () => {
        await query.findManyBySpecificPeriod({
            start: '2026-11-01',
            end: '2026-11-12',
            formationNumber: '10701',
        });

        expect(currentQueryBuilder.leftJoinAndSelect).toHaveBeenCalledWith('sighting.operation', 'operation');
    });

    it('formationNumber が無ければ運用を選ばない', async () => {
        await query.findManyBySpecificPeriod({ start: '2026-11-01', end: '2026-11-12' });

        expect(currentQueryBuilder.leftJoinAndSelect).not.toHaveBeenCalledWith('sighting.operation', 'operation');
    });

    it('formationNumber が無ければ編成を join しない', async () => {
        await query.findManyBySpecificPeriod({ start: '2026-11-01', end: '2026-11-12' });

        expect(
            currentQueryBuilder.leftJoinAndSelect,
        ).not.toHaveBeenCalledWith('sighting.formation', 'formation');
    });

    it('operationNumber があれば運用番号で絞り、編成と運用を 1 回ずつ選ぶ', async () => {
        await query.findManyBySpecificPeriod({
            start: '2026-11-01',
            end: '2026-11-12',
            operationNumber: '70',
        });

        expect(currentQueryBuilder.andWhere).toHaveBeenCalledWith(
            'operation.operationNumber = :operationNumber',
            { operationNumber: '70' },
        );
        const joins = currentQueryBuilder.leftJoinAndSelect.mock.calls.map(
            (c: unknown[]) => c[1],
        );
        expect(joins.filter((a: unknown) => a === 'formation')).toHaveLength(1);
        expect(joins.filter((a: unknown) => a === 'operation')).toHaveLength(1);
    });

    it('formationNumber と operationNumber の両方でも編成と運用の join は 1 回ずつ', async () => {
        await query.findManyBySpecificPeriod({
            start: '2026-11-01',
            end: '2026-11-12',
            formationNumber: '10701',
            operationNumber: '70',
        });

        const joins = currentQueryBuilder.leftJoinAndSelect.mock.calls.map(
            (c: unknown[]) => c[1],
        );
        expect(joins.filter((a: unknown) => a === 'formation')).toHaveLength(1);
        expect(joins.filter((a: unknown) => a === 'operation')).toHaveLength(1);
    });

    it('operationNumber が無ければ運用番号で絞らない', async () => {
        await query.findManyBySpecificPeriod({
            start: '2026-11-01',
            end: '2026-11-12',
        });

        expect(currentQueryBuilder.andWhere).not.toHaveBeenCalledWith(
            'operation.operationNumber = :operationNumber',
            expect.anything(),
        );
    });
});

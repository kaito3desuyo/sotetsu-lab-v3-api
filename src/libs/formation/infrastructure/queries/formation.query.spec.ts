import type { MockedFunction } from 'vitest';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import dayjs from 'dayjs';
import customParseFormat from 'dayjs/plugin/customParseFormat.js';
import { parseSelection } from '../../../../core/utils/selection/parse-selection.js';
import {
    FORMATIONS_AS_OF_SELECTION_TREE,
    FORMATIONS_BY_PERIOD_SELECTION_TREE,
} from '../../usecase/formation-selection.js';
import { FormationModel } from '../models/formation.model.js';
import { FormationQuery } from './formation.query.js';

dayjs.extend(customParseFormat);

type AnyMock = MockedFunction<(...args: any[]) => any>;

const mockGetMany: AnyMock = vi.fn();
const mockGetOne: AnyMock = vi.fn();

function buildChainableQueryBuilder(): any {
    const qb: any = {};
    for (const method of [
        'select',
        'addSelect',
        'leftJoin',
        'leftJoinAndSelect',
        'where',
        'andWhere',
        'orderBy',
        'addOrderBy',
    ]) {
        qb[method] = vi.fn().mockReturnValue(qb);
    }
    qb.getMany = mockGetMany;
    qb.getOne = mockGetOne;
    return qb;
}

let currentQueryBuilder: any;
const mockCreateQueryBuilder: AnyMock = vi.fn();
const mockRepository = {
    createQueryBuilder: mockCreateQueryBuilder,
};

async function buildQuery(): Promise<FormationQuery> {
    const module: TestingModule = await Test.createTestingModule({
        providers: [
            FormationQuery,
            {
                provide: getRepositoryToken(FormationModel),
                useValue: mockRepository,
            },
        ],
    }).compile();
    return module.get<FormationQuery>(FormationQuery);
}

describe('FormationQuery - findManyBySpecificPeriod', () => {
    let query: FormationQuery;

    beforeEach(async () => {
        vi.clearAllMocks();
        currentQueryBuilder = buildChainableQueryBuilder();
        mockCreateQueryBuilder.mockReturnValue(currentQueryBuilder);
        mockGetMany.mockResolvedValue([]);
        query = await buildQuery();
    });

    it('車種番号・編成番号の昇順で並べ替えて取得する（リグレッション）', async () => {
        await query.findManyBySpecificPeriod({
            startDate: '2026-08-01',
            endDate: '2026-08-31',
        });

        expect(currentQueryBuilder.orderBy).toHaveBeenCalledWith(
            "to_number(formation.vehicle_type, '9999999999999999')",
            'ASC',
        );
        expect(currentQueryBuilder.addOrderBy).toHaveBeenCalledWith(
            "to_number(formation.formation_number, '9999999999999999')",
            'ASC',
        );
    });

    it('並び順を DB の物理順に委ねない（orderBy が必ず指定される）', async () => {
        await query.findManyBySpecificPeriod({
            startDate: '2026-08-01',
            endDate: '2026-08-31',
        });

        expect(currentQueryBuilder.orderBy).toHaveBeenCalled();
    });
});

describe('FormationQuery - 選択の取得', () => {
    let query: FormationQuery;

    beforeEach(async () => {
        vi.clearAllMocks();
        currentQueryBuilder = buildChainableQueryBuilder();
        mockCreateQueryBuilder.mockReturnValue(currentQueryBuilder);
        mockGetMany.mockResolvedValue([
            {
                id: 'f1',
                formationNumber: '10701',
                vehicleFormations: [
                    {
                        id: 'vf1',
                        carNumber: 1,
                        vehicle: { id: 'v1', vehicleNumber: '10701' },
                    },
                ],
                agency: { id: 'a1', agencyName: '相鉄' },
            },
        ]);
        query = await buildQuery();
    });

    it('as/of: 車両を挙げなければ結合せず、並びは今と同じ', async () => {
        const qb = currentQueryBuilder;
        const result = await query.findManyBySpecificDateWithSelection(
            { date: '2026-10-24' },
            parseSelection(
                { include: '', fields: { formation: 'formationNumber' } },
                FORMATIONS_AS_OF_SELECTION_TREE,
            )!,
        );

        expect(qb.select).toHaveBeenCalledWith([
            'formation.id',
            'formation.formationNumber',
        ]);
        expect(qb.leftJoin).not.toHaveBeenCalled();
        expect(qb.orderBy).toHaveBeenCalledWith(
            "to_number(formation.vehicle_type, '9999999999999999')",
            'ASC',
        );
        expect(qb.addOrderBy).toHaveBeenCalledWith(
            "to_number(formation.formation_number, '9999999999999999')",
            'ASC',
        );
        expect(result).toEqual([{ id: 'f1', formationNumber: '10701' }]);
    });

    it('as/of: include=vehicleFormations.vehicle なら号車と車両を結合する', async () => {
        const qb = currentQueryBuilder;
        const result = await query.findManyBySpecificDateWithSelection(
            { date: '2026-10-24' },
            parseSelection(
                {
                    include: 'vehicleFormations.vehicle',
                    fields: {
                        formation: 'formationNumber',
                        vehicleFormation: 'carNumber',
                        vehicle: 'vehicleNumber',
                    },
                },
                FORMATIONS_AS_OF_SELECTION_TREE,
            )!,
        );

        expect(qb.leftJoin).toHaveBeenCalledWith(
            'formation.vehicleFormations',
            'vehicleFormations',
        );
        expect(qb.leftJoin).toHaveBeenCalledWith(
            'vehicleFormations.vehicle',
            'vehicle',
        );
        expect(qb.addSelect).toHaveBeenCalledWith([
            'vehicleFormations.id',
            'vehicleFormations.carNumber',
        ]);
        expect(qb.addSelect).toHaveBeenCalledWith([
            'vehicle.id',
            'vehicle.vehicleNumber',
        ]);
        expect(result).toEqual([
            {
                id: 'f1',
                formationNumber: '10701',
                vehicleFormations: [
                    {
                        id: 'vf1',
                        carNumber: 1,
                        vehicle: { id: 'v1', vehicleNumber: '10701' },
                    },
                ],
            },
        ]);
    });

    it('from/to: include=agency なら事業者を結合する', async () => {
        const qb = currentQueryBuilder;
        const result = await query.findManyBySpecificPeriodWithSelection(
            { startDate: '2026-10-24', endDate: '2026-10-24' },
            parseSelection(
                {
                    include: 'agency',
                    fields: {
                        formation: 'formationNumber',
                        agency: 'agencyName',
                    },
                },
                FORMATIONS_BY_PERIOD_SELECTION_TREE,
            )!,
        );

        expect(qb.leftJoin).toHaveBeenCalledWith('formation.agency', 'agency');
        expect(qb.addSelect).toHaveBeenCalledWith([
            'agency.id',
            'agency.agencyName',
        ]);
        expect(qb.andWhere).toHaveBeenCalledWith(
            '(formation.start_date <= :endDate OR formation.start_date IS NULL)',
            { endDate: '2026-10-24' },
        );
        expect(result).toEqual([
            {
                id: 'f1',
                formationNumber: '10701',
                agency: { id: 'a1', agencyName: '相鉄' },
            },
        ]);
    });

    it('from/to: include=vehicleFormations.vehicle.modifications なら改造の記録を modified_on の古い順（NULL が先）で結合する', async () => {
        const qb = currentQueryBuilder;
        mockGetMany.mockResolvedValue([
            {
                id: 'f1',
                formationNumber: '10701',
                vehicleFormations: [
                    {
                        id: 'vf1',
                        carNumber: 1,
                        vehicle: {
                            id: 'v1',
                            vehicleNumber: '10701',
                            modifications: [
                                {
                                    id: 'm1',
                                    modifiedOn: null,
                                    kind: 'livery',
                                    value: '10000-group',
                                },
                                {
                                    id: 'm2',
                                    modifiedOn: '2020-03-01',
                                    kind: 'livery',
                                    value: '10000-ynb',
                                    description: null,
                                },
                            ],
                        },
                    },
                ],
            },
        ]);
        const result = await query.findManyBySpecificPeriodWithSelection(
            { startDate: '2000-01-01', endDate: '2026-11-24' },
            parseSelection(
                {
                    include: 'vehicleFormations.vehicle.modifications',
                    fields: {
                        formation: 'formationNumber',
                        vehicleFormation: 'carNumber',
                        vehicle: 'vehicleNumber',
                        vehicleModification: 'modifiedOn,kind,value',
                    },
                },
                FORMATIONS_BY_PERIOD_SELECTION_TREE,
            )!,
        );

        expect(qb.leftJoin).toHaveBeenCalledWith(
            'vehicle.modifications',
            'modifications',
        );
        expect(qb.addSelect).toHaveBeenCalledWith([
            'modifications.id',
            'modifications.modifiedOn',
            'modifications.kind',
            'modifications.value',
        ]);
        expect(qb.addOrderBy).toHaveBeenCalledWith(
            'modifications.modified_on',
            'ASC',
            'NULLS FIRST',
        );
        expect(result).toEqual([
            {
                id: 'f1',
                formationNumber: '10701',
                vehicleFormations: [
                    {
                        id: 'vf1',
                        carNumber: 1,
                        vehicle: {
                            id: 'v1',
                            vehicleNumber: '10701',
                            modifications: [
                                {
                                    id: 'm1',
                                    kind: 'livery',
                                    value: '10000-group',
                                },
                                {
                                    id: 'm2',
                                    modifiedOn: '2020-03-01',
                                    kind: 'livery',
                                    value: '10000-ynb',
                                },
                            ],
                        },
                    },
                ],
            },
        ]);
    });

    it('include に modifications が無ければ改造の記録を結合しない', async () => {
        const qb = currentQueryBuilder;
        await query.findManyBySpecificPeriodWithSelection(
            { startDate: '2000-01-01', endDate: '2026-11-24' },
            parseSelection(
                { include: 'vehicleFormations.vehicle' },
                FORMATIONS_BY_PERIOD_SELECTION_TREE,
            )!,
        );

        expect(qb.leftJoin).not.toHaveBeenCalledWith(
            'vehicle.modifications',
            'modifications',
        );
        expect(qb.addOrderBy).not.toHaveBeenCalledWith(
            'modifications.modified_on',
            expect.anything(),
            expect.anything(),
        );
    });
});

describe('FormationQuery - findOneById', () => {
    let query: FormationQuery;

    beforeEach(async () => {
        vi.clearAllMocks();
        currentQueryBuilder = buildChainableQueryBuilder();
        mockCreateQueryBuilder.mockReturnValue(currentQueryBuilder);
        query = await buildQuery();
    });

    it('無ければ null', async () => {
        mockGetOne.mockResolvedValue(null);
        expect(await query.findOneById({ id: 'f1' })).toBeNull();
        expect(currentQueryBuilder.where).toHaveBeenCalledWith(
            'formation.id = :id',
            { id: 'f1' },
        );
    });

    it('include に挙げた関連だけを結合し、改造の記録は古い順', async () => {
        mockGetOne.mockResolvedValue({ id: 'f1', vehicleFormations: [] });
        const result = await query.findOneById({
            id: 'f1',
            include: 'vehicleFormations.vehicle.modifications',
        });
        expect(result?.formationId).toBe('f1');
        expect(currentQueryBuilder.addOrderBy).toHaveBeenCalledWith(
            'modifications.modified_on',
            'ASC',
            'NULLS FIRST',
        );
    });

    it('include が無ければ結合しない', async () => {
        mockGetOne.mockResolvedValue({ id: 'f1' });
        await query.findOneById({ id: 'f1' });
        expect(currentQueryBuilder.leftJoin).not.toHaveBeenCalled();
    });
});

describe('FormationQuery - findOneByIdWithSelection', () => {
    let query: FormationQuery;

    beforeEach(async () => {
        vi.clearAllMocks();
        currentQueryBuilder = buildChainableQueryBuilder();
        mockCreateQueryBuilder.mockReturnValue(currentQueryBuilder);
        query = await buildQuery();
    });

    const selection = () =>
        parseSelection(
            { include: 'vehicleFormations.vehicle.modifications' },
            FORMATIONS_AS_OF_SELECTION_TREE,
        )!;

    it('無ければ null', async () => {
        mockGetOne.mockResolvedValue(null);
        expect(
            await query.findOneByIdWithSelection({ id: 'f1' }, selection()),
        ).toBeNull();
    });

    it('null の項目を省き、GET の include と同じ形にする', async () => {
        mockGetOne.mockResolvedValue({
            id: 'f1',
            formationNumber: '10701',
            startDate: null,
            endDate: undefined,
            vehicleFormations: [
                {
                    id: 'vf1',
                    carNumber: 1,
                    vehicle: {
                        id: 'v1',
                        scrappedDate: null,
                        modifications: [
                            {
                                id: 'm1',
                                kind: 'livery',
                                value: 'YNB',
                                modifiedOn: null,
                                description: null,
                            },
                        ],
                    },
                },
            ],
        });
        const result = (await query.findOneByIdWithSelection(
            { id: 'f1' },
            selection(),
        )) as Record<string, any>;

        expect(result.id).toBe('f1');
        expect('startDate' in result).toBe(false);
        expect('endDate' in result).toBe(false);
        const vehicle = result.vehicleFormations[0].vehicle;
        expect('scrappedDate' in vehicle).toBe(false);
        const modification = vehicle.modifications[0];
        expect(modification.kind).toBe('livery');
        expect('modifiedOn' in modification).toBe(false);
        expect('description' in modification).toBe(false);
        expect(currentQueryBuilder.addOrderBy).toHaveBeenCalledWith(
            'modifications.modified_on',
            'ASC',
            'NULLS FIRST',
        );
    });
});

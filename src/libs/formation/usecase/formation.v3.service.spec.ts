import type { MockedFunction } from 'vitest';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { UseCaseError } from '../../../core/classes/custom-error.js';
import { FormationModificationsCommand } from '../infrastructure/commands/formation-modifications.command.js';
import { FormationQuery } from '../infrastructure/queries/formation.query.js';
import { FormationDetailsDto } from './dtos/formation-details.dto.js';
import { FormationV3Service } from './formation.v3.service.js';
import { FormationFindManyBySpecificPeriodParam } from './params/formation-find-many-by-specific-period.param.js';

type AnyMock = MockedFunction<(...args: any[]) => any>;

const mockFormationQuery = {
    findManyWithSelection: vi.fn() as AnyMock,
    findManyBySpecificDate: vi.fn() as AnyMock,
    findManyBySpecificDateWithSelection: vi.fn() as AnyMock,
    findManyBySpecificPeriod: vi.fn() as AnyMock,
    findManyBySpecificPeriodWithSelection: vi.fn() as AnyMock,
    findManyByFormationNumber: vi.fn() as AnyMock,
    findManyByFormationNumberWithSelection: vi.fn() as AnyMock,
    findOneById: vi.fn() as AnyMock,
    findOneByIdWithSelection: vi.fn() as AnyMock,
};

const mockCommand = { replace: vi.fn() as AnyMock };

async function buildService(): Promise<FormationV3Service> {
    const module: TestingModule = await Test.createTestingModule({
        providers: [
            FormationV3Service,
            { provide: FormationQuery, useValue: mockFormationQuery },
            { provide: FormationModificationsCommand, useValue: mockCommand },
        ],
    }).compile();

    return module.get<FormationV3Service>(FormationV3Service);
}

describe('FormationV3Service', () => {
    let service: FormationV3Service;

    beforeEach(async () => {
        vi.clearAllMocks();
        service = await buildService();
    });

    describe('findManyBySpecificPeriod', () => {
        it('params を FormationQuery に渡してそのまま返す', async () => {
            const params: FormationFindManyBySpecificPeriodParam = {
                startDate: '2024-01-01',
                endDate: '2024-01-31',
            };
            const expected: FormationDetailsDto[] = [
                { formationId: 'f-1' } as FormationDetailsDto,
            ];
            mockFormationQuery.findManyBySpecificPeriod.mockResolvedValue(
                expected,
            );

            const result = await service.findManyBySpecificPeriod(params);

            expect(
                mockFormationQuery.findManyBySpecificPeriod,
            ).toHaveBeenCalledWith({
                startDate: '2024-01-01',
                endDate: '2024-01-31',
            });
            expect(result).toBe(expected);
        });
    });
});

describe('FormationV3Service - 選択', () => {
    let service: FormationV3Service;

    beforeEach(async () => {
        vi.clearAllMocks();
        service = await buildService();
    });

    it('as/of: 指定が無ければ今の取得', async () => {
        mockFormationQuery.findManyBySpecificDate.mockResolvedValue([]);
        await service.findManyBySpecificDate({ date: '2026-10-24' });
        expect(mockFormationQuery.findManyBySpecificDate).toHaveBeenCalledWith({
            date: '2026-10-24',
        });
        expect(
            mockFormationQuery.findManyBySpecificDateWithSelection,
        ).not.toHaveBeenCalled();
    });

    it('as/of: 指定があれば選んだ取得', async () => {
        mockFormationQuery.findManyBySpecificDateWithSelection.mockResolvedValue(
            [],
        );
        await service.findManyBySpecificDate({
            date: '2026-10-24',
            include: 'vehicleFormations',
        });
        expect(
            mockFormationQuery.findManyBySpecificDateWithSelection,
        ).toHaveBeenCalledWith(
            { date: '2026-10-24' },
            { paths: new Set(['vehicleFormations']), fields: new Map() },
        );
    });

    it('from/to: 木に無い道筋は 400', async () => {
        await expect(
            service.findManyBySpecificPeriod({
                startDate: '2026-10-24',
                endDate: '2026-10-24',
                include: 'operationSightings',
            }),
        ).rejects.toThrow(BadRequestException);
    });

    it('全期間: include を省いても関連を結合しない', async () => {
        mockFormationQuery.findManyWithSelection.mockResolvedValue([]);
        await service.findMany({});
        expect(mockFormationQuery.findManyWithSelection).toHaveBeenCalledWith({
            paths: new Set(),
            fields: new Map(),
        });
    });

    it('全期間: 木に無い道筋は 400', async () => {
        await expect(
            service.findMany({ include: 'operationSightings' }),
        ).rejects.toThrow(BadRequestException);
    });

    it('number: 指定が無ければ編成番号の取得', async () => {
        mockFormationQuery.findManyByFormationNumber.mockResolvedValue([]);
        await service.findManyByFormationNumber({ formationNumber: '7710' });
        expect(
            mockFormationQuery.findManyByFormationNumber,
        ).toHaveBeenCalledWith({ formationNumber: '7710' });
        expect(
            mockFormationQuery.findManyByFormationNumberWithSelection,
        ).not.toHaveBeenCalled();
    });

    it('number: include=vehicleFormations.vehicle.modifications,agency が効く', async () => {
        mockFormationQuery.findManyByFormationNumberWithSelection.mockResolvedValue(
            [],
        );
        await service.findManyByFormationNumber({
            formationNumber: '7710',
            include: 'vehicleFormations.vehicle.modifications,agency',
        });
        const [params, selection] =
            mockFormationQuery.findManyByFormationNumberWithSelection.mock
                .calls[0];
        expect(params).toEqual({ formationNumber: '7710' });
        expect(selection.paths).toEqual(
            new Set([
                'vehicleFormations',
                'vehicleFormations.vehicle',
                'vehicleFormations.vehicle.modifications',
                'agency',
            ]),
        );
    });

    it('number: 木に無い道筋は 400', async () => {
        await expect(
            service.findManyByFormationNumber({
                formationNumber: '7710',
                include: 'operationSightings',
            }),
        ).rejects.toThrow(BadRequestException);
    });
});

describe('FormationV3Service - replaceModifications', () => {
    let service: FormationV3Service;
    const FORMATION_ID = '11111111-1111-4111-8111-111111111111';
    const V1 = '22222222-2222-4222-8222-222222222222';
    const V2 = '33333333-3333-4333-8333-333333333333';
    const OTHER = '44444444-4444-4444-8444-444444444444';
    const row = {
        formationId: FORMATION_ID,
        vehicleFormations: [{ vehicleId: V1 }, { vehicleId: V2 }],
    };

    beforeEach(async () => {
        vi.clearAllMocks();
        service = await buildService();
    });

    it('無い id は NotFoundException で、command は呼ばない', async () => {
        mockFormationQuery.findOneById.mockResolvedValue(null);
        await expect(
            service.replaceModifications({
                formationId: FORMATION_ID,
                records: [],
            }),
        ).rejects.toThrow(NotFoundException);
        expect(mockCommand.replace).not.toHaveBeenCalled();
    });

    it('行の車両 id を domain に渡し command を 1 回呼び、読み直して返す', async () => {
        const reread = { formationId: FORMATION_ID };
        mockFormationQuery.findOneById.mockResolvedValueOnce(row);
        mockFormationQuery.findOneByIdWithSelection.mockResolvedValueOnce(
            reread,
        );
        mockCommand.replace.mockResolvedValue(undefined);

        const result = await service.replaceModifications({
            formationId: FORMATION_ID,
            records: [{ vehicleId: V1, kind: 'renewal', modifiedOn: null }],
        });

        expect(mockCommand.replace).toHaveBeenCalledTimes(1);
        const domain = mockCommand.replace.mock.calls[0][0];
        expect(domain.getVehicleIds()).toEqual([V1, V2]);
        expect(domain.getRecords()).toEqual([
            {
                vehicleId: V1,
                modifiedOn: null,
                kind: 'renewal',
                value: null,
                description: null,
            },
        ]);
        expect(mockFormationQuery.findOneById).toHaveBeenCalledTimes(1);
        expect(mockFormationQuery.findOneById).toHaveBeenCalledWith({
            id: FORMATION_ID,
            include: 'vehicleFormations',
        });
        const [params, selection] =
            mockFormationQuery.findOneByIdWithSelection.mock.calls[0];
        expect(params).toEqual({ id: FORMATION_ID });
        expect(selection.paths).toEqual(
            new Set([
                'vehicleFormations',
                'vehicleFormations.vehicle',
                'vehicleFormations.vehicle.modifications',
            ]),
        );
        expect(result).toBe(reread);
    });

    it('行に無い vehicleId は UseCaseError で、command は呼ばない', async () => {
        mockFormationQuery.findOneById.mockResolvedValue(row);
        await expect(
            service.replaceModifications({
                formationId: FORMATION_ID,
                records: [{ vehicleId: OTHER, kind: 'renewal' }],
            }),
        ).rejects.toThrow(UseCaseError);
        expect(mockCommand.replace).not.toHaveBeenCalled();
    });
});

import { UseCaseError } from '../../../../core/classes/custom-error.js';
import { FormationModifications } from '../../domain/formation-modifications.domain.js';
import { VehicleModel } from '../../../vehicle/infrastructure/models/vehicle.model.js';
import { FormationModificationsCommand } from './formation-modifications.command.js';

describe('FormationModificationsCommand.replace', () => {
    const vehicleLockQb = {
        select: vi.fn().mockReturnThis(),
        where: vi.fn().mockReturnThis(),
        setLock: vi.fn().mockReturnThis(),
        getRawMany: vi.fn().mockResolvedValue([]),
    };
    const vehicleRepo = {
        save: vi.fn(),
        createQueryBuilder: vi.fn().mockReturnValue(vehicleLockQb),
    };
    let currentVehicleIds: string[] = ['v1', 'v2'];
    const vehicleFormationQb = {
        select: vi.fn().mockReturnThis(),
        where: vi.fn().mockReturnThis(),
        getRawMany: vi.fn(),
    };
    const vehicleFormationRepo = {
        createQueryBuilder: vi.fn().mockReturnValue(vehicleFormationQb),
    };
    const manager = {
        getRepository: vi.fn((model: unknown) =>
            model === VehicleModel ? vehicleRepo : vehicleFormationRepo,
        ),
    };
    const repository = {
        manager: {
            transaction: vi.fn().mockImplementation((cb) => cb(manager)),
        },
    };
    const command = new FormationModificationsCommand(repository as never);

    beforeEach(() => {
        vi.clearAllMocks();
        currentVehicleIds = ['v1', 'v2'];
        vehicleFormationQb.getRawMany.mockImplementation(async () =>
            currentVehicleIds.map((vehicleId) => ({ vehicleId })),
        );
    });

    it('保存の前に号車が組み換わっていたら UseCaseError で save しない', async () => {
        currentVehicleIds = ['v1', 'v3'];
        const domain = FormationModifications.create({
            formationId: 'f',
            vehicleIds: ['v1', 'v2'],
            records: [],
        });

        await expect(command.replace(domain)).rejects.toThrow(UseCaseError);
        expect(vehicleRepo.save).not.toHaveBeenCalled();
    });

    it('保存の前に車両の行を pessimistic_write でロックする', async () => {
        const order: string[] = [];
        vehicleLockQb.setLock.mockImplementation(() => {
            order.push('lock');
            return vehicleLockQb;
        });
        vehicleRepo.save.mockImplementation(async () => {
            order.push('save');
        });
        const domain = FormationModifications.create({
            formationId: 'f',
            vehicleIds: ['v1', 'v2'],
            records: [],
        });

        await command.replace(domain);

        expect(vehicleLockQb.setLock).toHaveBeenCalledWith('pessimistic_write');
        expect(vehicleLockQb.where).toHaveBeenCalledWith(
            'vehicle.id IN (:...vehicleIds)',
            { vehicleIds: ['v1', 'v2'] },
        );
        expect(order).toEqual(['lock', 'save']);
    });

    it('行に同じ車両が重なっていても VehicleModel は 1 つだけ保存する', async () => {
        const domain = FormationModifications.create({
            formationId: 'f',
            vehicleIds: ['v1', 'v2', 'v1'],
            records: [],
        });

        await command.replace(domain);

        const saved = vehicleRepo.save.mock.calls[0][0];
        expect(saved.map((v: VehicleModel) => v.id)).toEqual(['v1', 'v2']);
    });

    it('トランザクション内で全車両ぶんを 1 回の save で渡す（記録の無い車両は空配列）', async () => {
        const domain = FormationModifications.create({
            formationId: 'f',
            vehicleIds: ['v1', 'v2'],
            records: [
                {
                    vehicleId: 'v1',
                    modifiedOn: '2020-01-01',
                    kind: 'livery',
                    value: 'YNB',
                    description: null,
                },
            ],
        });

        await command.replace(domain);

        expect(repository.manager.transaction).toHaveBeenCalledTimes(1);
        expect(manager.getRepository).toHaveBeenCalledWith(VehicleModel);
        expect(vehicleRepo.save).toHaveBeenCalledTimes(1);
        const saved = vehicleRepo.save.mock.calls[0][0];
        expect(saved).toHaveLength(2);
        expect(saved[0].id).toBe('v1');
        expect(saved[0].modifications).toHaveLength(1);
        expect(saved[0].modifications[0]).toMatchObject({
            vehicleId: 'v1',
            modifiedOn: '2020-01-01',
            kind: 'livery',
            value: 'YNB',
            description: null,
        });
        expect(saved[0].modifications[0].id).toBeUndefined();
        expect(saved[1].id).toBe('v2');
        expect(saved[1].modifications).toEqual([]);
    });
});

import { DataSource, SelectQueryBuilder } from 'typeorm';
import { ENTITIES } from '../../../../core/configs/entities.js';
import { VehicleModel } from '../../../vehicle/infrastructure/models/vehicle.model.js';
import { FormationModifications } from '../../domain/formation-modifications.domain.js';
import { VehicleFormationModel } from '../models/vehicle-formation.model.js';
import { FormationModificationsCommand } from './formation-modifications.command.js';

describe('FormationModificationsCommand - 発行する SQL', () => {
    let dataSource: DataSource;
    let sqls: string[];
    let locks: unknown[];

    beforeAll(async () => {
        dataSource = new DataSource({ type: 'postgres', entities: ENTITIES });
        // 接続せずにメタデータだけ組み立てる（getQuery は DB なしで SQL を出せる）
        await (
            dataSource as unknown as { buildMetadatas(): Promise<void> }
        ).buildMetadatas();
    });

    beforeEach(() => {
        sqls = [];
        locks = [];
        vi.spyOn(SelectQueryBuilder.prototype, 'getRawMany').mockImplementation(
            function (this: SelectQueryBuilder<object>) {
                sqls.push(this.getQuery());
                locks.push(this.expressionMap.lockMode);
                const isLock = this.getQuery().includes('"vehicles"');
                return Promise.resolve(
                    isLock ? [] : [{ vehicleId: 'v1' }, { vehicleId: 'v2' }],
                );
            },
        );
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('車両の行のロックと編成の行の再読み込みの SQL', async () => {
        const save = vi.fn();
        const manager = {
            getRepository: (model: unknown) =>
                model === VehicleModel
                    ? {
                          createQueryBuilder: (alias: string) =>
                              dataSource
                                  .getRepository(VehicleModel)
                                  .createQueryBuilder(alias),
                          save,
                      }
                    : dataSource.getRepository(VehicleFormationModel),
        };
        const command = new FormationModificationsCommand({
            manager: {
                transaction: (cb: (m: unknown) => unknown) => cb(manager),
            },
        } as never);

        await command.replace(
            FormationModifications.create({
                formationId: 'f',
                vehicleIds: ['v1', 'v2'],
                records: [],
            }),
        );

        expect(sqls).toHaveLength(2);
        expect(sqls[0]).toMatchInlineSnapshot(
            `"SELECT "vehicle"."id" AS "id" FROM "vehicles" "vehicle" WHERE "vehicle"."id" IN (:...vehicleIds) FOR UPDATE"`,
        );
        expect(locks[0]).toBe('pessimistic_write');
        expect(sqls[1]).toMatchInlineSnapshot(
            `"SELECT "vehicleFormation"."vehicleId" AS "vehicleId" FROM "vehicle_formations" "vehicleFormation" WHERE "vehicleFormation"."formationId" = :formationId"`,
        );
        expect(save).toHaveBeenCalledTimes(1);
    });
});

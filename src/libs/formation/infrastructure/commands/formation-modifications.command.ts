import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { UseCaseError } from '../../../../core/classes/custom-error.js';
import { VehicleModel } from '../../../vehicle/infrastructure/models/vehicle.model.js';
import { VehicleModificationModel } from '../../../vehicle/infrastructure/models/vehicle-modification.model.js';
import { FormationModifications } from '../../domain/formation-modifications.domain.js';
import { VehicleFormationModel } from '../models/vehicle-formation.model.js';

@Injectable()
export class FormationModificationsCommand {
    constructor(
        @InjectRepository(VehicleModel)
        private readonly vehicleRepository: Repository<VehicleModel>,
    ) {}

    /**
     * 編成の行の車両の改造の記録を、渡した内容で置き換える。
     * 外れた記録は orphanedRowAction: 'delete' で DELETE される。
     */
    async replace(domain: FormationModifications): Promise<void> {
        const models = domain.getVehicleIds().map((vehicleId) => {
            const vehicle = new VehicleModel();
            vehicle.id = vehicleId;
            vehicle.modifications = domain
                .getRecordsOf(vehicleId)
                .map((record) => {
                    const modification = new VehicleModificationModel();
                    modification.vehicleId = vehicleId;
                    modification.modifiedOn = record.modifiedOn;
                    modification.kind = record.kind;
                    modification.value = record.value;
                    modification.description = record.description;
                    return modification;
                });
            return vehicle;
        });
        const formationId = domain.id.toString();
        await this.vehicleRepository.manager.transaction(async (manager) => {
            // 同じ車両を触る保存が重なっても順に処理されるよう、車両の行を先にロックする
            const vehicleIds = [...domain.getVehicleIds()];
            if (vehicleIds.length > 0) {
                await manager
                    .getRepository(VehicleModel)
                    .createQueryBuilder('vehicle')
                    .select('vehicle.id', 'id')
                    .where('vehicle.id IN (:...vehicleIds)', { vehicleIds })
                    .setLock('pessimistic_write')
                    .getRawMany();
            }
            // 読んだあとに号車が組み換わっていたら、行に無い車両の記録を書かないよう止める
            const rows = await manager
                .getRepository(VehicleFormationModel)
                .createQueryBuilder('vehicleFormation')
                .select('vehicleFormation.vehicleId', 'vehicleId')
                .where('vehicleFormation.formationId = :formationId', {
                    formationId,
                })
                .getRawMany<{ vehicleId: string }>();
            const current = new Set(rows.map((row) => row.vehicleId));
            const expected = new Set(domain.getVehicleIds());
            if (
                current.size !== expected.size ||
                [...expected].some((id) => !current.has(id))
            ) {
                throw new UseCaseError(
                    '編成の行の車両が変わったので保存できません',
                    { formationId },
                );
            }
            await manager.getRepository(VehicleModel).save(models);
        });
    }
}

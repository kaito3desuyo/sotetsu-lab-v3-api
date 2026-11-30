import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { VehicleModel } from '../../../vehicle/infrastructure/models/vehicle.model.js';
import { VehicleModificationModel } from '../../../vehicle/infrastructure/models/vehicle-modification.model.js';
import { FormationModifications } from '../../domain/formation-modifications.domain.js';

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
        await this.vehicleRepository.manager.transaction(async (manager) => {
            await manager.getRepository(VehicleModel).save(models);
        });
    }
}

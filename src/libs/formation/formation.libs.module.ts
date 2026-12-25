import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { FormationModel } from './infrastructure/models/formation.model.js';
import { VehicleFormationModel } from './infrastructure/models/vehicle-formation.model.js';
import { VehicleModel } from '../vehicle/infrastructure/models/vehicle.model.js';
import { FormationModificationsCommand } from './infrastructure/commands/formation-modifications.command.js';
import { FormationQuery } from './infrastructure/queries/formation.query.js';

@Module({
    imports: [
        TypeOrmModule.forFeature([
            FormationModel,
            VehicleFormationModel,
            VehicleModel,
        ]),
    ],
    exports: [FormationQuery, FormationModificationsCommand],
    providers: [FormationQuery, FormationModificationsCommand],
})
export class FormationLibsModule {}

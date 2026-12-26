import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../../core/modules/auth/auth.module.js';
import { TripBlockCommand } from './infrastructure/commands/trip-block.command.js';
import { TripBlockModel } from './infrastructure/models/trip-block.model.js';
import { TripBlockQuery } from './infrastructure/queries/trip-block.query.js';
import { RevisionTripQuery } from './infrastructure/queries/revision-trip.query.js';
import { TripSummaryQuery } from './infrastructure/queries/trip-summary.query.js';
import { TripModel } from '../trip/infrastructure/models/trip.model.js';

@Module({
    imports: [
        TypeOrmModule.forFeature([TripBlockModel, TripModel]),
        AuthModule,
    ],
    exports: [
        TripBlockCommand,
        TripBlockQuery,
        TripSummaryQuery,
        RevisionTripQuery,
    ],
    providers: [
        TripBlockCommand,
        TripBlockQuery,
        TripSummaryQuery,
        RevisionTripQuery,
    ],
})
export class TripBlockLibsModule {}

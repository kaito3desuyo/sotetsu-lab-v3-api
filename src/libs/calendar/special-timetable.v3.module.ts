import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CdnInvalidationModule } from '../../core/modules/cdn-invalidation/cdn-invalidation.module.js';
import { SharedCacheModule } from '../../core/modules/shared-cache/shared-cache.module.js';
import { SocketSignalModule } from '../../core/modules/socket-signal/socket-signal.module.js';
import { OperationLibsModule } from '../operation/operation.libs.module.js';
import { TripLibsModule } from '../trip/trip.libs.module.js';
import { CalendarLibsModule } from './calendar.libs.module.js';
import { CalendarModel } from './infrastructure/models/calendar.model.js';
import { SpecialTimetableQuery } from './infrastructure/queries/special-timetable.query.js';
import { SpecialTimetableV3Controller } from './presentation/special-timetable.v3.controller.js';
import { SpecialTimetableV3Service } from './usecase/special-timetable.v3.service.js';

@Module({
    imports: [
        CalendarLibsModule,
        TripLibsModule,
        OperationLibsModule,
        TypeOrmModule.forFeature([CalendarModel]),
        CdnInvalidationModule,
        SharedCacheModule,
        SocketSignalModule,
    ],
    controllers: [SpecialTimetableV3Controller],
    providers: [SpecialTimetableV3Service, SpecialTimetableQuery],
})
export class SpecialTimetableV3Module {}

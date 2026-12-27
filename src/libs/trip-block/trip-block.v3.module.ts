import { Module } from '@nestjs/common';
import { CdnInvalidationModule } from '../../core/modules/cdn-invalidation/cdn-invalidation.module.js';
import { SharedCacheModule } from '../../core/modules/shared-cache/shared-cache.module.js';
import { SocketSignalModule } from '../../core/modules/socket-signal/socket-signal.module.js';
import { CalendarLibsModule } from '../calendar/calendar.libs.module.js';
import { OperationLibsModule } from '../operation/operation.libs.module.js';
import { TripBlockLibsModule } from './trip-block.libs.module.js';
import { TripBlockV3Controller } from './presentation/trip-block.v3.controller.js';
import { RevisionComparisonV3Service } from './usecase/revision-comparison.v3.service.js';
import { TripBlockV3Service } from './usecase/trip-block.v3.service.js';

@Module({
    imports: [
        TripBlockLibsModule,
        OperationLibsModule,
        CalendarLibsModule,
        SocketSignalModule,
        CdnInvalidationModule,
        SharedCacheModule,
    ],
    controllers: [TripBlockV3Controller],
    providers: [TripBlockV3Service, RevisionComparisonV3Service],
})
export class TripBlockV3Module {}

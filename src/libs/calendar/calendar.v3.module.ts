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
import { CalendarRecentWriteV3Controller } from './presentation/calendar-recent-write.v3.controller.js';
import { CalendarV3Controller } from './presentation/calendar.v3.controller.js';
import { CalendarV3Service } from './usecase/calendar.v3.service.js';
import { CalendarDatesV3Service } from './usecase/calendar-dates.v3.service.js';
import { RegularTimetableV3Service } from './usecase/regular-timetable.v3.service.js';
import { RevisionDismissedTripsV3Service } from './usecase/revision-dismissed-trips.v3.service.js';
import { TimetableCommitEffects } from './usecase/timetable-commit-effects.js';
import { TimetableOperationsV3Service } from './usecase/timetable-operations.v3.service.js';
import { SpecialTimetableV3Service } from './usecase/special-timetable.v3.service.js';

/** 臨時ダイヤの口も、集約の根であるカレンダーの下（/v3/calendars）に置く（ADR-0027） */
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
    // recent-write は、認証の付く CalendarV3Controller の `/:id` より先に当てる
    controllers: [CalendarRecentWriteV3Controller, CalendarV3Controller],
    providers: [
        CalendarV3Service,
        SpecialTimetableV3Service,
        RegularTimetableV3Service,
        CalendarDatesV3Service,
        TimetableOperationsV3Service,
        RevisionDismissedTripsV3Service,
        TimetableCommitEffects,
        SpecialTimetableQuery,
    ],
})
export class CalendarV3Module {}

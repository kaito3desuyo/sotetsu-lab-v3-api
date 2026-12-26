import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CalendarDateCommand } from './infrastructure/command/calendar-date.command.js';
import { RevisionDismissedTripCommand } from './infrastructure/command/revision-dismissed-trip.command.js';
import { CalendarCancellationSourceModel } from './infrastructure/models/calendar-cancellation-source.model.js';
import { CalendarParentModel } from './infrastructure/models/calendar-parent.model.js';
import { CalendarSpecialSettingModel } from './infrastructure/models/calendar-special-setting.model.js';
import { RevisionDismissedTripModel } from './infrastructure/models/revision-dismissed-trip.model.js';
import { CalendarDateModel } from './infrastructure/models/calendar-date.model.js';
import { CalendarModel } from './infrastructure/models/calendar.model.js';
import { CalendarDateQuery } from './infrastructure/queries/calendar-date.query.js';
import { RevisionDismissedTripQuery } from './infrastructure/queries/revision-dismissed-trip.query.js';
import { CalendarRepository } from './infrastructure/repositories/calendar.repository.js';
import { TripLibsModule } from '../trip/trip.libs.module.js';
import { TimetableSnapshotLoader } from './usecase/timetable-snapshot.loader.js';
import { DailyTimetableReader } from './usecase/daily-timetable.reader.js';
import { RevisionScopeReader } from './usecase/revision-scope.reader.js';
import { SpecialDayReader } from './usecase/special-day.reader.js';
import { CalendarQuery } from './infrastructure/queries/calendar.query.js';

@Module({
    imports: [
        TripLibsModule,
        TypeOrmModule.forFeature([
            CalendarModel,
            CalendarDateModel,
            CalendarParentModel,
            CalendarCancellationSourceModel,
            CalendarSpecialSettingModel,
            RevisionDismissedTripModel,
        ]),
    ],
    exports: [
        CalendarQuery,
        CalendarDateQuery,
        RevisionDismissedTripQuery,
        CalendarDateCommand,
        RevisionDismissedTripCommand,
        CalendarRepository,
        TimetableSnapshotLoader,
        DailyTimetableReader,
        SpecialDayReader,
        RevisionScopeReader,
    ],
    providers: [
        CalendarQuery,
        CalendarDateQuery,
        RevisionDismissedTripQuery,
        CalendarDateCommand,
        RevisionDismissedTripCommand,
        CalendarRepository,
        TimetableSnapshotLoader,
        DailyTimetableReader,
        SpecialDayReader,
        RevisionScopeReader,
    ],
})
export class CalendarLibsModule {}

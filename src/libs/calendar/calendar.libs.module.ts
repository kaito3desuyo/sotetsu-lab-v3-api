import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CalendarDateCommand } from './infrastructure/command/calendar-date.command.js';
import { CalendarCancellationSourceModel } from './infrastructure/models/calendar-cancellation-source.model.js';
import { CalendarParentModel } from './infrastructure/models/calendar-parent.model.js';
import { CalendarSpecialSettingModel } from './infrastructure/models/calendar-special-setting.model.js';
import { CalendarDateModel } from './infrastructure/models/calendar-date.model.js';
import { CalendarModel } from './infrastructure/models/calendar.model.js';
import { CalendarDateQuery } from './infrastructure/queries/calendar-date.query.js';
import { CalendarRepository } from './infrastructure/repositories/calendar.repository.js';
import { CalendarQuery } from './infrastructure/queries/calendar.query.js';

@Module({
    imports: [
        TypeOrmModule.forFeature([
            CalendarModel,
            CalendarDateModel,
            CalendarParentModel,
            CalendarCancellationSourceModel,
            CalendarSpecialSettingModel,
        ]),
    ],
    exports: [
        CalendarQuery,
        CalendarDateQuery,
        CalendarDateCommand,
        CalendarRepository,
    ],
    providers: [
        CalendarQuery,
        CalendarDateQuery,
        CalendarDateCommand,
        CalendarRepository,
    ],
})
export class CalendarLibsModule {}

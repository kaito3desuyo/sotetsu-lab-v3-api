import { Expose } from 'class-transformer';
import type { OperationMode } from '../../domain/calendar-kind.js';

export class SpecialTimetableDetailsDto {
    @Expose()
    id!: string;

    @Expose()
    serviceId!: string;

    @Expose()
    calendarName!: string;

    @Expose()
    startDate!: string;

    @Expose()
    endDate!: string | null;

    @Expose()
    parentCalendarIds!: string[];

    @Expose()
    operationMode!: OperationMode;

    @Expose()
    operatingDates!: string[];

    /** 結んだ運休日つきに属する列車の id */
    @Expose()
    replacedTripIds!: string[];
}

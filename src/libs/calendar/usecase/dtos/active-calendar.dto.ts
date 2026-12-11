import { Expose } from 'class-transformer';
import type {
    CalendarKind,
    OperationMode,
} from '../../domain/calendar-kind.js';
import { CalendarDetailsDto } from './calendar-details.dto.js';

export class ActiveCalendarDto extends CalendarDetailsDto {
    @Expose()
    kind!: CalendarKind;

    @Expose()
    parentCalendarIds!: string[];

    /** special 以外は null */
    @Expose()
    operationMode!: OperationMode | null;
}

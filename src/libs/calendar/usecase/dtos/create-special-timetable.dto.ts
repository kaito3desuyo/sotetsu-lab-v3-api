import { ArrayMinSize, IsArray, IsIn, IsString, IsUUID } from 'class-validator';
import { IsDateOnly } from '../../../../core/validators/date-validators.js';
import {
    OPERATION_MODES,
    type OperationMode,
} from '../../domain/calendar-kind.js';

export class CreateSpecialTimetableDto {
    @IsString()
    calendarName!: string;

    @IsArray()
    @ArrayMinSize(1)
    @IsUUID(undefined, { each: true })
    parentCalendarIds!: string[];

    @IsIn(OPERATION_MODES)
    operationMode!: OperationMode;

    @IsArray()
    @ArrayMinSize(1)
    @IsDateOnly({ each: true })
    operatingDates!: string[];
}

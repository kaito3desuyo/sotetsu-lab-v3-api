import {
    ArrayMinSize,
    IsArray,
    IsIn,
    IsOptional,
    IsString,
    IsUUID,
} from 'class-validator';
import { IsDateOnly } from '../../../../core/validators/date-validators.js';
import {
    OPERATION_MODES,
    type OperationMode,
} from '../../domain/calendar-kind.js';

export class UpdateSpecialTimetableDto {
    @IsOptional()
    @IsString()
    calendarName?: string;

    @IsOptional()
    @IsArray()
    @ArrayMinSize(1)
    @IsUUID(undefined, { each: true })
    parentCalendarIds?: string[];

    @IsOptional()
    @IsIn(OPERATION_MODES)
    operationMode?: OperationMode;

    @IsOptional()
    @IsArray()
    @ArrayMinSize(1)
    @IsDateOnly({ each: true })
    operatingDates?: string[];
}

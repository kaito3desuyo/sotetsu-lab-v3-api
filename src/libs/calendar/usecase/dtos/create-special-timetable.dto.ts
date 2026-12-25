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

export class CreateSpecialTimetableDto {
    /** 省ける。作れるのは臨時だけなので、special 以外は 422（省くと whitelist で黙って落ちるため、受けて断る） */
    @IsOptional()
    @IsIn(['special'])
    kind?: 'special';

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

import { Type } from 'class-transformer';
import {
    ArrayMaxSize,
    ArrayMinSize,
    IsArray,
    IsOptional,
    IsString,
    ValidateNested,
} from 'class-validator';
import { IsDateOnly } from '../../../../core/validators/date-validators.js';

export class AddCalendarDateItemDto {
    @IsDateOnly()
    date!: string;

    @IsOptional()
    @IsString()
    memo?: string;
}

export class AddCalendarDatesDto {
    /** 足す日付。1〜400 個 */
    @IsArray()
    @ArrayMinSize(1)
    @ArrayMaxSize(400)
    @ValidateNested({ each: true })
    @Type(() => AddCalendarDateItemDto)
    dates!: AddCalendarDateItemDto[];
}

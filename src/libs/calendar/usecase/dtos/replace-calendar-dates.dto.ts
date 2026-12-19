import { Type } from 'class-transformer';
import {
    ArrayMaxSize,
    IsArray,
    IsOptional,
    IsString,
    ValidateNested,
} from 'class-validator';
import { IsDateOnly } from '../../../../core/validators/date-validators.js';

export class ReplaceCalendarDateItemDto {
    @IsDateOnly()
    date!: string;

    /** 省くか null なら memo を空にする（一覧どおりに置き換えるため） */
    @IsOptional()
    @IsString()
    memo?: string | null;
}

export class ReplaceCalendarDatesDto {
    /** そのダイヤの日付の全部。0〜1000 個（臨時は 1 個以上を、サービスが検査する） */
    @IsArray()
    @ArrayMaxSize(1000)
    @ValidateNested({ each: true })
    @Type(() => ReplaceCalendarDateItemDto)
    dates!: ReplaceCalendarDateItemDto[];
}

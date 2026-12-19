import { ArrayMaxSize, ArrayMinSize, IsArray } from 'class-validator';
import { IsDateOnly } from '../../../../core/validators/date-validators.js';

export class RemoveCalendarDatesDto {
    /** 消す日付。1〜400 個 */
    @IsArray()
    @ArrayMinSize(1)
    @ArrayMaxSize(400)
    @IsDateOnly({ each: true })
    dates!: string[];
}

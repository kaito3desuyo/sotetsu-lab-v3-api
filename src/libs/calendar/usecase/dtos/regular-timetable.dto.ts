import { Expose } from 'class-transformer';
import type { DayPattern } from '../../domain/calendar-rule.js';
import { CalendarDetailsDto } from './calendar-details.dto.js';

/** 定期ダイヤの一覧の 1 行。曜日の形・運用と列車の数・運休日つきと臨時の子の id を足す */
export class RegularTimetableDto extends CalendarDetailsDto {
    @Expose()
    dayPattern!: DayPattern;

    @Expose()
    operationCount!: number;

    @Expose()
    tripCount!: number;

    @Expose()
    childCalendarIds!: string[];
}

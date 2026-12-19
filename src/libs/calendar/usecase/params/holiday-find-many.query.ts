import {
    IsDateOnly,
    IsPeriodWithin,
} from '../../../../core/validators/date-validators.js';

/** 祝日の一覧で読める期間（両端を含む日数）。3 年 */
export const HOLIDAY_PERIOD_MAX_DAYS = 1096;

/** `GET /v3/calendars/holidays` の `from`・`to`。どちらも必須・`YYYY-MM-DD`・3 年まで */
export class HolidayFindManyQuery {
    @IsDateOnly()
    from!: string;

    @IsDateOnly()
    @IsPeriodWithin('from', HOLIDAY_PERIOD_MAX_DAYS)
    to!: string;
}

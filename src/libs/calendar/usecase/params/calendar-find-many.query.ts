import { IsIn, IsOptional, IsUUID } from 'class-validator';

/** `GET /v3/calendars` の `kind`。今は臨時（special）だけ受ける */
export class CalendarFindManyQuery {
    @IsOptional()
    @IsIn(['special'])
    kind?: 'special';

    /** kind=special のときだけ効く */
    @IsOptional()
    @IsUUID()
    parentCalendarId?: string;
}

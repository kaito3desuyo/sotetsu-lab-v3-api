import { IsIn, IsOptional, IsUUID } from 'class-validator';

/** `GET /v3/calendars` の `kind`。臨時（special）と定期（regular）を受ける */
export class CalendarFindManyQuery {
    @IsOptional()
    @IsIn(['special', 'regular'])
    kind?: 'special' | 'regular';

    /** kind=special のときだけ効く（regular では見ない） */
    @IsOptional()
    @IsUUID()
    parentCalendarId?: string;
}

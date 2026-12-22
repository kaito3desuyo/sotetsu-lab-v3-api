import { Type } from 'class-transformer';
import { IsIn, IsUUID } from 'class-validator';

export class TripSummaryFindManyQuery {
    @IsUUID()
    calendarId!: string;

    @Type(() => Number)
    @IsIn([0, 1])
    tripDirection!: number;
}

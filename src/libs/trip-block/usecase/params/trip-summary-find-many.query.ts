import { Type } from 'class-transformer';
import { IsIn, IsOptional, IsUUID } from 'class-validator';

export class TripSummaryFindManyQuery {
    @IsUUID()
    calendarId!: string;

    @Type(() => Number)
    @IsIn([0, 1])
    tripDirection!: number;

    /** 停車駅で絞る（通過は含めない） */
    @IsOptional()
    @IsUUID()
    stationId?: string;
}

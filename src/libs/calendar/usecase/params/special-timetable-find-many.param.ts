import { IsOptional, IsUUID } from 'class-validator';

export class SpecialTimetableFindManyParam {
    @IsOptional()
    @IsUUID()
    parentCalendarId?: string;
}

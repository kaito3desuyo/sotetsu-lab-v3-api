import { IsUUID } from 'class-validator';

export class SpecialTimetableIdParam {
    @IsUUID()
    id!: string;
}

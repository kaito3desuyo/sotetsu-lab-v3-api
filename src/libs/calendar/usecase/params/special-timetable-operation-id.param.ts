import { IsUUID } from 'class-validator';

export class SpecialTimetableOperationIdParam {
    @IsUUID()
    id!: string;

    @IsUUID()
    operationId!: string;
}

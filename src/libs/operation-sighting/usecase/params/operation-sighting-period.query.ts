import { IsOptional, IsUUID } from 'class-validator';

/** 期間の目撃の `?operationId=`。運用の id（uuid）で絞る */
export class OperationSightingPeriodQuery {
    @IsOptional()
    @IsUUID()
    operationId?: string;
}

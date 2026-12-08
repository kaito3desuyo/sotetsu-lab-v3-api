import { IsNotEmpty, IsOptional, IsString } from 'class-validator';

/** 期間の目撃の `?operationNumber=`。運用番号（70 など）で絞る */
export class OperationSightingPeriodQuery {
    @IsOptional()
    @IsString()
    @IsNotEmpty()
    operationNumber?: string;
}

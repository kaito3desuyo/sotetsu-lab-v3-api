import { IsOptional, IsUUID } from 'class-validator';
import { IsDateOnly } from '../../../../core/validators/date-validators.js';

/**
 * `GET /v3/operations/:id/trips` の query。
 * `?asSpecial=` はこの臨時ダイヤの日の運用を返す。`?date=YYYY-MM-DD` はその日に当たる臨時から日の決まりを選ぶ。
 * 両方は付けられない（422）。
 */
export class OperationTripsQuery {
    @IsOptional()
    @IsUUID()
    asSpecial?: string;

    @IsOptional()
    @IsDateOnly()
    date?: string;
}

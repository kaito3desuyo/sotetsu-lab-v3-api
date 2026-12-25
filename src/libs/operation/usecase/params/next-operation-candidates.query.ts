import { IsOptional, IsString, IsUUID } from 'class-validator';
import { OperationCalendarQuery } from './operation-calendar.query.js';

/** 「次の運用」の候補のクエリ。`stationId` で始まり、`afterSeconds` 以降の区間 */
export class NextOperationCandidatesQuery extends OperationCalendarQuery {
    @IsOptional()
    @IsString()
    stationId?: string;

    @IsOptional()
    @IsString()
    afterSeconds?: string;

    /** この臨時ダイヤの日の候補を返す。calendarId は S の親（またはS）。省くと定期の日の候補 */
    @IsOptional()
    @IsUUID()
    asSpecial?: string;
}

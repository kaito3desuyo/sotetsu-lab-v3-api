import { IsOptional, IsUUID } from 'class-validator';

/** `?asSpecial=`。この臨時ダイヤの日の運用を返す */
export class AsSpecialQuery {
    @IsOptional()
    @IsUUID()
    asSpecial?: string;
}

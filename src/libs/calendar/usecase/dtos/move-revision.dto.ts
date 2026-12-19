import { IsDateOnly } from '../../../../core/validators/date-validators.js';

export class MoveRevisionDto {
    /** 動かした先の、新しい組の始まりの日 */
    @IsDateOnly()
    startDate!: string;
}

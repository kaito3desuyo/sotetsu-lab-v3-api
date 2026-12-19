import { IsBoolean } from 'class-validator';
import { IsDateOnly } from '../../../../core/validators/date-validators.js';

export class CreateRevisionDto {
    /** 新しい組の始まりの日 */
    @IsDateOnly()
    startDate!: string;

    /** 今の組の運用を、同じ番号で新しい組へ写す */
    @IsBoolean()
    copyOperations!: boolean;

    /** 今の組の祝日（calendar_dates）を、改正の日以後の分だけ新しい組へ写す */
    @IsBoolean()
    copyHolidays!: boolean;
}

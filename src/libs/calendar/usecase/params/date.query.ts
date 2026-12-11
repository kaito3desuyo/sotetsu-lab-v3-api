import { IsDateOnly } from '../../../../core/validators/date-validators.js';

/** `/active?date=`。`YYYY-MM-DD` */
export class DateQuery {
    @IsDateOnly()
    date!: string;
}

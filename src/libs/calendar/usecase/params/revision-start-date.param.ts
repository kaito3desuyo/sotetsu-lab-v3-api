import { IsDateOnly } from '../../../../core/validators/date-validators.js';

/** `/revisions/:startDate`。`YYYY-MM-DD`（新しい組の始まりの日） */
export class RevisionStartDateParam {
    @IsDateOnly()
    startDate!: string;
}

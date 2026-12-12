import {
    IsUUID,
    Validate,
    ValidateIf,
    ValidationArguments,
    ValidatorConstraint,
    type ValidatorConstraintInterface,
} from 'class-validator';
import { IsDateOnly } from '../../../../core/validators/date-validators.js';

/** calendarId と date を同時には受け取らない */
@ValidatorConstraint({ name: 'notWithDate', async: false })
class NotWithDateConstraint implements ValidatorConstraintInterface {
    validate(_value: unknown, args: ValidationArguments): boolean {
        return (args.object as OperationItineraryLinksQuery).date === undefined;
    }

    defaultMessage(): string {
        return 'calendarId と date はどちらか一方だけを指定する';
    }
}

/** カレンダーまたは日付で絞るクエリ（`?calendarId=…` か `?date=YYYY-MM-DD` のどちらか 1 つ） */
export class OperationItineraryLinksQuery {
    /** date が無いときは必須。あるときは同時に指定できない */
    @ValidateIf(
        (o: OperationItineraryLinksQuery) =>
            o.date === undefined || o.calendarId !== undefined,
    )
    @Validate(NotWithDateConstraint)
    @IsUUID()
    calendarId?: string;

    @ValidateIf((o: OperationItineraryLinksQuery) => o.date !== undefined)
    @IsDateOnly()
    date?: string;
}

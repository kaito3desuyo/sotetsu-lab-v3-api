import type { Nested } from '../../../../core/types/nested.js';
import { Type } from 'class-transformer';
import {
    ArrayNotEmpty,
    ArrayUnique,
    IsArray,
    IsUUID,
    ValidateIf,
    ValidateNested,
} from 'class-validator';

export class CopyToRevisionTripDto {
    @IsUUID()
    tripId!: string;

    /** null なら運用なし。省略は 422（undefined は null と区別して検める） */
    @ValidateIf((o: CopyToRevisionTripDto) => o.operationId !== null)
    @IsUUID()
    operationId!: string | null;
}

export class CopyToRevisionDto {
    @IsUUID()
    calendarId!: string;

    @IsArray()
    @ArrayNotEmpty()
    @ArrayUnique((trip: CopyToRevisionTripDto) => trip.tripId)
    @ValidateNested({ each: true })
    @Type(() => CopyToRevisionTripDto)
    trips!: Nested<CopyToRevisionTripDto[]>;
}

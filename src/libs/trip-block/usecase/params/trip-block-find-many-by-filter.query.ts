import { Transform, Type } from 'class-transformer';
import {
    ArrayMaxSize,
    ArrayMinSize,
    IsArray,
    IsBoolean,
    IsInt,
    IsOptional,
    IsUUID,
    Validate,
    ValidateIf,
    ValidationArguments,
    ValidatorConstraint,
    type ValidatorConstraintInterface,
} from 'class-validator';

/** calendarId と calendarIds を同時には受け取らない */
@ValidatorConstraint({ name: 'notWithCalendarIds', async: false })
class NotWithCalendarIdsConstraint implements ValidatorConstraintInterface {
    validate(_value: unknown, args: ValidationArguments): boolean {
        return (
            (args.object as TripBlockFindManyByFilterQuery).calendarIds ===
            undefined
        );
    }

    defaultMessage(): string {
        return 'calendarId と calendarIds はどちらか一方だけを指定する';
    }
}

export class TripBlockFindManyByFilterQuery {
    /**
     * 「calendarId か calendarIds のどちらか 1 つ」の決まりは、ここと calendarIds の ValidateIf で一か所にまとめている。
     * calendarIds が無いときは必須（ValidateIf を通して IsUUID で検める）。
     * calendarIds があって calendarId も渡されたときは、ValidateIf を通して NotWithCalendarIdsConstraint で落とす（UUID でなくても同じ）
     */
    @ValidateIf(
        (o: TripBlockFindManyByFilterQuery) =>
            o.calendarIds === undefined || o.calendarId !== undefined,
    )
    @Validate(NotWithCalendarIdsConstraint)
    @IsUUID()
    calendarId?: string;

    /** `a,b,c` のカンマ区切り（繰り返し指定の配列も可）。1〜20 個の UUID */
    @ValidateIf(
        (o: TripBlockFindManyByFilterQuery) => o.calendarIds !== undefined,
    )
    @Transform(({ value }: { value: unknown }) => {
        if (value === undefined || value === null) return undefined;
        const items = Array.isArray(value) ? value : [value];
        return items.flatMap((item) =>
            typeof item === 'string'
                ? item
                      .split(',')
                      .map((x) => x.trim())
                      .filter((x) => x !== '')
                : [item],
        );
    })
    @IsArray()
    @ArrayMinSize(1)
    @ArrayMaxSize(20)
    @IsUUID('all', { each: true })
    calendarIds?: string[];

    /** calendarId のときだけ、臨時の子も束ねる。`'true'` のときだけ true */
    @IsOptional()
    @Transform(
        ({ value }: { value: unknown }) => value === 'true' || value === true,
    )
    @IsBoolean()
    includeSpecials?: boolean;

    @Type(() => Number)
    @IsInt()
    tripDirection!: number;

    /**
     * 結合する関連の道筋 `include=trips.times,trips.tripClass`（docs/adr/0010-v3-include-and-fields.md）。
     * 形の検め（文字列または文字列の配列）と中身の検め（木）は、サービスの parseSelection で行い、崩れていれば 400 を返す。
     * ここでは検めない（ValidationPipe の 422 にしない）が、whitelist で落とされないよう装飾は残す。
     */
    @IsOptional()
    include?: unknown;

    /**
     * 返す項目の選択 `fields[資源]=項目,項目`（docs/adr/0010-v3-include-and-fields.md）。
     * 形と中身の検めは include と同じくサービスの parseSelection で行い、崩れていれば 400 を返す。
     */
    @IsOptional()
    fields?: unknown;
}

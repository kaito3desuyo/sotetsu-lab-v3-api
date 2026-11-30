import type { Nested } from '../../../../core/types/nested.js';
import { Type } from 'class-transformer';
import {
    ArrayMaxSize,
    IsArray,
    IsDateString,
    IsIn,
    IsOptional,
    IsString,
    IsUUID,
    Matches,
    MaxLength,
    ValidateNested,
} from 'class-validator';
import { MODIFICATION_KINDS } from '../../domain/formation-modifications.domain.js';
import type { ModificationKind } from '../../domain/formation-modifications.domain.js';

export class ReplaceFormationModificationRecordDto {
    @IsUUID()
    vehicleId!: string;

    @IsOptional()
    @IsDateString({ strict: true })
    @Matches(/^\d{4}-\d{2}-\d{2}$/)
    modifiedOn?: string | null;

    @IsIn(MODIFICATION_KINDS)
    kind!: ModificationKind;

    @IsOptional()
    @IsString()
    @MaxLength(64)
    value?: string | null;

    @IsOptional()
    @IsString()
    @MaxLength(500)
    description?: string | null;
}

/** 編成の行の車両の改造の記録を、全部置き換える */
export class ReplaceFormationModificationsDto {
    @IsArray()
    @ArrayMaxSize(500)
    @ValidateNested({ each: true })
    @Type(() => ReplaceFormationModificationRecordDto)
    records!: Nested<ReplaceFormationModificationRecordDto[]>;
}

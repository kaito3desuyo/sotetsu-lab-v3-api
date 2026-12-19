import {
    ArrayMaxSize,
    ArrayUnique,
    IsArray,
    IsNotEmpty,
    IsString,
    Matches,
    MaxLength,
} from 'class-validator';

export class ReplaceOperationsDto {
    /** そのダイヤの運用番号の全部。0〜500 個。重ならない。空白を含まない 10 文字まで */
    @IsArray()
    @ArrayMaxSize(500)
    @ArrayUnique()
    @IsString({ each: true })
    @IsNotEmpty({ each: true })
    @Matches(/^\S+$/, { each: true })
    @MaxLength(10, { each: true })
    operationNumbers!: string[];
}

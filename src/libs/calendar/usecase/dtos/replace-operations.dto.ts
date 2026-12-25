import {
    ArrayMaxSize,
    ArrayUnique,
    IsArray,
    IsNotEmpty,
    IsOptional,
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

    /**
     * client が読んだときの、そのダイヤの運用番号の全部。送れば、今の番号と違うとき 409 で断る。
     * 読んでから送るまでに別の人が足した運用を消さないため（ADR-0033）。省けば確かめない
     */
    @IsOptional()
    @IsArray()
    @ArrayMaxSize(500)
    @IsString({ each: true })
    @IsNotEmpty({ each: true })
    @Matches(/^\S+$/, { each: true })
    @MaxLength(10, { each: true })
    expectedOperationNumbers?: string[];
}

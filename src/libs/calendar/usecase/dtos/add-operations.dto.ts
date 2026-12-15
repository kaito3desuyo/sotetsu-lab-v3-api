import {
    ArrayMaxSize,
    ArrayMinSize,
    IsArray,
    IsNotEmpty,
    IsString,
    Matches,
    MaxLength,
} from 'class-validator';

export class AddOperationsDto {
    /** 足す運用番号。1〜50 個。空白を含まない 10 文字まで */
    @IsArray()
    @ArrayMinSize(1)
    @ArrayMaxSize(50)
    @IsString({ each: true })
    @IsNotEmpty({ each: true })
    @Matches(/^\S+$/, { each: true })
    @MaxLength(10, { each: true })
    operationNumbers!: string[];
}

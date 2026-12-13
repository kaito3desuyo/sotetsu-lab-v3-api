import {
    ArrayMaxSize,
    ArrayMinSize,
    IsArray,
    IsNotEmpty,
    IsString,
} from 'class-validator';

export class AddOperationsDto {
    /** 足す運用番号。1〜50 個 */
    @IsArray()
    @ArrayMinSize(1)
    @ArrayMaxSize(50)
    @IsString({ each: true })
    @IsNotEmpty({ each: true })
    operationNumbers!: string[];
}

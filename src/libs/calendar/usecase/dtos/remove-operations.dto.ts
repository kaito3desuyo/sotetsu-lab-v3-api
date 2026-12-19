import {
    ArrayMaxSize,
    ArrayMinSize,
    ArrayUnique,
    IsArray,
    IsUUID,
} from 'class-validator';

export class RemoveOperationsDto {
    /** 消す運用の id。1〜200 個。重ならない */
    @IsArray()
    @ArrayMinSize(1)
    @ArrayMaxSize(200)
    @ArrayUnique()
    @IsUUID(undefined, { each: true })
    operationIds!: string[];
}

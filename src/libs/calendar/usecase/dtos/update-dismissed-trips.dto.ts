import { ArrayMaxSize, IsArray, IsUUID } from 'class-validator';

export class UpdateDismissedTripsDto {
    /** 対象外にする、前のダイヤの列車。空を許す。200 個まで */
    @IsArray()
    @ArrayMaxSize(200)
    @IsUUID(undefined, { each: true })
    add!: string[];

    /** 対象外を戻す列車。空を許す。200 個まで */
    @IsArray()
    @ArrayMaxSize(200)
    @IsUUID(undefined, { each: true })
    remove!: string[];
}

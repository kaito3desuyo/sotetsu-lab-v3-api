import { IsArray, IsUUID } from 'class-validator';

export class ReplacedTripsDto {
    /** 空を許す（置き換えをすべて外す） */
    @IsArray()
    @IsUUID(undefined, { each: true })
    tripIds!: string[];
}

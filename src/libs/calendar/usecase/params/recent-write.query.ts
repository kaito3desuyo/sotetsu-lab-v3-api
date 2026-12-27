import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayNotEmpty, IsUUID } from 'class-validator';

/** `calendarIds=<id>,<id>`。上限は、CloudFront が 1 つの応答で受けるタグの数（50）に合わせる */
export class RecentWriteQuery {
    @Transform(({ value }: { value: unknown }) =>
        typeof value === 'string' ? value.split(',') : value,
    )
    @ArrayNotEmpty()
    @ArrayMaxSize(50)
    @IsUUID(undefined, { each: true })
    calendarIds!: string[];
}

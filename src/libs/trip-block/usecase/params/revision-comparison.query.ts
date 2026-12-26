import { Transform } from 'class-transformer';
import { IsIn, IsUUID } from 'class-validator';

export class RevisionComparisonQuery {
    @IsUUID()
    calendarId!: string;

    // Number('') や Number(' ') は 0 になり、向きとして通ってしまう。'0' と '1' だけを数にする
    @Transform(({ value }: { value: unknown }) =>
        value === '0' ? 0 : value === '1' ? 1 : value,
    )
    @IsIn([0, 1])
    tripDirection!: number;
}

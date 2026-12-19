import { Expose } from 'class-transformer';

export class RevisionCreatedDto {
    @Expose()
    calendarId!: string;

    @Expose()
    calendarName!: string;

    @Expose()
    dayPattern!: string;

    @Expose()
    startDate!: string;

    @Expose()
    endDate!: string | null;

    @Expose()
    operationCount!: number;
}

export class RevisionEndedDto {
    @Expose()
    calendarId!: string;

    @Expose()
    calendarName!: string;

    @Expose()
    endDate!: string;
}

export class RevisionResultDto {
    /** 新しい組（平日・土休日の順） */
    @Expose()
    created!: RevisionCreatedDto[];

    /** 終わりの日を動かした前の組（平日・土休日の順） */
    @Expose()
    ended!: RevisionEndedDto[];

    /** 写した祝日の日（昇順） */
    @Expose()
    copiedHolidayDates!: string[];
}

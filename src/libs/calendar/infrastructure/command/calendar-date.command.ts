import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { CalendarDateDtoBuilder } from '../builders/calendar-date.dto.builder.js';
import { CalendarDateModel } from '../models/calendar-date.model.js';
import { CalendarDateDetailsDto } from '../../usecase/dtos/calendar-date-details.dto.js';

@Injectable()
export class CalendarDateCommand {
    /** 呼び出し側のトランザクションの中で、id で 1 行読む */
    async findRowById(
        manager: EntityManager,
        id: string,
    ): Promise<CalendarDateDetailsDto | null> {
        const model = await manager
            .createQueryBuilder(CalendarDateModel, 'cd')
            .where('cd.id = :id', { id })
            .getOne();
        return model ? CalendarDateDtoBuilder.buildFromModel(model) : null;
    }

    /** 呼び出し側のトランザクションの中で、カレンダーと日付で 1 行読む */
    async findRowByKey(
        manager: EntityManager,
        key: { calendarId: string; date: string },
    ): Promise<CalendarDateDetailsDto | null> {
        const model = await manager
            .createQueryBuilder(CalendarDateModel, 'cd')
            .where('cd.calendarId = :calendarId', {
                calendarId: key.calendarId,
            })
            .andWhere('cd.date = :date', { date: key.date })
            .getOne();
        return model ? CalendarDateDtoBuilder.buildFromModel(model) : null;
    }

    /** 呼び出し側のトランザクションの中で、カレンダーと日付の組で読む（日付の昇順） */
    async findRowsByKeys(
        manager: EntityManager,
        calendarId: string,
        dates: string[],
    ): Promise<CalendarDateDetailsDto[]> {
        if (dates.length === 0) {
            return [];
        }
        const models = await manager
            .createQueryBuilder(CalendarDateModel, 'cd')
            .where('cd.calendarId = :calendarId', { calendarId })
            .andWhere('cd.date IN (:...dates)', { dates })
            .orderBy('cd.date', 'ASC')
            .getMany();
        return models.map((m) => CalendarDateDtoBuilder.buildFromModel(m));
    }

    /** 呼び出し側のトランザクションの中で、そのカレンダーの行を全部読む（日付の昇順） */
    async findRowsByCalendarId(
        manager: EntityManager,
        calendarId: string,
    ): Promise<CalendarDateDetailsDto[]> {
        const models = await manager
            .createQueryBuilder(CalendarDateModel, 'cd')
            .where('cd.calendarId = :calendarId', { calendarId })
            .orderBy('cd.date', 'ASC')
            .getMany();
        return models.map((m) => CalendarDateDtoBuilder.buildFromModel(m));
    }

    /** 呼び出し側のトランザクションの中で、メモだけを書く */
    async setMemo(
        manager: EntityManager,
        key: { calendarId: string; date: string },
        memo: string,
    ): Promise<void> {
        await manager
            .createQueryBuilder()
            .update(CalendarDateModel)
            .set({ memo })
            .where('calendar_id = :calendarId', { calendarId: key.calendarId })
            .andWhere('date = :date', { date: key.date })
            .execute();
    }

    /**
     * 呼び出し側のトランザクションの中で、メモをまとめて書く。
     * memo の値ごとに 1 本の UPDATE（祝日のメモは同じ値が多いので、行ごとに往復しない）
     */
    async setMemos(
        manager: EntityManager,
        calendarId: string,
        items: { date: string; memo: string | null }[],
    ): Promise<void> {
        const byMemo = new Map<string | null, string[]>();
        for (const { date, memo } of items) {
            const dates = byMemo.get(memo) ?? [];
            dates.push(date);
            byMemo.set(memo, dates);
        }
        for (const [memo, dates] of byMemo) {
            await manager
                .createQueryBuilder()
                .update(CalendarDateModel)
                .set({ memo })
                .where('calendar_id = :calendarId', { calendarId })
                .andWhere('date IN (:...dates)', { dates })
                .execute();
        }
    }

    /** 元のカレンダーの行を 1 本で読み、memo がある日の分を写し先に書く */
    async copyMemos(
        manager: EntityManager,
        input: {
            fromCalendarId: string;
            toCalendarId: string;
            dates: string[];
        },
    ): Promise<void> {
        if (input.dates.length === 0) {
            return;
        }
        const rows = await manager
            .createQueryBuilder(CalendarDateModel, 'cd')
            .where('cd.calendarId = :calendarId', {
                calendarId: input.fromCalendarId,
            })
            .andWhere('cd.date IN (:...dates)', { dates: input.dates })
            .andWhere('cd.memo IS NOT NULL')
            .getMany();
        await this.setMemos(
            manager,
            input.toCalendarId,
            rows.flatMap((r) =>
                r.memo === null ? [] : [{ date: r.date, memo: r.memo }],
            ),
        );
    }
}

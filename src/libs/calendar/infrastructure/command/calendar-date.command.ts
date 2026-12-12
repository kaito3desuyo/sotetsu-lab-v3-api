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
}

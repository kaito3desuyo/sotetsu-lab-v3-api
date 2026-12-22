import { Injectable } from '@nestjs/common';
import { UseCaseError } from '../../../core/classes/custom-error.js';
import type { SpecialDaySource } from '../domain/special-day.js';
import { CalendarQuery } from '../infrastructure/queries/calendar.query.js';

/** 臨時ダイヤ S の日の運用を決める材料を読む。 */
@Injectable()
export class SpecialDayReader {
    constructor(private readonly calendarQuery: CalendarQuery) {}

    /** S が無い、または臨時でなければ UseCaseError */
    async load(specialId: string): Promise<SpecialDaySource> {
        const source = await this.calendarQuery.findOneSpecialDaySource({
            id: specialId,
        });
        if (!source || source.kind !== 'special') {
            throw new UseCaseError('臨時ダイヤが見つかりません', {
                calendarId: specialId,
            });
        }
        return source;
    }
}

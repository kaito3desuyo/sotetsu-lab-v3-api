import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { UseCaseError } from '../../../core/classes/custom-error.js';
import { CalendarQuery } from '../infrastructure/queries/calendar.query.js';

export interface RevisionScope {
    /** 新しいダイヤと、その運休日つきの子 */
    calendarIds: string[];
    previous: {
        calendarId: string;
        startDate: string;
        calendarIds: string[];
    } | null;
}

/** 改正の前後で比べるダイヤの範囲を決める。臨時ダイヤは含めない。 */
@Injectable()
export class RevisionScopeReader {
    constructor(private readonly calendarQuery: CalendarQuery) {}

    /** トランザクションの中では接続が 1 本なので、読み取りは 1 つずつ同じ manager で流す */
    async read(
        calendarId: string,
        manager?: EntityManager,
    ): Promise<RevisionScope> {
        const regulars =
            await this.calendarQuery.findRegularsForRevision(manager);
        const target = regulars.find((r) => r.id === calendarId);
        if (!target || target.dayPattern === 'other') {
            throw new UseCaseError(
                '平日か土休日の定期ダイヤではないので、前のダイヤと比べられません',
                { calendarId },
            );
        }

        const calendarIds = await this.#withChildren(target.id, manager);

        let previous: (typeof regulars)[number] | undefined;
        const targetStart = target.startDate;
        if (targetStart !== null) {
            for (const r of regulars) {
                if (
                    r.dayPattern !== target.dayPattern ||
                    r.startDate === null ||
                    r.startDate >= targetStart
                ) {
                    continue;
                }
                if (
                    !previous ||
                    r.startDate > (previous.startDate as string) ||
                    (r.startDate === previous.startDate && r.id < previous.id)
                ) {
                    previous = r;
                }
            }
        }
        if (!previous) {
            return { calendarIds, previous: null };
        }

        return {
            calendarIds,
            previous: {
                calendarId: previous.id,
                startDate: previous.startDate as string,
                calendarIds: await this.#withChildren(previous.id, manager),
            },
        };
    }

    async #withChildren(
        id: string,
        manager?: EntityManager,
    ): Promise<string[]> {
        const children = await this.calendarQuery.findChildCalendarIds(
            { parentCalendarId: id, kinds: ['cancellable'] },
            manager,
        );
        return [id, ...children];
    }
}

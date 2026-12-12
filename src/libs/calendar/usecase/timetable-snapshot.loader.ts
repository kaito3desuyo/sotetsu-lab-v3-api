import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { TripCalendarCommand } from '../../trip/infrastructure/commands/trip-calendar.command.js';
import {
    CancellableCalendar,
    RegularCalendar,
    SpecialCalendar,
} from '../domain/calendar.domain.js';
import type { TimetableSnapshot } from '../domain/timetable-policy.domain.js';
import { CalendarRepository } from '../infrastructure/repositories/calendar.repository.js';

/**
 * TimetablePolicy に渡すスナップショットを読む。
 * 順番は、関わる定期を FOR UPDATE で押さえる → 子・関わる日の臨時・運用番号・列車を読む。
 * 呼び出し側のトランザクションの manager で動く。
 */
@Injectable()
export class TimetableSnapshotLoader {
    constructor(
        private readonly calendarRepository: CalendarRepository,
        private readonly tripCalendarCommand: TripCalendarCommand,
    ) {}

    async load(
        manager: EntityManager,
        regularIds: string[],
        options: { tripIds?: string[]; dates?: string[] } = {},
    ): Promise<TimetableSnapshot> {
        const ids = [...new Set(regularIds)].sort();
        const locked = await this.calendarRepository.findManyByIds(
            manager,
            ids,
            { lock: true },
        );
        const regulars = locked.filter(
            (c): c is RegularCalendar => c instanceof RegularCalendar,
        );

        const specials = new Map<string, SpecialCalendar>();
        const cancellables = new Map<string, CancellableCalendar>();
        for (const regular of regulars) {
            const children = await this.calendarRepository.findChildren(
                manager,
                regular.id.value,
            );
            for (const s of children.specials) specials.set(s.id.value, s);
            for (const c of children.cancellables) {
                cancellables.set(c.id.value, c);
            }
        }

        const dates = new Set(options.dates ?? []);
        for (const s of specials.values()) {
            for (const d of s.props.operatingDates) dates.add(d);
        }
        const active = await this.calendarRepository.findSpecialsActiveOn(
            manager,
            [...dates],
        );
        for (const s of active) {
            if (!specials.has(s.id.value)) specials.set(s.id.value, s);
        }

        const operationNumbers =
            await this.calendarRepository.findOperationNumbers(manager, [
                ...specials.keys(),
            ]);

        // 運休日つきの列車は全部入れる（欠けると、使われていないと見て消してしまう）
        const tripCalendarIds = new Map<string, string>();
        const byCalendar =
            await this.tripCalendarCommand.findTripIdsByCalendarIds(manager, [
                ...cancellables.keys(),
            ]);
        for (const [calendarId, tripIds] of byCalendar) {
            for (const tripId of tripIds)
                tripCalendarIds.set(tripId, calendarId);
        }
        const requested = await this.tripCalendarCommand.findCalendarIds(
            manager,
            options.tripIds ?? [],
        );
        for (const [tripId, calendarId] of requested) {
            tripCalendarIds.set(tripId, calendarId);
        }

        return {
            regulars,
            specials: [...specials.values()],
            cancellables: [...cancellables.values()],
            operationNumbers,
            tripCalendarIds,
        };
    }
}

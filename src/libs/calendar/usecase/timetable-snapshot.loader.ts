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
 * 順番は、子のほかの親を集める → 関わる定期の全部を id の昇順で FOR UPDATE → 子を読み直す →
 * 関わる日の臨時・その親の定期・運用番号・列車を読む。書き込みの直列化のロックは呼び出し側が先に取る。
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
        // 1. 指定された定期の子の、ほかの親を（ロックなしで）集める
        const wanted = new Set(regularIds);
        for (const id of [...wanted]) {
            const children = await this.calendarRepository.findChildren(
                manager,
                id,
            );
            for (const s of children.specials) {
                for (const p of s.props.parentIds) wanted.add(p);
            }
        }
        // 2. 全部を id の昇順で FOR UPDATE
        const locked = await this.calendarRepository.findManyByIds(
            manager,
            [...wanted].sort(),
            { lock: true },
        );
        const regularMap = new Map<string, RegularCalendar>();
        for (const c of locked) {
            if (c instanceof RegularCalendar) regularMap.set(c.id.value, c);
        }

        // 3. ロックのあとで子を読み直す
        const specials = new Map<string, SpecialCalendar>();
        const cancellables = new Map<string, CancellableCalendar>();
        for (const regular of regularMap.values()) {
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

        // 4. 読んだ臨時の親の定期を、まだなら足す（検査が親の全部を見られるように）
        const missing = new Set<string>();
        for (const s of specials.values()) {
            for (const p of s.props.parentIds) {
                if (!regularMap.has(p)) missing.add(p);
            }
        }
        if (missing.size > 0) {
            const more = await this.calendarRepository.findManyByIds(
                manager,
                [...missing].sort(),
                { lock: true },
            );
            for (const c of more) {
                if (c instanceof RegularCalendar) regularMap.set(c.id.value, c);
            }
        }
        const regulars = [...regularMap.values()];

        // 臨時に加えて親の定期の運用番号も読む（TimetablePolicy が親と同じ番号を断るのに使う。
        // 無いと、検査が黙って通ってしまう）
        const operationNumbers =
            await this.calendarRepository.findOperationNumbers(manager, [
                ...specials.keys(),
                ...regularMap.keys(),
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

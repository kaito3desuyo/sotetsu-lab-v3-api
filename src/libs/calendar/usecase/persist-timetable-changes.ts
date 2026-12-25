import type { EntityManager } from 'typeorm';
import type { TripCalendarCommand } from '../../trip/infrastructure/commands/trip-calendar.command.js';
import {
    CancellableCalendar,
    type Calendar,
} from '../domain/calendar.domain.js';
import type { TimetableChanges } from '../domain/timetable-policy.domain.js';
import type { CalendarRepository } from '../infrastructure/repositories/calendar.repository.js';

const rank = (c: Calendar): number =>
    c instanceof CancellableCalendar ? 1 : 0;

/**
 * TimetablePolicy が返した変更を書く。保存 → 列車の付け替え → 削除の順。
 * 作った運休日つきを先に保存しないと列車を付け替えられず、
 * 列車を付け替えてからでないと運休日つきを消せない。
 * 臨時は運休日つきから参照されるので、保存は臨時を先に、削除は運休日つきを先に。
 */
export async function persistTimetableChanges(
    manager: EntityManager,
    deps: {
        calendarRepository: CalendarRepository;
        tripCalendarCommand: TripCalendarCommand;
    },
    changes: TimetableChanges,
): Promise<void> {
    const saved = [...changes.saved].sort((a, b) => rank(a) - rank(b));
    for (const calendar of saved) {
        await deps.calendarRepository.save(manager, calendar);
    }
    await deps.tripCalendarCommand.moveTrips(manager, changes.tripMoves);
    const deleted = [...changes.deleted].sort((a, b) => rank(b) - rank(a));
    for (const calendar of deleted) {
        await deps.calendarRepository.delete(manager, calendar);
    }
}

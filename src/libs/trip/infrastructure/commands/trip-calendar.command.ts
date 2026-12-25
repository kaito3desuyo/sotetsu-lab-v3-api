import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { TripModel } from '../models/trip.model.js';

/**
 * `trips.calendar_id` だけを読み・直す細い口。
 * どのメソッドも呼び出し側のトランザクションの manager で動く。
 */
@Injectable()
export class TripCalendarCommand {
    /** 列車 id → calendarId（calendarId が null の列車は入れない） */
    async findCalendarIds(
        manager: EntityManager,
        tripIds: string[],
    ): Promise<Map<string, string>> {
        const result = new Map<string, string>();
        if (tripIds.length === 0) {
            return result;
        }
        const rows = await manager
            .createQueryBuilder(TripModel, 't')
            .select('t.id', 'id')
            .addSelect('t.calendarId', 'calendarId')
            .where('t.id IN (:...tripIds)', { tripIds })
            .getRawMany<{ id: string; calendarId: string | null }>();
        for (const row of rows) {
            if (row.calendarId) {
                result.set(row.id, row.calendarId);
            }
        }
        return result;
    }

    /** calendarId → 列車 id の並び */
    async findTripIdsByCalendarIds(
        manager: EntityManager,
        calendarIds: string[],
    ): Promise<Map<string, string[]>> {
        const result = new Map<string, string[]>();
        if (calendarIds.length === 0) {
            return result;
        }
        const rows = await manager
            .createQueryBuilder(TripModel, 't')
            .select('t.id', 'id')
            .addSelect('t.calendarId', 'calendarId')
            .where('t.calendarId IN (:...calendarIds)', { calendarIds })
            .getRawMany<{ id: string; calendarId: string }>();
        for (const row of rows) {
            const list = result.get(row.calendarId) ?? [];
            list.push(row.id);
            result.set(row.calendarId, list);
        }
        return result;
    }

    async moveTrips(
        manager: EntityManager,
        moves: { tripId: string; calendarId: string }[],
    ): Promise<void> {
        for (const move of moves) {
            await manager
                .createQueryBuilder()
                .update(TripModel)
                .set({ calendarId: move.calendarId })
                .where('id = :tripId', { tripId: move.tripId })
                .execute();
        }
    }
}

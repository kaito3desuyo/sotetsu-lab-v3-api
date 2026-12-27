import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { RevisionDismissedTripModel } from '../models/revision-dismissed-trip.model.js';

@Injectable()
export class RevisionDismissedTripCommand {
    /** すでにある印は何もしない（組が一意なので orIgnore） */
    async add(
        manager: EntityManager,
        calendarId: string,
        tripIds: string[],
    ): Promise<void> {
        if (tripIds.length === 0) return;
        await manager
            .createQueryBuilder()
            .insert()
            .into(RevisionDismissedTripModel)
            .values(tripIds.map((tripId) => ({ calendarId, tripId })))
            .orIgnore()
            .execute();
    }

    /** 無い印は何もしない。ほかのダイヤの同じ列車の印は触らない */
    async remove(
        manager: EntityManager,
        calendarId: string,
        tripIds: string[],
    ): Promise<void> {
        if (tripIds.length === 0) return;
        await manager
            .createQueryBuilder()
            .delete()
            .from(RevisionDismissedTripModel)
            .where('calendar_id = :calendarId', { calendarId })
            .andWhere('trip_id IN (:...tripIds)', { tripIds })
            .execute();
    }
}

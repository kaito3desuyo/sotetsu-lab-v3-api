import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { TripModel } from '../../../trip/infrastructure/models/trip.model.js';
import { RevisionDismissedTripModel } from '../models/revision-dismissed-trip.model.js';

@Injectable()
export class RevisionDismissedTripQuery {
    constructor(
        @InjectRepository(RevisionDismissedTripModel)
        private readonly repository: Repository<RevisionDismissedTripModel>,
    ) {}

    /** 新しいダイヤで「相手は要らない」と印をつけた、前のダイヤの列車の id */
    async findTripIds(
        calendarId: string,
        manager?: EntityManager,
    ): Promise<string[]> {
        const repository = manager
            ? manager.getRepository(RevisionDismissedTripModel)
            : this.repository;
        const rows = await repository
            .createQueryBuilder('dismissed')
            .select('dismissed.trip_id', 'tripId')
            .where('dismissed.calendar_id = :calendarId', { calendarId })
            .orderBy('dismissed.trip_id', 'ASC')
            .getRawMany<{ tripId: string }>();
        return rows.map((row) => row.tripId);
    }

    /** 渡した列車のうち、calendarIds のダイヤの列車だけを返す（存在しない id は返らない） */
    async findTripIdsInCalendars(
        params: { tripIds: string[]; calendarIds: string[] },
        manager: EntityManager,
    ): Promise<string[]> {
        if (params.tripIds.length === 0 || params.calendarIds.length === 0) {
            return [];
        }
        const rows = await manager
            .createQueryBuilder(TripModel, 'trip')
            .select('trip.id', 'tripId')
            .where('trip.id IN (:...tripIds)', { tripIds: params.tripIds })
            .andWhere('trip.calendar_id IN (:...calendarIds)', {
                calendarIds: params.calendarIds,
            })
            .getRawMany<{ tripId: string }>();
        return rows.map((row) => row.tripId);
    }
}

import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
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
}

import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import type { RevisionTrip } from '../../domain/revision-comparison.js';
import { TripModel } from '../../../trip/infrastructure/models/trip.model.js';

// 1 つの times 行を、位置の決まった項目に直す。null は '-' にして、値や隣の項目と混ざらないようにする
const TIME_FIELDS = [
    'tm.station_id',
    'tm.stop_id',
    'tm.pickup_type',
    'tm.dropoff_type',
    'tm.arrival_days',
    'tm.arrival_time',
    'tm.departure_days',
    'tm.departure_time',
]
    .map((column) => `COALESCE(${column}::text, '-')`)
    .join(` || '|' || `);

// stop_sequence は並べるためだけに使い、値は含めない
const CONTENT_KEY = `concat(t.trip_class_id::text, '|', t.depot_in::text, '|', t.depot_out::text, '|',
    md5(COALESCE(string_agg(${TIME_FIELDS}, ',' ORDER BY tm.stop_sequence), '')))`;

const first = (expression: string) =>
    `(array_agg(${expression} ORDER BY tm.stop_sequence))[1]`;

@Injectable()
export class RevisionTripQuery {
    constructor(
        @InjectRepository(TripModel)
        private readonly repository: Repository<TripModel>,
    ) {}

    /** 列車ごとに 1 行。times の無い列車も、始発の欄を null にして返す */
    async findMany(
        params: { calendarIds: string[]; tripNumbers?: string[] },
        manager?: EntityManager,
    ): Promise<RevisionTrip[]> {
        const { calendarIds, tripNumbers } = params;
        if (calendarIds.length === 0) return [];
        if (tripNumbers && tripNumbers.length === 0) return [];

        const repository = manager
            ? manager.getRepository(TripModel)
            : this.repository;
        const qb = repository
            .createQueryBuilder('t')
            .leftJoin('times', 'tm', 'tm.trip_id = t.id')
            .select('t.id', 'tripId')
            .addSelect('t.trip_number', 'tripNumber')
            .addSelect('t.trip_direction', 'tripDirection')
            .addSelect('t.trip_block_id', 'tripBlockId')
            .addSelect(first('tm.station_id'), 'firstStationId')
            .addSelect(
                first(
                    'CASE WHEN tm.departure_time IS NOT NULL THEN tm.departure_days ELSE tm.arrival_days END',
                ),
                'firstDays',
            )
            .addSelect(
                first('COALESCE(tm.departure_time, tm.arrival_time)::text'),
                'firstTime',
            )
            .addSelect(CONTENT_KEY, 'contentKey')
            .where('t.calendar_id IN (:...calendarIds)', { calendarIds })
            .groupBy('t.id')
            .orderBy('t.trip_number', 'ASC')
            .addOrderBy('t.trip_direction', 'ASC')
            .addOrderBy('t.id', 'ASC');
        if (tripNumbers) {
            qb.andWhere('t.trip_number IN (:...tripNumbers)', { tripNumbers });
        }

        const rows = await qb.getRawMany<
            Omit<RevisionTrip, 'firstDays' | 'tripDirection'> & {
                firstDays: number | string | null;
                tripDirection: number | string;
            }
        >();
        return rows.map((row) => ({
            ...row,
            tripDirection: Number(row.tripDirection),
            firstDays: row.firstDays === null ? null : Number(row.firstDays),
        }));
    }
}

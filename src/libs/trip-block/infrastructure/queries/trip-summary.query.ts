import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, SelectQueryBuilder } from 'typeorm';
import { TripModel } from '../../../trip/infrastructure/models/trip.model.js';
import { TripSummaryDto } from '../../usecase/dtos/trip-summary.dto.js';

/** `getRawMany` が返す 1 行 */
export interface TripSummaryRaw {
    tripId: string;
    tripNumber: string;
    tripBlockId: string;
    calendarId: string | null;
    tripDirection: number;
    tripClassId: string;
    tripClassName: string;
    tripClassColor: string;
    firstStationId: string | null;
    firstArrivalDays: number | null;
    firstArrivalTime: string | null;
    firstDepartureDays: number | null;
    firstDepartureTime: string | null;
    lastStationId: string | null;
    lastArrivalDays: number | null;
    lastArrivalTime: string | null;
    lastDepartureDays: number | null;
    lastDepartureTime: string | null;
    /** count は文字列で来る */
    groupSize: string | number;
    operationIds?: string[] | null;
    /** 駅の列は stationId を渡したときだけ付く */
    stationArrivalDays?: number | null;
    stationArrivalTime?: string | null;
    stationDepartureDays?: number | null;
    stationDepartureTime?: string | null;
}

/** 始発は出発（無ければ到着）、終着は到着（無ければ出発）を使う */
export const toTripSummaryDto = (raw: TripSummaryRaw): TripSummaryDto => {
    const useFirstDeparture = raw.firstDepartureTime !== null;
    const useLastArrival = raw.lastArrivalTime !== null;
    const useStationDeparture =
        raw.stationDepartureTime !== null &&
        raw.stationDepartureTime !== undefined;
    return {
        tripId: raw.tripId,
        tripNumber: raw.tripNumber,
        tripBlockId: raw.tripBlockId,
        calendarId: raw.calendarId,
        tripDirection: raw.tripDirection,
        tripClassId: raw.tripClassId,
        tripClassName: raw.tripClassName,
        tripClassColor: raw.tripClassColor,
        firstStationId: raw.firstStationId,
        firstDays: useFirstDeparture
            ? raw.firstDepartureDays
            : raw.firstArrivalDays,
        firstTime: useFirstDeparture
            ? raw.firstDepartureTime
            : raw.firstArrivalTime,
        lastStationId: raw.lastStationId,
        lastDays: useLastArrival ? raw.lastArrivalDays : raw.lastDepartureDays,
        lastTime: useLastArrival ? raw.lastArrivalTime : raw.lastDepartureTime,
        groupSize: Number(raw.groupSize),
        operationIds: raw.operationIds ?? [],
        stationDays:
            (useStationDeparture
                ? raw.stationDepartureDays
                : raw.stationArrivalDays) ?? null,
        stationTime:
            (useStationDeparture
                ? raw.stationDepartureTime
                : raw.stationArrivalTime) ?? null,
    };
};

/** その列車の `times` から、stop_sequence が最小（first）・最大（last）の行の列を 1 つ取る相関サブクエリ */
const timeSubQuery = (column: string, edge: 'first' | 'last'): string =>
    `(SELECT tm.${column} FROM times tm WHERE tm.trip_id = trip.id ` +
    `ORDER BY tm.stop_sequence ${edge === 'first' ? 'ASC' : 'DESC'} LIMIT 1)`;

/** その列車がその駅に停まる行（時刻があり、通過でない）の条件 */
const STOP_AT_STATION_CONDITION =
    'tm.trip_id = trip.id AND tm.station_id = :stationId ' +
    'AND (tm.arrival_time IS NOT NULL OR tm.departure_time IS NOT NULL) ' +
    'AND NOT (tm.pickup_type = 1 AND tm.dropoff_type = 1)';

/** 停車駅の行のうち stop_sequence が最小の 1 行から列を 1 つ取る相関サブクエリ */
const stationTimeSubQuery = (column: string): string =>
    `(SELECT tm.${column} FROM times tm WHERE ${STOP_AT_STATION_CONDITION} ` +
    'ORDER BY tm.stop_sequence ASC LIMIT 1)';

@Injectable()
export class TripSummaryQuery {
    constructor(
        @InjectRepository(TripModel)
        private readonly tripRepository: Repository<TripModel>,
    ) {}

    async findManyByCalendarIds(params: {
        calendarIds: string[];
        /** 省くと向きで絞らず、上り・下りの両方を返す */
        tripDirection?: number;
        stationId?: string;
    }): Promise<TripSummaryDto[]> {
        const { calendarIds, tripDirection, stationId } = params;
        const qb = this.#baseQuery().where(
            'trip.calendar_id IN (:...calendarIds)',
            { calendarIds },
        );
        if (tripDirection !== undefined) {
            qb.andWhere('trip.trip_direction = :tripDirection', {
                tripDirection,
            });
        }
        if (stationId) {
            qb.addSelect(
                stationTimeSubQuery('arrival_days'),
                'stationArrivalDays',
            )
                .addSelect(
                    stationTimeSubQuery('arrival_time'),
                    'stationArrivalTime',
                )
                .addSelect(
                    stationTimeSubQuery('departure_days'),
                    'stationDepartureDays',
                )
                .addSelect(
                    stationTimeSubQuery('departure_time'),
                    'stationDepartureTime',
                )
                .andWhere(
                    `EXISTS (SELECT 1 FROM times tm WHERE ${STOP_AT_STATION_CONDITION})`,
                    { stationId },
                );
        }
        const rows = await qb
            .orderBy('"firstDays"', 'ASC', 'NULLS LAST')
            .addOrderBy('"firstTime"', 'ASC', 'NULLS LAST')
            .addOrderBy('trip.trip_number', 'ASC')
            .getRawMany<TripSummaryRaw>();
        return rows.map(toTripSummaryDto);
    }

    /** ダイヤ・向きでは絞らない（束ねた先の別ダイヤの列車も返す） */
    async findManyByTripBlockId(
        tripBlockId: string,
    ): Promise<TripSummaryDto[]> {
        const rows = await this.#baseQuery()
            .where('trip.trip_block_id = :tripBlockId', { tripBlockId })
            .orderBy('"firstDays"', 'ASC', 'NULLS LAST')
            .addOrderBy('"firstTime"', 'ASC', 'NULLS LAST')
            .addOrderBy('trip.trip_number', 'ASC')
            .getRawMany<TripSummaryRaw>();
        return rows.map(toTripSummaryDto);
    }

    #baseQuery(): SelectQueryBuilder<TripModel> {
        return (
            this.tripRepository
                .createQueryBuilder('trip')
                .select('trip.id', 'tripId')
                .addSelect('trip.trip_number', 'tripNumber')
                .addSelect('trip.trip_block_id', 'tripBlockId')
                .addSelect('trip.calendar_id', 'calendarId')
                .addSelect('trip.trip_direction', 'tripDirection')
                .addSelect('trip.trip_class_id', 'tripClassId')
                .addSelect('tc.trip_class_name', 'tripClassName')
                .addSelect('tc.trip_class_color', 'tripClassColor')
                .addSelect(
                    timeSubQuery('station_id', 'first'),
                    'firstStationId',
                )
                .addSelect(
                    timeSubQuery('arrival_days', 'first'),
                    'firstArrivalDays',
                )
                .addSelect(
                    timeSubQuery('arrival_time', 'first'),
                    'firstArrivalTime',
                )
                .addSelect(
                    timeSubQuery('departure_days', 'first'),
                    'firstDepartureDays',
                )
                .addSelect(
                    timeSubQuery('departure_time', 'first'),
                    'firstDepartureTime',
                )
                .addSelect(timeSubQuery('station_id', 'last'), 'lastStationId')
                .addSelect(
                    timeSubQuery('arrival_days', 'last'),
                    'lastArrivalDays',
                )
                .addSelect(
                    timeSubQuery('arrival_time', 'last'),
                    'lastArrivalTime',
                )
                .addSelect(
                    timeSubQuery('departure_days', 'last'),
                    'lastDepartureDays',
                )
                .addSelect(
                    timeSubQuery('departure_time', 'last'),
                    'lastDepartureTime',
                )
                // 並べ替え用。DTO と同じ規則: 出発時刻があれば出発の組、無ければ到着の組
                .addSelect(
                    `CASE WHEN ${timeSubQuery('departure_time', 'first')} IS NOT NULL THEN ${timeSubQuery('departure_days', 'first')} ELSE ${timeSubQuery('arrival_days', 'first')} END`,
                    'firstDays',
                )
                .addSelect(
                    `CASE WHEN ${timeSubQuery('departure_time', 'first')} IS NOT NULL THEN ${timeSubQuery('departure_time', 'first')} ELSE ${timeSubQuery('arrival_time', 'first')} END`,
                    'firstTime',
                )
                .addSelect(
                    '(SELECT COUNT(*) FROM trips g WHERE g.trip_block_id = trip.trip_block_id)',
                    'groupSize',
                )
                .addSelect(
                    'ARRAY(SELECT DISTINCT tol.operation_id::text FROM trip_operation_lists tol WHERE tol.trip_id = trip.id ORDER BY 1)',
                    'operationIds',
                )
                .innerJoin('trip_classes', 'tc', 'tc.id = trip.trip_class_id')
        );
    }
}

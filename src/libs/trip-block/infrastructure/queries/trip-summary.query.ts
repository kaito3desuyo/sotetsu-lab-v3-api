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

/** 対象の列車の id を入れる CTE の名前。`times` を引く副問い合わせをこの列車だけに絞る */
const TARGET = 'target';

/**
 * 対象の列車ごとに、`times` の stop_sequence が最小（first）・最大（last）の 1 行を取る副問い合わせ。
 * 列ごとの相関サブクエリにすると、列車 1 本につき `times` を 14 回引いていた
 */
const edgeTimesSubQuery = (edge: 'first' | 'last'): string =>
    '(SELECT DISTINCT ON (tm.trip_id) tm.trip_id, tm.station_id, ' +
    'tm.arrival_days, tm.arrival_time, tm.departure_days, tm.departure_time ' +
    `FROM times tm WHERE tm.trip_id IN (SELECT id FROM "${TARGET}") ` +
    `ORDER BY tm.trip_id, tm.stop_sequence ${edge === 'first' ? 'ASC' : 'DESC'})`;

/** その駅に停まる行（時刻があり、通過でない）の条件 */
const STOP_AT_STATION_CONDITION =
    'tm.station_id = :stationId ' +
    'AND (tm.arrival_time IS NOT NULL OR tm.departure_time IS NOT NULL) ' +
    'AND NOT (tm.pickup_type = 1 AND tm.dropoff_type = 1)';

/** 対象の列車ごとに、その駅に停まる行のうち stop_sequence が最小の 1 行を取る副問い合わせ */
const STATION_TIMES_SUB_QUERY =
    '(SELECT DISTINCT ON (tm.trip_id) tm.trip_id, ' +
    'tm.arrival_days, tm.arrival_time, tm.departure_days, tm.departure_time ' +
    `FROM times tm WHERE tm.trip_id IN (SELECT id FROM "${TARGET}") ` +
    `AND ${STOP_AT_STATION_CONDITION} ` +
    'ORDER BY tm.trip_id, tm.stop_sequence ASC)';

/** 列車を絞る条件。CTE と本体の両方に同じ条件を当てる */
type TripScope = (
    qb: SelectQueryBuilder<TripModel>,
) => SelectQueryBuilder<TripModel>;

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
        const scope: TripScope = (qb) => {
            qb.where('trip.calendar_id IN (:...calendarIds)', { calendarIds });
            if (tripDirection !== undefined) {
                qb.andWhere('trip.trip_direction = :tripDirection', {
                    tripDirection,
                });
            }
            return qb;
        };
        const qb = this.#baseQuery(scope);
        if (stationId) {
            qb.leftJoin(
                STATION_TIMES_SUB_QUERY,
                'station_tm',
                'station_tm.trip_id = trip.id',
            )
                .addSelect('station_tm.arrival_days', 'stationArrivalDays')
                .addSelect('station_tm.arrival_time', 'stationArrivalTime')
                .addSelect('station_tm.departure_days', 'stationDepartureDays')
                .addSelect('station_tm.departure_time', 'stationDepartureTime')
                .andWhere('station_tm.trip_id IS NOT NULL')
                .setParameters({ stationId });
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
        const rows = await this.#baseQuery((qb) =>
            qb.where('trip.trip_block_id = :tripBlockId', { tripBlockId }),
        )
            .orderBy('"firstDays"', 'ASC', 'NULLS LAST')
            .addOrderBy('"firstTime"', 'ASC', 'NULLS LAST')
            .addOrderBy('trip.trip_number', 'ASC')
            .getRawMany<TripSummaryRaw>();
        return rows.map(toTripSummaryDto);
    }

    #baseQuery(scope: TripScope): SelectQueryBuilder<TripModel> {
        const target = scope(
            this.tripRepository
                .createQueryBuilder('trip')
                .select('trip.id', 'id'),
        );
        const qb = this.tripRepository
            .createQueryBuilder('trip')
            .addCommonTableExpression(target, TARGET)
            .select('trip.id', 'tripId')
            .addSelect('trip.trip_number', 'tripNumber')
            .addSelect('trip.trip_block_id', 'tripBlockId')
            .addSelect('trip.calendar_id', 'calendarId')
            .addSelect('trip.trip_direction', 'tripDirection')
            .addSelect('trip.trip_class_id', 'tripClassId')
            .addSelect('tc.trip_class_name', 'tripClassName')
            .addSelect('tc.trip_class_color', 'tripClassColor')
            .addSelect('first_tm.station_id', 'firstStationId')
            .addSelect('first_tm.arrival_days', 'firstArrivalDays')
            .addSelect('first_tm.arrival_time', 'firstArrivalTime')
            .addSelect('first_tm.departure_days', 'firstDepartureDays')
            .addSelect('first_tm.departure_time', 'firstDepartureTime')
            .addSelect('last_tm.station_id', 'lastStationId')
            .addSelect('last_tm.arrival_days', 'lastArrivalDays')
            .addSelect('last_tm.arrival_time', 'lastArrivalTime')
            .addSelect('last_tm.departure_days', 'lastDepartureDays')
            .addSelect('last_tm.departure_time', 'lastDepartureTime')
            // 並べ替え用。DTO と同じ規則: 出発時刻があれば出発の組、無ければ到着の組
            .addSelect(
                'CASE WHEN first_tm.departure_time IS NOT NULL THEN first_tm.departure_days ELSE first_tm.arrival_days END',
                'firstDays',
            )
            .addSelect(
                'CASE WHEN first_tm.departure_time IS NOT NULL THEN first_tm.departure_time ELSE first_tm.arrival_time END',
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
            .leftJoin(
                edgeTimesSubQuery('first'),
                'first_tm',
                'first_tm.trip_id = trip.id',
            )
            .leftJoin(
                edgeTimesSubQuery('last'),
                'last_tm',
                'last_tm.trip_id = trip.id',
            );
        return scope(qb);
    }
}

import type { MockedFunction } from 'vitest';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { TripModel } from '../../../trip/infrastructure/models/trip.model.js';
import { TripSummaryQuery, toTripSummaryDto } from './trip-summary.query.js';

type AnyMock = MockedFunction<(...args: any[]) => any>;

const baseRaw = {
    tripId: 't1',
    tripNumber: '1001K',
    tripBlockId: 'b1',
    calendarId: 'c1',
    tripDirection: 0,
    tripClassId: 'k1',
    tripClassName: '普通',
    tripClassColor: '#000000',
    firstStationId: 's1',
    firstArrivalDays: null,
    firstArrivalTime: null,
    firstDepartureDays: 0,
    firstDepartureTime: '05:00:00',
    lastStationId: 's9',
    lastArrivalDays: 0,
    lastArrivalTime: '05:50:00',
    lastDepartureDays: null,
    lastDepartureTime: null,
    groupSize: '3',
};

describe('TripSummaryQuery', () => {
    let qb: Record<string, AnyMock>;
    let query: TripSummaryQuery;

    beforeEach(async () => {
        qb = {};
        for (const method of [
            'select',
            'addSelect',
            'innerJoin',
            'where',
            'andWhere',
            'orderBy',
            'addOrderBy',
            'addCommonTableExpression',
            'leftJoin',
            'setParameters',
        ]) {
            qb[method] = vi.fn().mockReturnValue(qb);
        }
        qb.getRawMany = vi.fn().mockResolvedValue([baseRaw]);
        const module: TestingModule = await Test.createTestingModule({
            providers: [
                TripSummaryQuery,
                {
                    provide: getRepositoryToken(TripModel),
                    useValue: { createQueryBuilder: () => qb },
                },
            ],
        }).compile();
        query = module.get(TripSummaryQuery);
    });

    it('findManyByCalendarIds: ダイヤと向きで絞り、始発の時刻順に並べる', async () => {
        const result = await query.findManyByCalendarIds({
            calendarIds: ['c1', 'c2'],
            tripDirection: 1,
        });

        expect(qb.innerJoin).toHaveBeenCalledWith(
            'trip_classes',
            'tc',
            'tc.id = trip.trip_class_id',
        );
        expect(qb.where).toHaveBeenCalledWith(
            'trip.calendar_id IN (:...calendarIds)',
            { calendarIds: ['c1', 'c2'] },
        );
        expect(qb.andWhere).toHaveBeenCalledWith(
            'trip.trip_direction = :tripDirection',
            { tripDirection: 1 },
        );
        expect(qb.orderBy).toHaveBeenCalledWith(
            '"firstDays"',
            'ASC',
            'NULLS LAST',
        );
        expect(qb.addOrderBy).toHaveBeenCalledWith(
            '"firstTime"',
            'ASC',
            'NULLS LAST',
        );
        expect(qb.addOrderBy).toHaveBeenCalledWith('trip.trip_number', 'ASC');
        expect(result).toHaveLength(1);
        expect(result[0].tripId).toBe('t1');
    });

    it('findManyByCalendarIds: tripDirection を省くと向きで絞らず、並びは同じ', async () => {
        await query.findManyByCalendarIds({ calendarIds: ['c1'] });

        expect(qb.where).toHaveBeenCalledWith(
            'trip.calendar_id IN (:...calendarIds)',
            { calendarIds: ['c1'] },
        );
        expect(qb.andWhere).not.toHaveBeenCalled();
        expect(qb.orderBy).toHaveBeenCalledWith(
            '"firstDays"',
            'ASC',
            'NULLS LAST',
        );
        expect(qb.addOrderBy).toHaveBeenCalledWith('trip.trip_number', 'ASC');
    });

    it('並べ替えのキーは DTO と同じ規則（出発時刻があれば出発の日数・時刻、無ければ到着）', async () => {
        await query.findManyByCalendarIds({
            calendarIds: ['c1'],
            tripDirection: 1,
        });

        const exprOf = (alias: string): string => {
            const call = qb.addSelect.mock.calls.find((c) => c[1] === alias);
            return call?.[0] as string;
        };
        const days = exprOf('firstDays');
        const time = exprOf('firstTime');
        expect(days).toBe(
            'CASE WHEN first_tm.departure_time IS NOT NULL THEN first_tm.departure_days ELSE first_tm.arrival_days END',
        );
        expect(time).toBe(
            'CASE WHEN first_tm.departure_time IS NOT NULL THEN first_tm.departure_time ELSE first_tm.arrival_time END',
        );
    });

    it('stationId なし: 駅の行を結合せず、運用の列を選ぶ', async () => {
        await query.findManyByCalendarIds({
            calendarIds: ['c1'],
            tripDirection: 1,
        });
        expect(qb.leftJoin.mock.calls.map((c) => c[1])).not.toContain(
            'station_tm',
        );
        expect(qb.addSelect.mock.calls.map((c) => c[1])).toContain(
            'operationIds',
        );
        expect(qb.addSelect.mock.calls.map((c) => c[1])).not.toContain(
            'stationDepartureTime',
        );
    });

    it('stationId あり: 駅に停まる列車だけに絞り、駅の時刻の列を選ぶ', async () => {
        await query.findManyByCalendarIds({
            calendarIds: ['c1'],
            tripDirection: 1,
            stationId: 's5',
        });
        expect(qb.leftJoin.mock.calls.map((c) => c[1])).toContain('station_tm');
        expect(qb.andWhere).toHaveBeenCalledWith(
            'station_tm.trip_id IS NOT NULL',
        );
        expect(qb.setParameters).toHaveBeenCalledWith({ stationId: 's5' });
        const aliases = qb.addSelect.mock.calls.map((c) => c[1]);
        for (const a of [
            'stationArrivalDays',
            'stationArrivalTime',
            'stationDepartureDays',
            'stationDepartureTime',
        ]) {
            expect(aliases).toContain(a);
        }
    });

    it('findManyByTripBlockId: trip_block_id だけで絞る', async () => {
        await query.findManyByTripBlockId('b1');

        expect(qb.where).toHaveBeenCalledWith(
            'trip.trip_block_id = :tripBlockId',
            { tripBlockId: 'b1' },
        );
        expect(qb.andWhere).not.toHaveBeenCalled();
    });
});

describe('toTripSummaryDto', () => {
    it('始発は出発、終着は到着を使い、groupSize を数値にする', () => {
        expect(toTripSummaryDto(baseRaw)).toEqual({
            tripId: 't1',
            tripNumber: '1001K',
            tripBlockId: 'b1',
            calendarId: 'c1',
            tripDirection: 0,
            tripClassId: 'k1',
            tripClassName: '普通',
            tripClassColor: '#000000',
            firstStationId: 's1',
            firstDays: 0,
            firstTime: '05:00:00',
            lastStationId: 's9',
            lastDays: 0,
            lastTime: '05:50:00',
            groupSize: 3,
            operationIds: [],
            stationDays: null,
            stationTime: null,
        });
    });

    it('始発は出発が null なら到着、終着は到着が null なら出発を使う', () => {
        const dto = toTripSummaryDto({
            ...baseRaw,
            firstDepartureDays: null,
            firstDepartureTime: null,
            firstArrivalDays: 1,
            firstArrivalTime: '00:10:00',
            lastArrivalDays: null,
            lastArrivalTime: null,
            lastDepartureDays: 1,
            lastDepartureTime: '01:00:00',
        });
        expect(dto.firstDays).toBe(1);
        expect(dto.firstTime).toBe('00:10:00');
        expect(dto.lastDays).toBe(1);
        expect(dto.lastTime).toBe('01:00:00');
    });

    it('時刻の行が無ければ始発・終着の 4 項目とも null', () => {
        const dto = toTripSummaryDto({
            ...baseRaw,
            firstStationId: null,
            firstArrivalDays: null,
            firstArrivalTime: null,
            firstDepartureDays: null,
            firstDepartureTime: null,
            lastStationId: null,
            lastArrivalDays: null,
            lastArrivalTime: null,
            lastDepartureDays: null,
            lastDepartureTime: null,
        });
        expect(dto.firstStationId).toBeNull();
        expect(dto.firstDays).toBeNull();
        expect(dto.firstTime).toBeNull();
        expect(dto.lastStationId).toBeNull();
        expect(dto.lastDays).toBeNull();
        expect(dto.lastTime).toBeNull();
    });
});

describe('toTripSummaryDto: 運用と駅', () => {
    it('operationIds をそのまま返し、null は空配列', () => {
        expect(
            toTripSummaryDto({ ...baseRaw, operationIds: ['o1', 'o2'] })
                .operationIds,
        ).toEqual(['o1', 'o2']);
        expect(
            toTripSummaryDto({ ...baseRaw, operationIds: null }).operationIds,
        ).toEqual([]);
    });

    it('駅の時刻は出発があれば出発、無ければ到着。列が無ければ null', () => {
        const dep = toTripSummaryDto({
            ...baseRaw,
            stationArrivalDays: 1,
            stationArrivalTime: '05:09:00',
            stationDepartureDays: 1,
            stationDepartureTime: '05:10:00',
        });
        expect(dep.stationDays).toBe(1);
        expect(dep.stationTime).toBe('05:10:00');
        const arr = toTripSummaryDto({
            ...baseRaw,
            stationArrivalDays: 2,
            stationArrivalTime: '00:09:00',
            stationDepartureDays: null,
            stationDepartureTime: null,
        });
        expect(arr.stationDays).toBe(2);
        expect(arr.stationTime).toBe('00:09:00');
        const none = toTripSummaryDto(baseRaw);
        expect(none.stationDays).toBeNull();
        expect(none.stationTime).toBeNull();
    });
});

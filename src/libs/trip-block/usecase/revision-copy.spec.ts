import type { TimeDetailsDto } from '../../trip/usecase/dtos/time-details.dto.js';
import type { TripDetailsDto } from '../../trip/usecase/dtos/trip-details.dto.js';
import { buildRevisionCopy } from './revision-copy.js';

const NEW_CAL = 'new-cal';
const OLD_CAL = 'old-cal';
const date = new Date('2025-01-01T00:00:00Z');

const time = (
    sequence: number,
    over: Partial<TimeDetailsDto> = {},
): TimeDetailsDto =>
    ({
        id: `old-time-${sequence}`,
        tripId: 'old-trip',
        stationId: `station-${sequence}`,
        stopId: `stop-${sequence}`,
        stopSequence: sequence,
        pickupType: 1,
        dropoffType: 2,
        arrivalDays: 1,
        arrivalTime: `05:0${sequence}:00`,
        departureDays: 1,
        departureTime: `05:0${sequence}:30`,
        createdAt: date,
        updatedAt: date,
        ...over,
    }) as TimeDetailsDto;

const trip = (id: string, over: Partial<TripDetailsDto> = {}): TripDetailsDto =>
    ({
        id,
        serviceId: 'service-1',
        tripNumber: '101A',
        tripClassId: 'class-1',
        tripName: '快速',
        tripDirection: 1,
        tripBlockId: 'old-block',
        depotIn: true,
        depotOut: false,
        calendarId: OLD_CAL,
        createdAt: date,
        updatedAt: date,
        times: [time(1), time(2), time(3)],
        tripOperationLists: [
            {
                id: 'old-list',
                tripId: id,
                operationId: 'old-operation',
                startTimeId: 'old-time-1',
                endTimeId: 'old-time-3',
                startStationId: 'station-1',
                endStationId: 'station-3',
                nextTripOperationListId: 'old-next',
                createdAt: date,
                updatedAt: date,
            },
        ],
        ...over,
    }) as TripDetailsDto;

const build = (
    trips: TripDetailsDto[],
    operationIds: [string, string | null][] = [],
) =>
    buildRevisionCopy({
        trips,
        calendarId: NEW_CAL,
        operationIds: new Map(operationIds),
    });

describe('buildRevisionCopy', () => {
    it('列車と時刻の項目を写し、calendarId は渡した新しいダイヤにする', () => {
        const result = build([trip('t1')], [['t1', null]]);
        expect(result.id).toBeUndefined();
        expect(result.trips).toHaveLength(1);
        const copied = result.trips[0];
        expect(copied).toMatchObject({
            serviceId: 'service-1',
            tripNumber: '101A',
            tripClassId: 'class-1',
            tripName: '快速',
            tripDirection: 1,
            depotIn: true,
            depotOut: false,
            calendarId: NEW_CAL,
        });
        expect(copied.times).toEqual([
            {
                stationId: 'station-1',
                stopId: 'stop-1',
                stopSequence: 1,
                pickupType: 1,
                dropoffType: 2,
                arrivalDays: 1,
                arrivalTime: '05:01:00',
                departureDays: 1,
                departureTime: '05:01:30',
            },
            expect.objectContaining({ stationId: 'station-2' }),
            expect.objectContaining({ stationId: 'station-3' }),
        ]);
    });

    it('時刻の null（始発の到着・終着の出発・停留所なし）はそのまま写す', () => {
        const result = build(
            [
                trip('t1', {
                    times: [
                        time(1, {
                            stopId: null,
                            arrivalDays: null,
                            arrivalTime: null,
                        }),
                        time(2, { departureDays: null, departureTime: null }),
                    ],
                }),
            ],
            [['t1', null]],
        );
        expect(result.trips[0].times[0]).toMatchObject({
            stopId: null,
            arrivalDays: null,
            arrivalTime: null,
        });
        expect(result.trips[0].times[1]).toMatchObject({
            departureDays: null,
            departureTime: null,
        });
    });

    it('tripName が null の列車は null のまま写す', () => {
        const result = build(
            [trip('t1', { tripName: null as unknown as string })],
            [['t1', null]],
        );
        expect(result.trips[0].tripName).toBeNull();
    });

    it('前の id・tripBlockId・時刻の id が結果のどこにも出ない', () => {
        const result = build([trip('t1')], [['t1', 'new-operation']]);
        const json = JSON.stringify(result);
        for (const old of [
            't1',
            'old-block',
            'old-time-1',
            'old-time-2',
            'old-time-3',
            'old-list',
            'old-operation',
            'old-next',
            OLD_CAL,
        ]) {
            expect(json).not.toContain(old);
        }
        const copied = result.trips[0];
        expect(copied.id).toBeUndefined();
        expect(copied.tripBlockId).toBeUndefined();
        for (const t of copied.times) {
            expect(t.id).toBeUndefined();
            expect(t.tripId).toBeUndefined();
        }
        const list = copied.tripOperationLists[0];
        expect(list.id).toBeUndefined();
        expect(list.tripId).toBeUndefined();
        expect(list.startTimeId).toBeUndefined();
        expect(list.endTimeId).toBeUndefined();
    });

    it('運休日つきのダイヤの列車も、calendarId は渡した新しいダイヤになる', () => {
        const result = build(
            [trip('t1', { calendarId: 'old-cancellable-child' })],
            [['t1', null]],
        );
        expect(result.trips[0].calendarId).toBe(NEW_CAL);
    });

    it('運用があれば、始発から終着までの 1 区間として付ける', () => {
        const result = build([trip('t1')], [['t1', 'new-operation']]);
        expect(result.trips[0].tripOperationLists).toEqual([
            {
                operationId: 'new-operation',
                startStationId: 'station-1',
                endStationId: 'station-3',
                nextTripOperationListId: null,
            },
        ]);
    });

    it('時刻が停車順でない並びで来ても、区間は stopSequence の最小と最大の駅になる', () => {
        const result = build(
            [trip('t1', { times: [time(3), time(1), time(2)] })],
            [['t1', 'new-operation']],
        );
        const list = result.trips[0].tripOperationLists[0];
        expect(list.startStationId).toBe('station-1');
        expect(list.endStationId).toBe('station-3');
        expect(result.trips[0].times.map((t) => t.stopSequence)).toEqual([
            1, 2, 3,
        ]);
    });

    it('運用が null なら tripOperationLists は空', () => {
        const result = build([trip('t1')], [['t1', null]]);
        expect(result.trips[0].tripOperationLists).toEqual([]);
    });

    it('前の列車が nextTripOperationListId を持っていても、結果は null', () => {
        const result = build([trip('t1')], [['t1', 'new-operation']]);
        expect(
            result.trips[0].tripOperationLists[0].nextTripOperationListId,
        ).toBeNull();
    });

    it('運用の指定が無い列車は運用なしにする', () => {
        const result = build([trip('t1')]);
        expect(result.trips[0].tripOperationLists).toEqual([]);
    });

    it('列車は渡した順で 1 つのグループに入れ、運用は列車ごとに付ける', () => {
        const result = build(
            [trip('t1'), trip('t2', { tripNumber: '102A' })],
            [
                ['t1', 'op-a'],
                ['t2', null],
            ],
        );
        expect(result.trips.map((t) => t.tripNumber)).toEqual(['101A', '102A']);
        expect(result.trips[0].tripOperationLists).toHaveLength(1);
        expect(result.trips[1].tripOperationLists).toEqual([]);
    });

    it('時刻が無い列車に運用を付けると UseCaseError', () => {
        expect(() =>
            build([trip('t1', { times: [] })], [['t1', 'new-operation']]),
        ).toThrowError(/時刻/);
    });

    it('渡した列車の時刻の配列を並べ替えて壊さない', () => {
        const source = trip('t1', { times: [time(3), time(1), time(2)] });
        build([source], [['t1', null]]);
        expect(source.times?.map((t) => t.stopSequence)).toEqual([3, 1, 2]);
    });
});

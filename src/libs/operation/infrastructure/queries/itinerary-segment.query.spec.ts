import type { Mock } from 'vitest';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { TripOperationListModel } from '../../../trip/infrastructure/models/trip-operation-list.model.js';
import { ItinerarySegmentQuery } from './itinerary-segment.query.js';

const getRawMany = vi.fn();
const qb: Record<string, Mock> = {};
for (const m of ['select', 'addSelect', 'innerJoin', 'where'])
    qb[m] = vi.fn(() => qb);
qb.getRawMany = getRawMany;

describe('ItinerarySegmentQuery', () => {
    let query: ItinerarySegmentQuery;
    beforeEach(async () => {
        vi.clearAllMocks();
        const module = await Test.createTestingModule({
            providers: [
                ItinerarySegmentQuery,
                {
                    provide: getRepositoryToken(TripOperationListModel),
                    useValue: { createQueryBuilder: () => qb },
                },
            ],
        }).compile();
        query = module.get(ItinerarySegmentQuery);
    });

    it('行を区間にし、時刻は鉄道日の 0 時からの秒にする', async () => {
        getRawMany.mockResolvedValue([
            {
                id: 'a',
                tripId: 't',
                tripBlockId: 'b',
                operationId: 'o',
                operationNumber: '11K',
                startStationId: 's1',
                endStationId: 's2',
                departureDays: 1,
                departureTime: '08:00:00',
                arrivalDays: 2,
                arrivalTime: '00:10:00',
                nextTripOperationListId: null,
                operationCalendarId: 'oc',
                tripCalendarId: 'tc',
                tripCalendarSpecial: 't',
            },
        ]);
        expect(await query.findManyByCalendarId({ calendarId: 'c' })).toEqual([
            {
                id: 'a',
                tripId: 't',
                tripBlockId: 'b',
                operationId: 'o',
                operationNumber: '11K',
                startStationId: 's1',
                endStationId: 's2',
                startSeconds: 8 * 3600,
                endSeconds: 86400 + 600,
                nextTripOperationListId: null,
                depotIn: false,
                depotOut: false,
                operationCalendarId: 'oc',
                tripCalendarId: 'tc',
                tripCalendarSpecial: true,
            },
        ]);
    });

    it('入庫・出庫の印を読んで区間に持たせる', async () => {
        getRawMany.mockResolvedValue([
            {
                id: 'a',
                tripId: 't',
                tripBlockId: 'b',
                operationId: 'o',
                operationNumber: '59',
                startStationId: 's1',
                endStationId: 's2',
                departureDays: 1,
                departureTime: '09:00:00',
                arrivalDays: 1,
                arrivalTime: '11:31:00',
                nextTripOperationListId: null,
                depotIn: true,
                depotOut: false,
            },
        ]);
        const [segment] = await query.findManyByCalendarId({ calendarId: 'c' });
        expect(segment.tripCalendarSpecial).toBe(false);
        expect(segment.depotIn).toBe(true);
        expect(segment.depotOut).toBe(false);
        expect(qb.addSelect).toHaveBeenCalledWith('trip.depotIn', 'depotIn');
        expect(qb.addSelect).toHaveBeenCalledWith('trip.depotOut', 'depotOut');
    });

    it('運用のダイヤ・列車のダイヤ・列車のダイヤが臨時かを選ぶ', async () => {
        getRawMany.mockResolvedValue([]);
        await query.findManyByCalendarId({ calendarId: 'c' });
        expect(qb.addSelect).toHaveBeenCalledWith(
            'operation.calendarId',
            'operationCalendarId',
        );
        expect(qb.addSelect).toHaveBeenCalledWith(
            'trip.calendarId',
            'tripCalendarId',
        );
        expect(qb.addSelect).toHaveBeenCalledWith(
            'EXISTS (SELECT 1 FROM calendar_special_settings s WHERE s.calendar_id = trip.calendar_id)',
            'tripCalendarSpecial',
        );
    });

    it('manager を渡すと、そのトランザクションで読む', async () => {
        getRawMany.mockResolvedValue([]);
        const manager = {
            getRepository: vi.fn(() => ({ createQueryBuilder: () => qb })),
        };
        await query.findManyByCalendarId({ calendarId: 'c' }, manager as never);
        expect(manager.getRepository).toHaveBeenCalledWith(
            TripOperationListModel,
        );
    });

    it('4 本の innerJoin と、カレンダーでの絞り込みを張る', async () => {
        getRawMany.mockResolvedValue([]);
        await query.findManyByCalendarId({ calendarId: 'c' });
        expect(qb.innerJoin.mock.calls).toEqual([
            ['tol.trip', 'trip'],
            ['tol.operation', 'operation'],
            ['tol.startTime', 'startTime'],
            ['tol.endTime', 'endTime'],
        ]);
        expect(qb.where).toHaveBeenCalledWith(
            'operation.calendarId = :calendarId',
            { calendarId: 'c' },
        );
    });

    it('発着の時刻が無い区間は落とす（つながりを判定できないため）', async () => {
        getRawMany.mockResolvedValue([
            {
                id: 'a',
                tripId: 't',
                tripBlockId: 'b',
                operationId: 'o',
                operationNumber: '1',
                startStationId: 's',
                endStationId: 's',
                departureDays: null,
                departureTime: null,
                arrivalDays: 1,
                arrivalTime: '08:00:00',
                nextTripOperationListId: null,
            },
        ]);
        expect(await query.findManyByCalendarId({ calendarId: 'c' })).toEqual(
            [],
        );
    });
});

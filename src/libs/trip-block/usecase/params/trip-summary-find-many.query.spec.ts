import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { TripSummaryFindManyQuery } from './trip-summary-find-many.query.js';

const CALENDAR_ID = '3f0b6a5e-8a52-4c1c-9d0a-2b5d1b8e7a11';

describe('TripSummaryFindManyQuery', () => {
    it('tripDirection を number へ変換し検証を通過する', async () => {
        const query = plainToInstance(TripSummaryFindManyQuery, {
            calendarId: CALENDAR_ID,
            tripDirection: '1',
        });
        expect(await validate(query)).toHaveLength(0);
        expect(query.tripDirection).toBe(1);
    });

    it('calendarId が無ければ検証エラーになる', async () => {
        const query = plainToInstance(TripSummaryFindManyQuery, {
            tripDirection: '0',
        });
        const errors = await validate(query);
        expect(errors.some((e) => e.property === 'calendarId')).toBe(true);
    });

    it('calendarId が UUID でなければ検証エラーになる', async () => {
        const query = plainToInstance(TripSummaryFindManyQuery, {
            calendarId: 'x',
            tripDirection: '0',
        });
        const errors = await validate(query);
        expect(errors.some((e) => e.property === 'calendarId')).toBe(true);
    });

    it('tripDirection が無ければ検証エラーになる', async () => {
        const query = plainToInstance(TripSummaryFindManyQuery, {
            calendarId: CALENDAR_ID,
        });
        const errors = await validate(query);
        expect(errors.some((e) => e.property === 'tripDirection')).toBe(true);
    });

    it('tripDirection が 0・1 以外なら検証エラーになる', async () => {
        const query = plainToInstance(TripSummaryFindManyQuery, {
            calendarId: CALENDAR_ID,
            tripDirection: '2',
        });
        const errors = await validate(query);
        expect(errors.some((e) => e.property === 'tripDirection')).toBe(true);
    });

    it('stationId が無くても検証を通過する', async () => {
        const query = plainToInstance(TripSummaryFindManyQuery, {
            calendarId: CALENDAR_ID,
            tripDirection: '0',
        });
        expect(await validate(query)).toHaveLength(0);
    });

    it('stationId が UUID なら検証を通過する', async () => {
        const query = plainToInstance(TripSummaryFindManyQuery, {
            calendarId: CALENDAR_ID,
            tripDirection: '0',
            stationId: CALENDAR_ID,
        });
        expect(await validate(query)).toHaveLength(0);
    });

    it('stationId が UUID でなければ検証エラーになる', async () => {
        const query = plainToInstance(TripSummaryFindManyQuery, {
            calendarId: CALENDAR_ID,
            tripDirection: '0',
            stationId: 'x',
        });
        const errors = await validate(query);
        expect(errors.some((e) => e.property === 'stationId')).toBe(true);
    });
});

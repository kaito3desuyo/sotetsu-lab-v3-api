import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { OperationItineraryLinksQuery } from './operation-itinerary-links.query.js';

const CALENDAR_ID = '3f0b6a5e-8a52-4c1c-9d0a-2b5d1b8e7a11';

async function errorsOf(plain: Record<string, unknown>) {
    return validate(plainToInstance(OperationItineraryLinksQuery, plain));
}

describe('OperationItineraryLinksQuery', () => {
    it('calendarId だけなら通る', async () => {
        expect(await errorsOf({ calendarId: CALENDAR_ID })).toHaveLength(0);
    });

    it('date だけなら通る', async () => {
        expect(await errorsOf({ date: '2027-03-01' })).toHaveLength(0);
    });

    it('calendarId と date の両方は検証エラー', async () => {
        const errors = await errorsOf({
            calendarId: CALENDAR_ID,
            date: '2027-03-01',
        });
        expect(errors.length).toBeGreaterThan(0);
    });

    it('どちらも無いと検証エラー', async () => {
        const errors = await errorsOf({});
        expect(errors.length).toBeGreaterThan(0);
    });

    it('date の形が崩れていると検証エラー', async () => {
        const errors = await errorsOf({ date: '2027/03/01' });
        expect(errors.some((e) => e.property === 'date')).toBe(true);
    });
});

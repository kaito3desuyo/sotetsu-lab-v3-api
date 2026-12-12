import type { EntityManager } from 'typeorm';
import { TripCalendarCommand } from './trip-calendar.command.js';

function chain(result: unknown) {
    const qb: Record<string, ReturnType<typeof vi.fn>> = {};
    for (const name of [
        'select',
        'addSelect',
        'where',
        'andWhere',
        'update',
        'set',
    ]) {
        qb[name] = vi.fn().mockReturnValue(qb);
    }
    qb.getRawMany = vi.fn().mockResolvedValue(result);
    qb.execute = vi.fn().mockResolvedValue(undefined);
    return qb;
}

describe('TripCalendarCommand', () => {
    const command = new TripCalendarCommand();

    it('findCalendarIds は列車 id → calendarId の Map を返す（calendarId が null の列車は入れない）', async () => {
        const qb = chain([
            { id: 't1', calendarId: 'c1' },
            { id: 't2', calendarId: null },
        ]);
        const manager = {
            createQueryBuilder: vi.fn().mockReturnValue(qb),
        } as unknown as EntityManager;

        const result = await command.findCalendarIds(manager, ['t1', 't2']);

        expect([...result]).toEqual([['t1', 'c1']]);
    });

    it('findCalendarIds は空の入力で DB を読まない', async () => {
        const manager = {
            createQueryBuilder: vi.fn(),
        } as unknown as EntityManager;
        expect((await command.findCalendarIds(manager, [])).size).toBe(0);
        expect(manager.createQueryBuilder).not.toHaveBeenCalled();
    });

    it('findTripIdsByCalendarIds は calendarId ごとの列車 id を返す', async () => {
        const qb = chain([
            { id: 't1', calendarId: 'c1' },
            { id: 't2', calendarId: 'c1' },
            { id: 't3', calendarId: 'c2' },
        ]);
        const manager = {
            createQueryBuilder: vi.fn().mockReturnValue(qb),
        } as unknown as EntityManager;

        const result = await command.findTripIdsByCalendarIds(manager, [
            'c1',
            'c2',
        ]);

        expect(result.get('c1')).toEqual(['t1', 't2']);
        expect(result.get('c2')).toEqual(['t3']);
    });

    it('moveTrips は calendar_id だけを更新する', async () => {
        const qb = chain(undefined);
        const manager = {
            createQueryBuilder: vi.fn().mockReturnValue(qb),
        } as unknown as EntityManager;

        await command.moveTrips(manager, [
            { tripId: 't1', calendarId: 'c9' },
            { tripId: 't2', calendarId: 'c8' },
        ]);

        expect(qb.set).toHaveBeenCalledTimes(2);
        expect(qb.set).toHaveBeenNthCalledWith(1, { calendarId: 'c9' });
        expect(qb.set).toHaveBeenNthCalledWith(2, { calendarId: 'c8' });
        expect(qb.where).toHaveBeenNthCalledWith(1, 'id = :tripId', {
            tripId: 't1',
        });
    });

    it('moveTrips は空なら何もしない', async () => {
        const manager = {
            createQueryBuilder: vi.fn(),
        } as unknown as EntityManager;
        await command.moveTrips(manager, []);
        expect(manager.createQueryBuilder).not.toHaveBeenCalled();
    });
});

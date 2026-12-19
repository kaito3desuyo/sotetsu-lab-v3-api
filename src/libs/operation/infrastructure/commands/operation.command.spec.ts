import type { EntityManager } from 'typeorm';
import { OperationCommand } from './operation.command.js';

function fakeManager() {
    const qb: Record<string, ReturnType<typeof vi.fn>> = {};
    for (const m of [
        'where',
        'andWhere',
        'orderBy',
        'setLock',
        'update',
        'set',
        'delete',
        'from',
        'select',
        'subQuery',
        'innerJoin',
        'addSelect',
        'groupBy',
    ]) {
        qb[m] = vi.fn(() => qb);
    }
    qb.getMany = vi.fn(async () => [{ id: 'a' }, { id: 'b' }]);
    qb.getRawMany = vi.fn(async () => [
        { calendarId: 'k1' },
        { calendarId: 'k2' },
    ]);
    qb.getCount = vi.fn(async () => 3);
    qb.getQuery = vi.fn(() => '(SELECT d.id FROM x d)');
    qb.execute = vi.fn(async () => ({}));
    const manager = { createQueryBuilder: vi.fn(() => qb) };
    return { manager: manager as unknown as EntityManager, qb, raw: manager };
}

describe('OperationCommand（臨時を消すための口）', () => {
    const command = new OperationCommand();

    it('findIdsByCalendarId は lock のときだけ FOR UPDATE を付ける', async () => {
        const locked = fakeManager();
        await expect(
            command.findIdsByCalendarId(locked.manager, 'c', { lock: true }),
        ).resolves.toEqual(['a', 'b']);
        expect(locked.qb.setLock).toHaveBeenCalledWith('pessimistic_write');
        const plain = fakeManager();
        await command.findIdsByCalendarId(plain.manager, 'c');
        expect(plain.qb.setLock).not.toHaveBeenCalled();
    });

    it('運用が空なら、数えも消しも問い合わせない', async () => {
        const f = fakeManager();
        expect(await command.countSightingsByOperationIds(f.manager, [])).toBe(
            0,
        );
        await command.clearNextReferencesToOperations(f.manager, []);
        await command.deleteTripOperationListsByOperationIds(f.manager, []);
        expect(f.raw.createQueryBuilder).not.toHaveBeenCalled();
    });

    it('findTripCalendarIdsByOperationIds は列車の calendar_id を返し、空なら問い合わせない', async () => {
        const f = fakeManager();
        await expect(
            command.findTripCalendarIdsByOperationIds(f.manager, ['o1']),
        ).resolves.toEqual(['k1', 'k2']);
        expect(f.qb.select).toHaveBeenCalledWith(
            'DISTINCT t.calendarId',
            'calendarId',
        );
        const e = fakeManager();
        await expect(
            command.findTripCalendarIdsByOperationIds(e.manager, []),
        ).resolves.toEqual([]);
        expect(e.raw.createQueryBuilder).not.toHaveBeenCalled();
    });

    it('目撃の数・next を NULL・行の削除は、渡した運用の id で絞る', async () => {
        const f = fakeManager();
        expect(
            await command.countSightingsByOperationIds(f.manager, ['o1']),
        ).toBe(3);
        expect(f.qb.where).toHaveBeenCalledWith(
            's.operationId IN (:...operationIds)',
            { operationIds: ['o1'] },
        );
        await command.clearNextReferencesToOperations(f.manager, ['o1']);
        expect(f.qb.set).toHaveBeenCalledWith({
            nextTripOperationListId: null,
        });
        expect(f.qb.where).toHaveBeenCalledWith(
            expect.stringContaining('next_trip_operation_list_id IN'),
            { operationIds: ['o1'] },
        );
        await command.deleteTripOperationListsByOperationIds(f.manager, ['o1']);
        expect(f.qb.where).toHaveBeenCalledWith(
            'operation_id IN (:...operationIds)',
            { operationIds: ['o1'] },
        );
    });
    it('countTripOperationListsByOperationIds は trip_operation_lists の数を返し、空なら問い合わせない', async () => {
        const f = fakeManager();
        await expect(
            command.countTripOperationListsByOperationIds(f.manager, ['o1']),
        ).resolves.toBe(3);
        expect(f.qb.where).toHaveBeenCalledWith(
            'l.operationId IN (:...operationIds)',
            { operationIds: ['o1'] },
        );
        const empty = fakeManager();
        await expect(
            command.countTripOperationListsByOperationIds(empty.manager, []),
        ).resolves.toBe(0);
        expect(empty.raw.createQueryBuilder).not.toHaveBeenCalled();
    });

    it('findByIds は id の昇順で、lock のときだけ FOR UPDATE を付け、空なら問い合わせない', async () => {
        const locked = fakeManager();
        await expect(
            command.findByIds(locked.manager, ['a', 'b'], { lock: true }),
        ).resolves.toEqual([{ id: 'a' }, { id: 'b' }]);
        expect(locked.qb.where).toHaveBeenCalledWith('o.id IN (:...ids)', {
            ids: ['a', 'b'],
        });
        expect(locked.qb.orderBy).toHaveBeenCalledWith('o.id', 'ASC');
        expect(locked.qb.setLock).toHaveBeenCalledWith('pessimistic_write');
        const plain = fakeManager();
        await command.findByIds(plain.manager, ['a'], {});
        expect(plain.qb.setLock).not.toHaveBeenCalled();
        const empty = fakeManager();
        await expect(
            command.findByIds(empty.manager, [], { lock: true }),
        ).resolves.toEqual([]);
        expect(empty.raw.createQueryBuilder).not.toHaveBeenCalled();
    });

    it('countUsageByIds は列車の割り当てと目撃を GROUP BY の 2 本で数えて運用ごとに返す', async () => {
        const f = fakeManager();
        f.qb.getRawMany
            .mockResolvedValueOnce([{ operationId: 'o1', count: '2' }])
            .mockResolvedValueOnce([
                { operationId: 'o1', count: '1' },
                { operationId: 'o2', count: '4' },
            ]);
        const usage = await command.countUsageByIds(f.manager, ['o1', 'o2']);
        expect(f.raw.createQueryBuilder).toHaveBeenCalledTimes(2);
        expect(f.qb.groupBy).toHaveBeenCalledTimes(2);
        expect(usage.get('o1')).toEqual({
            tripOperationListCount: 2,
            sightingCount: 1,
        });
        expect(usage.get('o2')).toEqual({
            tripOperationListCount: 0,
            sightingCount: 4,
        });
        const empty = fakeManager();
        expect((await command.countUsageByIds(empty.manager, [])).size).toBe(0);
        expect(empty.raw.createQueryBuilder).not.toHaveBeenCalled();
    });
});

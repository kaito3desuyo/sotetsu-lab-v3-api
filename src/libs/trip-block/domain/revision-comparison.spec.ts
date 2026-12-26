import { describe, expect, it } from 'vitest';
import { compareRevision, type RevisionTrip } from './revision-comparison.js';

const trip = (
    id: string,
    tripNumber: string,
    override: Partial<RevisionTrip> = {},
): RevisionTrip => ({
    tripId: id,
    tripNumber,
    tripDirection: 0,
    tripBlockId: `b-${id}`,
    firstStationId: 's1',
    firstDays: 1,
    firstTime: '06:00:00',
    contentKey: 'k',
    ...override,
});

const compare = (
    previous: RevisionTrip[],
    current: RevisionTrip[],
    dismissed: string[] = [],
) =>
    compareRevision({
        previous,
        current,
        dismissedTripIds: new Set(dismissed),
    });

describe('compareRevision', () => {
    it('相手が無ければ残り', () => {
        const { groups } = compare([trip('p1', '100')], []);
        expect(groups).toHaveLength(1);
        expect(groups[0].status).toBe('remaining');
        expect(groups[0].trips[0]).toEqual({
            previousTripId: 'p1',
            currentTripId: null,
            isSame: null,
            dismissed: false,
        });
    });

    it('内容が同じなら違いなし', () => {
        const { groups } = compare([trip('p1', '100')], [trip('c1', '100')]);
        expect(groups[0].status).toBe('same');
        expect(groups[0].trips[0].currentTripId).toBe('c1');
        expect(groups[0].trips[0].isSame).toBe(true);
    });

    it('内容が違えば違いあり', () => {
        const { groups } = compare(
            [trip('p1', '100', { contentKey: 'k' })],
            [trip('c1', '100', { contentKey: 'x' })],
        );
        expect(groups[0].status).toBe('changed');
        expect(groups[0].trips[0].isSame).toBe(false);
    });

    it('向きが違えば相手にしない', () => {
        const { groups, addedTripIds } = compare(
            [trip('p1', '100', { tripDirection: 0 })],
            [trip('c1', '100', { tripDirection: 1 })],
        );
        expect(groups[0].status).toBe('remaining');
        expect(addedTripIds).toEqual(['c1']);
    });

    it('番号を変えると残りと新しい列車になる', () => {
        const { groups, addedTripIds } = compare(
            [trip('p1', '100')],
            [trip('c1', '200')],
        );
        expect(groups[0].status).toBe('remaining');
        expect(addedTripIds).toEqual(['c1']);
    });

    it('重なる番号の遅いほうだけを入れた', () => {
        const { groups } = compare(
            [
                trip('p1', '100', { firstTime: '06:00:00', contentKey: 'a' }),
                trip('p2', '100', { firstTime: '06:13:00', contentKey: 'b' }),
            ],
            [trip('c2', '100', { firstTime: '06:13:00', contentKey: 'b' })],
        );
        const byPrev = Object.fromEntries(
            groups.map((g) => [g.trips[0].previousTripId, g]),
        );
        expect(byPrev['p1'].status).toBe('remaining');
        expect(byPrev['p2'].status).toBe('same');
        expect(byPrev['p2'].trips[0].currentTripId).toBe('c2');
    });

    it('重なる番号の遅いほうを直して入れた', () => {
        const { groups } = compare(
            [
                trip('p1', '100', {
                    firstStationId: 's1',
                    firstTime: '06:00:00',
                    contentKey: 'a',
                }),
                trip('p2', '100', {
                    firstStationId: 's2',
                    firstTime: '06:13:00',
                    contentKey: 'b',
                }),
            ],
            [
                trip('c2', '100', {
                    firstStationId: 's2',
                    firstTime: '06:05:00',
                    contentKey: 'x',
                }),
            ],
        );
        const byPrev = Object.fromEntries(
            groups.map((g) => [g.trips[0].previousTripId, g]),
        );
        expect(byPrev['p1'].status).toBe('remaining');
        expect(byPrev['p2'].status).toBe('changed');
        expect(byPrev['p2'].trips[0].currentTripId).toBe('c2');
    });

    it('重なる番号の両方を同じだけずらした', () => {
        const { groups } = compare(
            [
                trip('p1', '100', { firstTime: '06:00:00', contentKey: 'a' }),
                trip('p2', '100', { firstTime: '06:20:00', contentKey: 'b' }),
            ],
            [
                trip('c1', '100', { firstTime: '06:05:00', contentKey: 'x' }),
                trip('c2', '100', { firstTime: '06:25:00', contentKey: 'y' }),
            ],
        );
        const pairs = groups.map((g) => [
            g.trips[0].previousTripId,
            g.trips[0].currentTripId,
        ]);
        expect(pairs).toEqual([
            ['p1', 'c1'],
            ['p2', 'c2'],
        ]);
    });

    it('新しい側だけ 2 本ある', () => {
        const { groups, addedTripIds } = compare(
            [trip('p1', '100', { firstTime: '06:00:00', contentKey: 'k' })],
            [
                trip('c1', '100', { firstTime: '06:00:00', contentKey: 'k' }),
                trip('c2', '100', { firstTime: '07:00:00', contentKey: 'x' }),
            ],
        );
        expect(groups[0].trips[0].currentTripId).toBe('c1');
        expect(addedTripIds).toEqual(['c2']);
    });

    it('グループの一部だけ入れた', () => {
        const { groups } = compare(
            [
                trip('p1', '100', { tripBlockId: 'g' }),
                trip('p2', '200', { tripBlockId: 'g' }),
            ],
            [trip('c1', '100')],
        );
        expect(groups).toHaveLength(1);
        expect(groups[0].status).toBe('partial');
    });

    it('残りを全部対象外にした', () => {
        const { groups } = compare(
            [
                trip('p1', '100', { tripBlockId: 'g' }),
                trip('p2', '200', { tripBlockId: 'g' }),
            ],
            [trip('c1', '100')],
            ['p2'],
        );
        expect(groups[0].status).toBe('dismissed');
    });

    it('対象外が一部でも、残りがあれば一部', () => {
        const { groups } = compare(
            [
                trip('p1', '100', { tripBlockId: 'g' }),
                trip('p2', '200', { tripBlockId: 'g' }),
            ],
            [],
            ['p2'],
        );
        expect(groups[0].status).toBe('partial');
    });

    it('印があっても相手があれば相手を使う', () => {
        const { groups } = compare(
            [trip('p1', '100')],
            [trip('c1', '100')],
            ['p1'],
        );
        expect(groups[0].status).toBe('same');
        expect(groups[0].trips[0].dismissed).toBe(false);
    });

    it('グループの向きは始発の早い列車で決まる', () => {
        const { groups } = compare(
            [
                trip('p1', '100', {
                    tripBlockId: 'g',
                    tripDirection: 1,
                    firstTime: '06:00:00',
                }),
                trip('p2', '200', {
                    tripBlockId: 'g',
                    tripDirection: 0,
                    firstTime: '07:00:00',
                }),
            ],
            [],
        );
        expect(groups[0].tripDirection).toBe(1);
        expect(groups[0].trips.map((t) => t.previousTripId)).toEqual([
            'p1',
            'p2',
        ]);
    });

    it('翌日の 0 時台は 23 時台より後', () => {
        const { groups } = compare(
            [
                trip('p2', '200', { firstDays: 2, firstTime: '00:10:00' }),
                trip('p1', '100', { firstDays: 1, firstTime: '23:50:00' }),
            ],
            [],
        );
        expect(groups.map((g) => g.trips[0].previousTripId)).toEqual([
            'p1',
            'p2',
        ]);
    });

    it('始発の時刻が無い列車は最後', () => {
        const { groups } = compare(
            [
                trip('p1', '100', { firstDays: null, firstTime: null }),
                trip('p2', '200', { firstTime: '06:00:00' }),
            ],
            [],
        );
        expect(groups.map((g) => g.trips[0].previousTripId)).toEqual([
            'p2',
            'p1',
        ]);
    });
});

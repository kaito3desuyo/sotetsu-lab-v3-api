import type { ItinerarySegment } from '../domain/itinerary-link-rule.domain.js';
import type { SpecialDayReader } from '../../calendar/usecase/special-day.reader.js';
import { DaySegmentFilter } from './day-segment.filter.js';

const seg = (
    id: string,
    tripCalendarId: string,
    tripCalendarSpecial: boolean,
): ItinerarySegment => ({
    id,
    tripId: `t-${id}`,
    tripBlockId: `b-${id}`,
    operationId: 'o',
    operationNumber: '11',
    startStationId: 'a',
    endStationId: 'b',
    startSeconds: 0,
    endSeconds: 1,
    nextTripOperationListId: null,
    operationCalendarId: 'P',
    tripCalendarId,
    tripCalendarSpecial,
});

describe('DaySegmentFilter', () => {
    const load = vi.fn();
    const filter = new DaySegmentFilter({
        load,
    } as unknown as SpecialDayReader);
    const segments = [
        seg('p', 'P', false),
        seg('s', 'S', true),
        seg('t', 'T', true),
        seg('c', 'C', false),
    ];
    const ids = (list: ItinerarySegment[]) => list.map((o) => o.id);

    beforeEach(() => vi.clearAllMocks());

    it('臨時が当たっていない日は定期の日の決まりで絞り、SpecialDayReader を呼ばない', async () => {
        const result = await filter.apply(segments, { specialCalendarIds: [] });
        expect(ids(result)).toEqual(['p', 'c']);
        expect(load).not.toHaveBeenCalled();
    });

    it('臨時 S が 1 つなら S の scope で絞る（S の列車は残り、S が運休させる C とほかの T は外れる）', async () => {
        load.mockResolvedValue({
            id: 'S',
            kind: 'special',
            parentCalendarIds: ['P'],
            operationMode: 'append',
            cancelledCalendarIds: ['C'],
        });
        const result = await filter.apply(segments, {
            specialCalendarIds: ['S'],
        });
        expect(load).toHaveBeenCalledWith('S');
        expect(ids(result)).toEqual(['p', 's']);
    });

    it('臨時 S の日は、S が運休させた区間を「次」に指す区間を S の写しへ付け替えて返す', async () => {
        load.mockResolvedValue({
            id: 'S',
            kind: 'special',
            parentCalendarIds: ['P'],
            operationMode: 'append',
            cancelledCalendarIds: ['C'],
        });
        const before = {
            ...seg('p', 'P', false),
            nextTripOperationListId: 'c',
        };
        const result = await filter.apply(
            [before, seg('c', 'C', false), seg('s', 'S', true)],
            { specialCalendarIds: ['S'] },
        );
        expect(ids(result)).toEqual(['p', 's']);
        expect(result[0].nextTripOperationListId).toBe('s');
    });

    it('臨時が 2 つ以上なら絞らない', async () => {
        const result = await filter.apply(segments, {
            specialCalendarIds: ['S', 'T'],
        });
        expect(result).toBe(segments);
        expect(load).not.toHaveBeenCalled();
    });

    it('applyTo は区間でない行にも同じ決まりを当て、元の行を元の順で返す', async () => {
        const rows = segments.map((segment) => ({ row: segment.id, segment }));
        const result = await filter.applyTo(
            rows,
            { specialCalendarIds: [] },
            (r) => r.segment,
        );
        expect(result.map((r) => r.row)).toEqual(['p', 'c']);
        expect(result[0]).toBe(rows[0]);
    });

    it('resolveRule は日付から絞り方を 1 か所で選ぶ（0 件は定期・1 件はその臨時・2 件以上は絞らない）', async () => {
        load.mockResolvedValue({
            id: 'S',
            kind: 'special',
            parentCalendarIds: ['P'],
            operationMode: 'append',
            cancelledCalendarIds: ['C'],
        });
        expect(await filter.resolveRule({ specialCalendarIds: [] })).toEqual({
            kind: 'regular',
        });
        expect(await filter.resolveRule({ specialCalendarIds: ['S'] })).toEqual(
            {
                kind: 'special',
                scope: { specialCalendarId: 'S', cancelledCalendarIds: ['C'] },
            },
        );
        expect(
            await filter.resolveRule({ specialCalendarIds: ['S', 'T'] }),
        ).toEqual({ kind: 'unfiltered' });
    });
});

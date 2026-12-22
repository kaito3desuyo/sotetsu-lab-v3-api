import { UseCaseError } from '../../../core/classes/custom-error.js';
import type { SpecialDaySource } from '../domain/special-day.js';
import type { CalendarQuery } from '../infrastructure/queries/calendar.query.js';
import { SpecialDayReader } from './special-day.reader.js';

describe('SpecialDayReader', () => {
    function build(source: SpecialDaySource | null) {
        const findOneSpecialDaySource = vi.fn().mockResolvedValue(source);
        const reader = new SpecialDayReader({
            findOneSpecialDaySource,
        } as unknown as CalendarQuery);
        return { reader, findOneSpecialDaySource };
    }

    const base: SpecialDaySource = {
        id: 'S',
        kind: 'special',
        parentCalendarIds: ['p1'],
        operationMode: 'append',
        cancelledCalendarIds: ['c1'],
    };

    it('カレンダーが無ければ UseCaseError', async () => {
        const { reader } = build(null);
        await expect(reader.load('S')).rejects.toThrow(UseCaseError);
    });

    it('臨時でなければ UseCaseError', async () => {
        const { reader } = build({ ...base, kind: 'regular' });
        await expect(reader.load('S')).rejects.toThrow(UseCaseError);
    });

    it('臨時なら材料をそのまま返す', async () => {
        const { reader, findOneSpecialDaySource } = build(base);
        await expect(reader.load('S')).resolves.toEqual(base);
        expect(findOneSpecialDaySource).toHaveBeenCalledWith({ id: 'S' });
    });
});

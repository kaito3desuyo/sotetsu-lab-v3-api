import { CalendarDateModel } from '../models/calendar-date.model.js';
import { CalendarParentModel } from '../models/calendar-parent.model.js';
import { CalendarSpecialSettingModel } from '../models/calendar-special-setting.model.js';
import { TripModel } from '../../../trip/infrastructure/models/trip.model.js';
import { SpecialTimetableQuery } from './special-timetable.query.js';

function fakeQb(result: unknown) {
    const qb: Record<string, ReturnType<typeof vi.fn>> = {};
    for (const name of [
        'innerJoin',
        'select',
        'addSelect',
        'where',
        'andWhere',
        'orderBy',
        'addOrderBy',
    ]) {
        qb[name] = vi.fn().mockReturnValue(qb);
    }
    qb.getMany = vi.fn().mockResolvedValue(result);
    qb.getRawMany = vi.fn().mockResolvedValue(result);
    return qb;
}

describe('SpecialTimetableQuery', () => {
    function build(calendars: unknown[]) {
        const calendarQb = fakeQb(calendars);
        const byModel = new Map<unknown, ReturnType<typeof fakeQb>>([
            [
                CalendarSpecialSettingModel,
                fakeQb([
                    { calendarId: 'sp1', operationMode: 'append' },
                    { calendarId: 'sp2', operationMode: 'replace' },
                ]),
            ],
            [
                CalendarParentModel,
                fakeQb([
                    { calendarId: 'sp1', parentCalendarId: 'r1' },
                    { calendarId: 'sp1', parentCalendarId: 'r2' },
                    { calendarId: 'sp2', parentCalendarId: 'r1' },
                ]),
            ],
            [
                CalendarDateModel,
                fakeQb([
                    { calendarId: 'sp1', date: '2027-03-20' },
                    { calendarId: 'sp1', date: '2027-03-21' },
                ]),
            ],
            [TripModel, fakeQb([{ tripId: 't1', specialId: 'sp2' }])],
        ]);
        const repository = {
            createQueryBuilder: vi.fn().mockReturnValue(calendarQb),
            manager: {
                createQueryBuilder: vi.fn((model: unknown) =>
                    byModel.get(model),
                ),
            },
        };
        return {
            query: new SpecialTimetableQuery(repository as never),
            calendarQb,
            byModel,
        };
    }

    const row = (id: string) => ({
        id,
        serviceId: 's',
        calendarName: `name-${id}`,
        startDate: '2027-01-01',
        endDate: null,
    });

    it('findMany は臨時を、親・運転日・置き換えた列車つきで返す', async () => {
        const { query, calendarQb } = build([row('sp1'), row('sp2')]);

        const result = await query.findMany({ parentCalendarId: 'r1' });

        expect(result).toEqual([
            {
                ...row('sp1'),
                parentCalendarIds: ['r1', 'r2'],
                operationMode: 'append',
                operatingDates: ['2027-03-20', '2027-03-21'],
                replacedTripIds: [],
            },
            {
                ...row('sp2'),
                parentCalendarIds: ['r1'],
                operationMode: 'replace',
                operatingDates: [],
                replacedTripIds: ['t1'],
            },
        ]);
        expect(calendarQb.andWhere).toHaveBeenCalledTimes(1);
    });

    it('置き換えた列車は type1 の運転日だけを読む', async () => {
        const { query, byModel } = build([row('sp1')]);
        await query.findMany({});
        expect(byModel.get(CalendarDateModel)?.andWhere).toHaveBeenCalledWith(
            'cd.exceptionType = :type',
            { type: 1 },
        );
    });

    it('findOneById は id で絞り、無ければ null', async () => {
        const { query, calendarQb } = build([]);
        expect(await query.findOneById('x')).toBeNull();
        expect(calendarQb.andWhere).toHaveBeenCalledWith('c.id = :id', {
            id: 'x',
        });
    });

    it('findOneById は 1 件返す', async () => {
        const { query } = build([row('sp1')]);
        const dto = await query.findOneById('sp1');
        expect(dto?.id).toBe('sp1');
        expect(dto?.parentCalendarIds).toEqual(['r1', 'r2']);
    });
});

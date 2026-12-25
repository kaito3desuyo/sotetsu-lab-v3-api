import { BadRequestException } from '@nestjs/common';
import type { CalendarQuery } from '../infrastructure/queries/calendar.query.js';
import type { SpecialTimetableQuery } from '../infrastructure/queries/special-timetable.query.js';
import { CalendarV3Service } from './calendar.v3.service.js';

const calendar = {
    id: 'c1',
    serviceId: 's1',
    calendarName: '平日',
    monday: true,
    endDate: null,
};

describe('CalendarV3Service - fields', () => {
    const query = {
        findManyByServiceName: vi.fn(),
        findOneById: vi.fn(),
        findOneBySpecificDate: vi.fn(),
        findManyActiveBySpecificDate: vi.fn(),
        findKindById: vi.fn(),
        findOneSpecialDaySource: vi.fn(),
        findManyRegular: vi.fn(),
        findHolidaySources: vi.fn(),
    };
    const special = { findOneById: vi.fn() };
    const service = new CalendarV3Service(
        query as unknown as CalendarQuery,
        special as unknown as SpecialTimetableQuery,
    );

    beforeEach(() => {
        vi.clearAllMocks();
        query.findManyByServiceName.mockResolvedValue([calendar]);
        query.findOneById.mockResolvedValue(calendar);
        query.findOneBySpecificDate.mockResolvedValue(calendar);
        query.findKindById.mockResolvedValue('regular');
        special.findOneById.mockResolvedValue(null);
    });

    it('1 件: 臨時でなければ kind を足すだけ（既存の項目はそのまま）', async () => {
        const result = await service.findOne({ id: 'c1' });
        expect(result).toEqual({ ...calendar, kind: 'regular' });
    });

    it('1 件: 臨時なら kind=special と臨時の詳細を足す', async () => {
        special.findOneById.mockResolvedValue({
            id: 'c1',
            parentCalendarIds: ['p1'],
            operationMode: 'append',
            operatingDates: ['2027-03-20'],
            replacedTripIds: [],
        });
        const result = await service.findOne({ id: 'c1' });
        expect(result).toEqual({
            ...calendar,
            kind: 'special',
            parentCalendarIds: ['p1'],
            operationMode: 'append',
            operatingDates: ['2027-03-20'],
            replacedTripIds: [],
        });
    });

    it('1 件: 運休日つきなら kind=cancellable と親のダイヤを足す（編集画面が親の運用を出すのに使う）', async () => {
        query.findKindById.mockResolvedValue('cancellable');
        query.findOneSpecialDaySource.mockResolvedValue({
            id: 'c1',
            kind: 'cancellable',
            parentCalendarIds: ['p1'],
            operationMode: null,
            cancelledCalendarIds: [],
        });
        const result = await service.findOne({ id: 'c1' });
        expect(result).toEqual({
            ...calendar,
            kind: 'cancellable',
            parentCalendarIds: ['p1'],
        });
        expect(query.findOneSpecialDaySource).toHaveBeenCalledWith({
            id: 'c1',
        });
    });

    it('1 件: 定期なら親は読まない', async () => {
        await service.findOne({ id: 'c1' });
        expect(query.findOneSpecialDaySource).not.toHaveBeenCalled();
    });

    it('1 件: fields があれば kind は足さない', async () => {
        const result = await service.findOne({
            id: 'c1',
            fields: { calendar: 'calendarName' },
        });
        expect(result).toEqual({ id: 'c1', calendarName: '平日' });
        expect(special.findOneById).not.toHaveBeenCalled();
    });

    it('1 件: 無ければ null', async () => {
        query.findOneById.mockResolvedValue(null);
        expect(await service.findOne({ id: 'x' })).toBeNull();
    });

    it('一覧: 指定が無ければ今の応答をそのまま返す', async () => {
        const result = await service.findMany({ serviceName: '相鉄線' });

        expect(query.findManyByServiceName).toHaveBeenCalledWith({
            serviceName: '相鉄線',
        });
        expect(result).toEqual([calendar]);
    });

    it('一覧: fields[calendar] の項目と id だけを返し、null は省く', async () => {
        const result = await service.findMany({
            fields: { calendar: 'calendarName,endDate' },
        });

        expect(result).toEqual([{ id: 'c1', calendarName: '平日' }]);
    });

    it('一覧: include は空でも 400 で、query を呼ばない', async () => {
        await expect(service.findMany({ include: '' })).rejects.toThrow(
            new BadRequestException('この口は include を指定できない'),
        );
        expect(query.findManyByServiceName).not.toHaveBeenCalled();
    });

    it('一覧: 木に無い項目は 400', async () => {
        await expect(
            service.findMany({ fields: { calendar: 'password' } }),
        ).rejects.toThrow(
            new BadRequestException(
                'fields[calendar] に指定できない項目: password',
            ),
        );
    });

    it(':id: fields で削り、見つからなければ null のまま', async () => {
        await expect(
            service.findOne({ id: 'c1', fields: { calendar: 'monday' } }),
        ).resolves.toEqual({ id: 'c1', monday: true });

        query.findOneById.mockResolvedValue(null);
        await expect(
            service.findOne({ id: 'x', fields: { calendar: 'monday' } }),
        ).resolves.toBeNull();
        expect(query.findOneById).toHaveBeenLastCalledWith({ id: 'x' });
    });

    it('as/of: fields で削り、見つからなければ undefined のまま', async () => {
        await expect(
            service.findOneBySpecificDate({
                date: '2026-10-25',
                fields: { calendar: 'calendarName' },
            }),
        ).resolves.toEqual({ id: 'c1', calendarName: '平日' });

        query.findOneBySpecificDate.mockResolvedValue(undefined);
        await expect(
            service.findOneBySpecificDate({
                date: '2026-10-25',
                fields: { calendar: 'calendarName' },
            }),
        ).resolves.toBeUndefined();
        expect(query.findOneBySpecificDate).toHaveBeenLastCalledWith({
            date: '2026-10-25',
        });
    });

    it('その日に有効な一覧: query の結果をそのまま返す', async () => {
        const active = [{ ...calendar, kind: 'regular' }];
        query.findManyActiveBySpecificDate.mockResolvedValue(active);
        await expect(
            service.findManyActiveBySpecificDate({ date: '2027-03-20' }),
        ).resolves.toBe(active);
        expect(query.findManyActiveBySpecificDate).toHaveBeenCalledWith({
            date: '2027-03-20',
        });
    });

    it('findManyRegular は query の結果をそのまま返す', async () => {
        const list = [{ id: 'r1', dayPattern: 'weekday' }];
        query.findManyRegular.mockResolvedValue(list);
        expect(await service.findManyRegular()).toBe(list);
    });

    it('findHolidays は期間の元データを alignHolidays にかける', async () => {
        query.findHolidaySources.mockResolvedValue({
            calendars: [
                {
                    id: 'w',
                    dayPattern: 'weekday',
                    startDate: '2026-03-14',
                    endDate: null,
                },
                {
                    id: 'h',
                    dayPattern: 'holiday',
                    startDate: '2026-03-14',
                    endDate: null,
                },
            ],
            rows: [
                {
                    calendarId: 'w',
                    calendarDateId: 'a',
                    date: '2027-03-22',
                    exceptionType: 2,
                    memo: '春分',
                },
                {
                    calendarId: 'h',
                    calendarDateId: 'b',
                    date: '2027-03-22',
                    exceptionType: 1,
                    memo: null,
                },
            ],
        });
        const result = await service.findHolidays({
            from: '2027-01-01',
            to: '2027-12-31',
        });
        expect(query.findHolidaySources).toHaveBeenCalledWith({
            from: '2027-01-01',
            to: '2027-12-31',
        });
        expect(result).toHaveLength(1);
        expect(result[0]).toMatchObject({
            date: '2027-03-22',
            status: 'aligned',
            weekdayCalendarId: 'w',
            holidayCalendarId: 'h',
        });
    });
});

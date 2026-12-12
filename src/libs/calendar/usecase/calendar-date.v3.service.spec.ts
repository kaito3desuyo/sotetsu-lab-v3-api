import type { Mock } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { UseCaseError } from '../../../core/classes/custom-error.js';
import { UniqueEntityId } from '../../../core/classes/unique-entity-id.js';
import { CdnInvalidation } from '../../../core/modules/cdn-invalidation/cdn-invalidation.js';
import { SharedCache } from '../../../core/modules/shared-cache/shared-cache.js';
import { SocketSignal } from '../../../core/modules/socket-signal/socket-signal.js';
import { TripCalendarCommand } from '../../trip/infrastructure/commands/trip-calendar.command.js';
import {
    CancellableCalendar,
    RegularCalendar,
} from '../domain/calendar.domain.js';
import {
    TimetablePolicy,
    type TimetableSnapshot,
} from '../domain/timetable-policy.domain.js';
import { CalendarDateCommand } from '../infrastructure/command/calendar-date.command.js';
import { CalendarDateQuery } from '../infrastructure/queries/calendar-date.query.js';
import { CalendarRepository } from '../infrastructure/repositories/calendar.repository.js';
import { CalendarDateV3Service } from './calendar-date.v3.service.js';
import { TimetableSnapshotLoader } from './timetable-snapshot.loader.js';

describe('CalendarDateV3Service', () => {
    let service: CalendarDateV3Service;
    let findMany: Mock;
    let findRowById: Mock;
    let findRowByKey: Mock;
    let setMemo: Mock;
    let findById: Mock;
    let save: Mock;
    let load: Mock;
    let sharedInvalidate: Mock;
    let socketSend: Mock;
    let mockInvalidate: Mock;
    let snapshot: TimetableSnapshot;
    const manager = {
        tag: 'manager',
        query: vi.fn(async () => undefined),
    };

    beforeEach(async () => {
        findMany = vi.fn();
        findRowById = vi.fn();
        findRowByKey = vi.fn();
        setMemo = vi.fn();
        findById = vi.fn();
        save = vi.fn();
        load = vi.fn(async () => snapshot);
        sharedInvalidate = vi.fn().mockResolvedValue(undefined);
        socketSend = vi.fn().mockResolvedValue(undefined);
        snapshot = {
            regulars: [],
            specials: [],
            cancellables: [],
            operationNumbers: new Map(),
            tripCalendarIds: new Map(),
        };
        mockInvalidate = vi.fn().mockResolvedValue(undefined);

        const module: TestingModule = await Test.createTestingModule({
            providers: [
                CalendarDateV3Service,
                { provide: CalendarDateQuery, useValue: { findMany } },
                {
                    provide: CalendarDateCommand,
                    useValue: { findRowById, findRowByKey, setMemo },
                },
                {
                    provide: DataSource,
                    useValue: {
                        transaction: vi.fn(
                            async (cb: (m: unknown) => unknown) => cb(manager),
                        ),
                    },
                },
                {
                    provide: CalendarRepository,
                    useValue: { findById, save, delete: vi.fn() },
                },
                { provide: TimetableSnapshotLoader, useValue: { load } },
                {
                    provide: TripCalendarCommand,
                    useValue: { moveTrips: vi.fn() },
                },
                {
                    provide: SharedCache,
                    useValue: { invalidate: sharedInvalidate },
                },
                { provide: SocketSignal, useValue: { send: socketSend } },
                {
                    provide: CdnInvalidation,
                    useValue: { invalidate: mockInvalidate },
                },
            ],
        }).compile();

        service = module.get<CalendarDateV3Service>(CalendarDateV3Service);

        // 今は 2026-10-27 04:30（運行日は 10-27）
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-10-27T04:30:00+09:00'));
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it('findMany は CalendarDateQuery.findMany に委譲する', async () => {
        findMany.mockResolvedValue([{ id: 'a' }]);

        const result = await service.findMany({ calendarId: 'calendar-1' });

        expect(findMany).toHaveBeenCalledWith({ calendarId: 'calendar-1' });
        expect(result).toEqual([{ id: 'a' }]);
    });

    describe('create / deleteOneById（カレンダーの決まりを通す）', () => {
        const REGULAR = '11111111-1111-4111-8111-111111111111';
        const regular = () =>
            RegularCalendar.reconstruct(
                {
                    serviceId: 's',
                    calendarName: '土休日',
                    rule: {
                        sunday: true,
                        monday: false,
                        tuesday: false,
                        wednesday: false,
                        thursday: false,
                        friday: false,
                        saturday: true,
                        startDate: '2026-01-01',
                        endDate: null,
                    },
                    rows: [{ date: '2027-01-01', exceptionType: 1 }],
                },
                new UniqueEntityId(REGULAR),
            );
        const rowDto = {
            id: 'row-1',
            calendarId: REGULAR,
            date: '2027-07-20',
            exceptionType: 1,
        };

        it('定期への create は replaceRegularRows を通し、親と子の運休日つきのタグで失効する', async () => {
            const calendar = regular();
            snapshot.regulars = [calendar];
            findById.mockResolvedValue(calendar);
            findRowByKey.mockResolvedValue(rowDto);
            const spy = vi
                .spyOn(TimetablePolicy, 'replaceRegularRows')
                .mockReturnValue({
                    saved: [calendar],
                    deleted: [],
                    tripMoves: [],
                    touchedCalendarIds: [REGULAR, 'Cancellable-1'],
                });

            const result = await service.create({
                calendarId: REGULAR,
                date: '2027-07-20',
                exceptionType: 1,
            });

            expect(spy).toHaveBeenCalledWith(snapshot, REGULAR, [
                { date: '2027-01-01', exceptionType: 1 },
                { date: '2027-07-20', exceptionType: 1 },
            ]);
            expect(load).toHaveBeenCalledWith(manager, [REGULAR], {
                dates: ['2027-07-20'],
            });
            expect(save).toHaveBeenCalledWith(manager, calendar);
            expect(result).toEqual(rowDto);
            expect(mockInvalidate).toHaveBeenCalledTimes(1);
            expect(mockInvalidate).toHaveBeenCalledWith({
                tags: [`calendar:${REGULAR}`, 'calendar:cancellable-1'],
            });
            expect(sharedInvalidate).toHaveBeenCalledTimes(1);
            expect(socketSend).toHaveBeenCalledWith({ type: 'timetable' });
            expect(setMemo).not.toHaveBeenCalled();
        });

        it('create でメモがあれば書く', async () => {
            const calendar = regular();
            snapshot.regulars = [calendar];
            findById.mockResolvedValue(calendar);
            findRowByKey.mockResolvedValue({ ...rowDto, memo: 'めも' });

            await service.create({
                calendarId: REGULAR,
                date: '2027-07-20',
                exceptionType: 1,
                memo: 'めも',
            });

            expect(setMemo).toHaveBeenCalledWith(
                manager,
                { calendarId: REGULAR, date: '2027-07-20' },
                'めも',
            );
        });

        it('create で空文字のメモも、そのまま書く（以前と同じ素通し）', async () => {
            const calendar = regular();
            snapshot.regulars = [calendar];
            findById.mockResolvedValue(calendar);
            findRowByKey.mockResolvedValue({ ...rowDto, memo: '' });

            await service.create({
                calendarId: REGULAR,
                date: '2027-07-20',
                exceptionType: 1,
                memo: '',
            });

            expect(setMemo).toHaveBeenCalledWith(
                manager,
                { calendarId: REGULAR, date: '2027-07-20' },
                '',
            );
        });

        it('create で過ぎた日なら sighting-date のタグも足す', async () => {
            const calendar = regular();
            snapshot.regulars = [calendar];
            findById.mockResolvedValue(calendar);
            findRowByKey.mockResolvedValue(rowDto);

            await service.create({
                calendarId: REGULAR,
                date: '2026-10-26',
                exceptionType: 1,
            });

            expect(mockInvalidate).toHaveBeenCalledWith({
                tags: [`calendar:${REGULAR}`, 'sighting-date:2026-10-26'],
            });
        });

        it('create で同じ日の行があれば 422', async () => {
            const calendar = regular();
            snapshot.regulars = [calendar];
            findById.mockResolvedValue(calendar);

            await expect(
                service.create({
                    calendarId: REGULAR,
                    date: '2027-01-01',
                    exceptionType: 2,
                }),
            ).rejects.toBeInstanceOf(UseCaseError);
            expect(save).not.toHaveBeenCalled();
            expect(mockInvalidate).not.toHaveBeenCalled();
        });

        it('臨時・運休日つきへの create は 422 で、読み込みも失効もしない', async () => {
            findById.mockResolvedValue(
                CancellableCalendar.reconstruct(
                    {
                        serviceId: 's',
                        calendarName: 'c',
                        rule: regular().props.rule,
                        rows: [],
                        parentId: REGULAR,
                        sourceSpecialIds: [],
                    },
                    new UniqueEntityId('22222222-2222-4222-8222-222222222222'),
                ),
            );
            await expect(
                service.create({
                    calendarId: '22222222-2222-4222-8222-222222222222',
                    date: '2027-07-20',
                    exceptionType: 1,
                }),
            ).rejects.toBeInstanceOf(UseCaseError);
            expect(load).not.toHaveBeenCalled();
            expect(save).not.toHaveBeenCalled();
            expect(mockInvalidate).not.toHaveBeenCalled();
        });

        it('定期の deleteOneById は行を除いた rows で replaceRegularRows を通す', async () => {
            const calendar = regular();
            snapshot.regulars = [calendar];
            findRowById.mockResolvedValue({
                id: 'row-1',
                calendarId: REGULAR,
                date: '2027-01-01',
            });
            findById.mockResolvedValue(calendar);
            const spy = vi
                .spyOn(TimetablePolicy, 'replaceRegularRows')
                .mockReturnValue({
                    saved: [calendar],
                    deleted: [],
                    tripMoves: [],
                    touchedCalendarIds: [REGULAR],
                });

            await service.deleteOneById({ id: 'row-1' });

            expect(spy).toHaveBeenCalledWith(snapshot, REGULAR, []);
            expect(mockInvalidate).toHaveBeenCalledWith({
                tags: [`calendar:${REGULAR}`],
            });
        });

        it('deleteOneById で行が無ければ 422', async () => {
            findRowById.mockResolvedValue(null);
            await expect(
                service.deleteOneById({ id: 'nope' }),
            ).rejects.toBeInstanceOf(UseCaseError);
            expect(mockInvalidate).not.toHaveBeenCalled();
        });

        it('決まりが投げたら失効しない', async () => {
            const calendar = regular();
            snapshot.regulars = [calendar];
            findById.mockResolvedValue(calendar);
            vi.spyOn(TimetablePolicy, 'replaceRegularRows').mockImplementation(
                () => {
                    throw new UseCaseError('だめ', {});
                },
            );
            await expect(
                service.create({
                    calendarId: REGULAR,
                    date: '2027-07-20',
                    exceptionType: 1,
                }),
            ).rejects.toBeInstanceOf(UseCaseError);
            expect(save).not.toHaveBeenCalled();
            expect(mockInvalidate).not.toHaveBeenCalled();
            expect(socketSend).not.toHaveBeenCalled();
        });
    });

    it('findMany は fields[calendarDate] の項目と id だけを返す', async () => {
        findMany.mockResolvedValue([
            { id: 'a', date: '2026-11-03', exceptionType: 1, memo: null },
        ]);

        const result = await service.findMany({
            calendarId: 'calendar-1',
            fields: { calendarDate: 'date,memo' },
        });

        expect(findMany).toHaveBeenCalledWith({ calendarId: 'calendar-1' });
        expect(result).toEqual([{ id: 'a', date: '2026-11-03' }]);
    });

    it('findMany は include を 400 にし、query を呼ばない', async () => {
        await expect(service.findMany({ include: '' })).rejects.toThrow(
            new BadRequestException('この口は include を指定できない'),
        );
        expect(findMany).not.toHaveBeenCalled();
    });
});

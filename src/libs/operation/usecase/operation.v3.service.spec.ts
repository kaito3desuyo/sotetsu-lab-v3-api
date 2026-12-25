import type { MockedFunction } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { UseCaseError } from '../../../core/classes/custom-error.js';
import { UnexpectedError } from '../../../core/classes/unexpected-error.js';
import type { SpecialDaySource } from '../../calendar/domain/special-day.js';
import { DailyTimetableReader } from '../../calendar/usecase/daily-timetable.reader.js';
import { SpecialDayReader } from '../../calendar/usecase/special-day.reader.js';
import { ItinerarySegmentReader } from './itinerary-segment.reader.js';
import { OperationCurrentPositionReader } from './operation-current-position.reader.js';
import { OperationQuery } from '../infrastructure/queries/operation.query.js';
import { OperationDetailsDto } from './dtos/operation-details.dto.js';
import { OperationWithTripsDto } from './dtos/operation-with-trips.dto.js';
import { DaySegmentFilter } from './day-segment.filter.js';
import { OperationV3Service } from './operation.v3.service.js';

type AnyMock = MockedFunction<(...args: any[]) => any>;

const mockOperationQuery = {
    findManyByCalendarId: vi.fn() as AnyMock,
    findManyByCalendarIds: vi.fn() as AnyMock,
    findManyBySpecificPeriod: vi.fn() as AnyMock,
    findManyBySpecificPeriodWithSelection: vi.fn() as AnyMock,
    findOneWithTrips: vi.fn() as AnyMock,
    findOneWithTripsWithSelection: vi.fn() as AnyMock,
    findOneForCurrentPosition: vi.fn() as AnyMock,
    findManyForCurrentPosition: vi.fn() as AnyMock,
    findManyWithTrips: vi.fn() as AnyMock,
    findManyWithTripsWithSelection: vi.fn() as AnyMock,
    findCalendarIdByOperationIds: vi.fn() as AnyMock,
};

const mockOperationCurrentPositionReader = {
    findManyForCurrentPosition: vi.fn() as AnyMock,
};

const mockItinerarySegmentReader = {
    findManyByCalendarId: vi.fn() as AnyMock,
    findManyByCalendarIds: vi.fn() as AnyMock,
};

const mockDailyTimetableReader = {
    resolve: vi.fn() as AnyMock,
};

const mockSpecialDayReader = {
    load: vi.fn() as AnyMock,
    findSpecialCalendarIds: vi.fn() as AnyMock,
};

async function buildService(): Promise<OperationV3Service> {
    const module: TestingModule = await Test.createTestingModule({
        providers: [
            OperationV3Service,
            { provide: OperationQuery, useValue: mockOperationQuery },
            {
                provide: ItinerarySegmentReader,
                useValue: mockItinerarySegmentReader,
            },
            {
                provide: OperationCurrentPositionReader,
                useValue: mockOperationCurrentPositionReader,
            },
            {
                provide: DailyTimetableReader,
                useValue: mockDailyTimetableReader,
            },
            { provide: SpecialDayReader, useValue: mockSpecialDayReader },
            DaySegmentFilter,
        ],
    }).compile();

    return module.get<OperationV3Service>(OperationV3Service);
}

describe('OperationV3Service', () => {
    let service: OperationV3Service;

    beforeEach(async () => {
        vi.clearAllMocks();
        service = await buildService();
    });

    describe('findManyByCalendarId', () => {
        it('calendarId を OperationQuery に渡してそのまま返す', async () => {
            const expected: OperationDetailsDto[] = [
                { operationId: 'op-1' } as OperationDetailsDto,
            ];
            mockOperationQuery.findManyByCalendarId.mockResolvedValue(expected);

            const result = await service.findManyByCalendarId({
                calendarId: 'cal-1',
            });

            expect(
                mockOperationQuery.findManyByCalendarId,
            ).toHaveBeenCalledWith({ calendarId: 'cal-1' });
            expect(result).toBe(expected);
        });

        it('fields[operation] の項目と id だけを返す。operationId は挙げたときだけ', async () => {
            mockOperationQuery.findManyByCalendarId.mockResolvedValue([
                {
                    id: 'o1',
                    operationId: 'o1',
                    calendarId: 'c1',
                    operationNumber: '11',
                },
            ]);

            await expect(
                service.findManyByCalendarId({
                    calendarId: 'c1',
                    fields: { operation: 'operationNumber' },
                }),
            ).resolves.toEqual([{ id: 'o1', operationNumber: '11' }]);
            await expect(
                service.findManyByCalendarId({
                    calendarId: 'c1',
                    fields: { operation: 'operationId' },
                }),
            ).resolves.toEqual([{ id: 'o1', operationId: 'o1' }]);
            expect(
                mockOperationQuery.findManyByCalendarId,
            ).toHaveBeenCalledWith({ calendarId: 'c1' });
        });

        it('include は 400 で、query を呼ばない', async () => {
            await expect(
                service.findManyByCalendarId({ calendarId: 'c1', include: '' }),
            ).rejects.toThrow(
                new BadRequestException('この口は include を指定できない'),
            );
            expect(
                mockOperationQuery.findManyByCalendarId,
            ).not.toHaveBeenCalled();
        });
    });

    describe('findManyBySpecificPeriod', () => {
        it('start / end を OperationQuery に渡してそのまま返す', async () => {
            const expected: OperationDetailsDto[] = [
                { operationId: 'op-2' } as OperationDetailsDto,
            ];
            mockOperationQuery.findManyBySpecificPeriod.mockResolvedValue(
                expected,
            );

            const result = await service.findManyBySpecificPeriod({
                start: '2024-01-01',
                end: '2024-01-31',
            });

            expect(
                mockOperationQuery.findManyBySpecificPeriod,
            ).toHaveBeenCalledWith({
                start: '2024-01-01',
                end: '2024-01-31',
            });
            expect(result).toBe(expected);
        });
    });

    describe('findOneWithCurrentPosition', () => {
        const modelOf = (id: string) => ({
            id,
            calendarId: 'cal-1',
            operationNumber: '11K',
            tripOperationLists: [],
        });

        it('operationId を OperationQuery に渡し、引いた model から現在位置を組み立てて返す', async () => {
            mockOperationQuery.findOneForCurrentPosition.mockResolvedValue(
                modelOf('op-3'),
            );

            const result = await service.findOneWithCurrentPosition({
                operationId: 'op-3',
                searchTime: '2026-10-21T12:00:00+09:00',
            });

            expect(
                mockOperationQuery.findOneForCurrentPosition,
            ).toHaveBeenCalledWith({ operationId: 'op-3' });
            expect(result).toMatchObject({
                operation: { id: 'op-3' },
                prev: null,
                current: null,
                next: null,
            });
        });

        it('searchTime を省略しても現在位置を組み立てる', async () => {
            mockOperationQuery.findOneForCurrentPosition.mockResolvedValue(
                modelOf('op-4'),
            );

            const result = await service.findOneWithCurrentPosition({
                operationId: 'op-4',
            });

            expect(result).toMatchObject({ operation: { id: 'op-4' } });
        });
    });

    describe('findManyWithTrips', () => {
        it('calendarId を OperationQuery に渡し、全運用の列車つきをそのまま返す', async () => {
            const expected = [
                { operation: { operationId: 'op-5' }, trips: [] },
            ] as unknown as OperationWithTripsDto[];
            mockOperationQuery.findManyWithTrips.mockResolvedValue(expected);

            const result = await service.findManyWithTrips({
                calendarId: 'cal-2',
            });

            expect(mockOperationQuery.findManyWithTrips).toHaveBeenCalledWith({
                calendarIds: ['cal-2'],
            });
            expect(result).toBe(expected);
        });

        it('include・fields が無ければ全部入りの口を呼び、選択の口は呼ばない', async () => {
            mockOperationQuery.findManyWithTrips.mockResolvedValue([]);

            await service.findManyWithTrips({ calendarId: 'c1' });

            expect(mockOperationQuery.findManyWithTrips).toHaveBeenCalledWith({
                calendarIds: ['c1'],
            });
            expect(
                mockOperationQuery.findManyWithTripsWithSelection,
            ).not.toHaveBeenCalled();
        });

        it('include があれば選択の口に解釈した指定を渡す', async () => {
            const expected = [{ operation: { id: 'op-1' } }];
            mockOperationQuery.findManyWithTripsWithSelection.mockResolvedValue(
                expected,
            );

            const result = await service.findManyWithTrips({
                calendarId: 'c1',
                include: 'trips.startTime',
            });

            expect(
                mockOperationQuery.findManyWithTripsWithSelection,
            ).toHaveBeenCalledWith(
                { calendarIds: ['c1'] },
                {
                    paths: new Set(['operation', 'trips', 'trips.startTime']),
                    fields: new Map(),
                },
            );
            expect(mockOperationQuery.findManyWithTrips).not.toHaveBeenCalled();
            expect(result).toBe(expected);
        });

        it('指定できない資源は BadRequestException で reject する', async () => {
            await expect(
                service.findManyWithTrips({
                    calendarId: 'c1',
                    fields: { user: 'password' },
                }),
            ).rejects.toBeInstanceOf(BadRequestException);
            expect(
                mockOperationQuery.findManyWithTripsWithSelection,
            ).not.toHaveBeenCalled();
        });
    });

    describe('findAllGroups', () => {
        it('operationNumberCirculateMap を群ごとに集約して返す', () => {
            const result = service.findAllGroups();

            expect(result).toContainEqual({
                groupName: '1群',
                operationNumbers: ['11', '12', '13', '14', '15', '16'],
            });
            expect(result).toContainEqual({
                groupName: '9G群',
                operationNumbers: ['91G', '92G', '93G', '94G', '95G'],
            });
            // 群の数だけ返る（1群/5群/6群/7群/9G群 の 5 群）
            expect(result).toHaveLength(5);
        });
    });

    describe('findManyWithCurrentPosition', () => {
        it('運用 id を OperationQuery にまとめて渡し、model ごとに現在位置を組み立てて返す', async () => {
            mockOperationCurrentPositionReader.findManyForCurrentPosition.mockResolvedValue(
                [
                    {
                        id: 'op-1',
                        calendarId: 'cal-1',
                        operationNumber: '11K',
                        tripOperationLists: [],
                    },
                    {
                        id: 'op-2',
                        calendarId: 'cal-1',
                        operationNumber: '12K',
                        tripOperationLists: [],
                    },
                ],
            );

            const result = await service.findManyWithCurrentPosition({
                operationIds: ['op-1', 'op-2'],
                searchTime: '2026-05-30T15:00:00+09:00',
            });

            expect(
                mockOperationCurrentPositionReader.findManyForCurrentPosition,
            ).toHaveBeenCalledWith({
                operationIds: ['op-1', 'op-2'],
                bypass: undefined,
            });
            expect(result).toMatchObject([
                { operation: { id: 'op-1' }, prev: null },
                { operation: { id: 'op-2' }, prev: null },
            ]);
        });

        it('時刻を指定しなくても、問い合わせ結果が無ければ空配列', async () => {
            mockOperationCurrentPositionReader.findManyForCurrentPosition.mockResolvedValue(
                [],
            );

            const result = await service.findManyWithCurrentPosition({
                operationIds: ['op-1'],
            });

            expect(result).toEqual([]);
        });
    });

    describe('findManyWithCurrentPosition - その日の臨時の決まり（ADR-0032）', () => {
        // 運用 54（ダイヤ P）。定期の 6000（ダイヤ C は運休させる側）、臨時 S の 6000、
        // 別の臨時 T の列車、定期 P の列車
        const tol = (
            id: string,
            tripCalendarId: string,
            departure: string,
            arrival: string,
        ) => ({
            id,
            tripId: `trip-${id}`,
            trip: { id: `trip-${id}`, calendarId: tripCalendarId },
            startTime: { departureDays: 1, departureTime: departure },
            endTime: { arrivalDays: 1, arrivalTime: arrival },
        });
        const operation = (lists: ReturnType<typeof tol>[]) => ({
            id: 'op-54',
            calendarId: 'P',
            operationNumber: '54',
            tripOperationLists: lists,
        });
        const run = async (
            lists: ReturnType<typeof tol>[],
            searchTime: string,
            specialCalendarIds: string[],
        ) => {
            mockOperationCurrentPositionReader.findManyForCurrentPosition.mockResolvedValue(
                [operation(lists)],
            );
            mockDailyTimetableReader.resolve.mockResolvedValue({
                date: 'x',
                specialCalendarIds,
            });
            mockSpecialDayReader.findSpecialCalendarIds.mockResolvedValue(
                new Set(['S', 'T']),
            );
            mockSpecialDayReader.load.mockImplementation(
                async (id: string) => ({
                    id,
                    kind: 'special',
                    parentCalendarIds: ['P'],
                    operationMode: 'append',
                    cancelledCalendarIds: id === 'S' ? ['C'] : [],
                }),
            );
            const [result] = (await service.findManyWithCurrentPosition({
                operationIds: ['op-54'],
                searchTime,
            })) as {
                prev: { id: string } | null;
                current: { id: string } | null;
                next: { id: string } | null;
            }[];
            return {
                prev: result.prev?.id ?? null,
                current: result.current?.id ?? null,
                next: result.next?.id ?? null,
            };
        };

        it('臨時の日は、運休させた定期の列車ではなく臨時の列車が current になる', async () => {
            const result = await run(
                [
                    tol('cancelled', 'C', '04:30:00', '06:00:00'),
                    tol('special', 'S', '04:30:00', '06:00:00'),
                ],
                '2026-04-04T05:00:00+09:00',
                ['S'],
            );
            expect(result).toEqual({
                prev: null,
                current: 'special',
                next: null,
            });
            expect(mockDailyTimetableReader.resolve).toHaveBeenCalledWith(
                '2026-04-04',
            );
        });

        it('臨時の日でも、臨時ダイヤは運用の数によらず 1 回だけ読む', async () => {
            await run(
                [tol('special', 'S', '04:30:00', '06:00:00')],
                '2026-04-04T05:00:00+09:00',
                ['S'],
            );
            mockSpecialDayReader.load.mockClear();
            mockOperationCurrentPositionReader.findManyForCurrentPosition.mockResolvedValue(
                ['op-1', 'op-2', 'op-3'].map((id) => ({
                    ...operation([tol(`${id}-t`, 'S', '04:30:00', '06:00:00')]),
                    id,
                })),
            );
            await service.findManyWithCurrentPosition({
                operationIds: ['op-1', 'op-2', 'op-3'],
                searchTime: '2026-04-04T05:00:00+09:00',
            });
            expect(mockSpecialDayReader.load).toHaveBeenCalledTimes(1);
        });

        it('定期の日は、親の運用に載せた臨時の列車が current にも next にも出ない', async () => {
            const lists = [
                tol('regular', 'P', '04:30:00', '06:00:00'),
                tol('special', 'S', '05:00:00', '06:30:00'),
                tol('special-next', 'S', '07:00:00', '08:00:00'),
            ];
            const during = await run(lists, '2026-04-05T05:30:00+09:00', []);
            expect(during).toEqual({
                prev: null,
                current: 'regular',
                next: null,
            });
            const after = await run(lists, '2026-04-05T06:30:00+09:00', []);
            expect(after).toEqual({
                prev: 'regular',
                current: null,
                next: null,
            });
        });

        it('4 時より前の searchTime は前日の決まりで絞る', async () => {
            const result = await run(
                [
                    tol('cancelled', 'C', '23:00:00', '23:50:00'),
                    tol('special', 'S', '23:00:00', '23:50:00'),
                ],
                '2026-04-05T03:30:00+09:00',
                ['S'],
            );
            expect(mockDailyTimetableReader.resolve).toHaveBeenCalledWith(
                '2026-04-04',
            );
            expect(result.prev).toBe('special');
        });

        it('臨時が 2 件以上当たる日は絞らない', async () => {
            const result = await run(
                [
                    tol('cancelled', 'C', '04:30:00', '06:00:00'),
                    tol('other', 'T', '07:00:00', '08:00:00'),
                ],
                '2026-04-04T06:30:00+09:00',
                ['S', 'T'],
            );
            expect(result).toEqual({
                prev: 'cancelled',
                current: null,
                next: 'other',
            });
        });
    });
});

describe('OperationV3Service - 運用の from/to・:id/trips の選択', () => {
    let service: OperationV3Service;

    beforeEach(async () => {
        vi.clearAllMocks();
        service = await buildService();
    });

    it('from/to: 指定が無ければ今の取得', async () => {
        mockOperationQuery.findManyBySpecificPeriod.mockResolvedValue([]);
        await service.findManyBySpecificPeriod({
            start: '2026-10-24',
            end: '2026-10-24',
        });
        expect(mockOperationQuery.findManyBySpecificPeriod).toHaveBeenCalled();
        expect(
            mockOperationQuery.findManyBySpecificPeriodWithSelection,
        ).not.toHaveBeenCalled();
    });

    it('from/to: 木に無い道筋は 400', async () => {
        await expect(
            service.findManyBySpecificPeriod({
                start: '2026-10-24',
                end: '2026-10-24',
                include: 'trips',
            }),
        ).rejects.toThrow(BadRequestException);
    });

    it(':id/trips: 指定があれば選んだ取得', async () => {
        mockOperationQuery.findOneWithTripsWithSelection.mockResolvedValue(
            null,
        );
        await service.findOneWithTrips({
            operationId: 'op1',
            include: 'trips',
        });
        expect(
            mockOperationQuery.findOneWithTripsWithSelection,
        ).toHaveBeenCalledWith(
            { operationId: 'op1' },
            expect.objectContaining({ paths: new Set(['operation', 'trips']) }),
        );
        expect(mockOperationQuery.findOneWithTrips).not.toHaveBeenCalled();
    });
});

describe('OperationV3Service - read-model の fields', () => {
    let service: OperationV3Service;
    // 検索時刻 05:00 に tol1（04:39 → 05:10）を走っている運用の model
    const operationModel = {
        id: 'op1',
        calendarId: 'c1',
        operationNumber: '54',
        createdAt: new Date(0),
        updatedAt: new Date(0),
        tripOperationLists: [
            {
                id: 'tol1',
                tripId: 't1',
                trip: { id: 't1', tripNumber: '6000', depotIn: false },
                startTime: {
                    id: 'tm1',
                    departureDays: 1,
                    departureTime: '04:39:00',
                },
                endTime: {
                    id: 'tm2',
                    arrivalDays: 1,
                    arrivalTime: '05:10:00',
                },
            },
        ],
    };
    const position = {
        operation: {
            id: 'op1',
            calendarId: 'c1',
            operationNumber: '54',
            createdAt: new Date(0),
            updatedAt: new Date(0),
        },
        prev: null,
        current: {
            id: 'tol1',
            tripId: 't1',
            trip: { id: 't1', tripNumber: '6000', depotIn: false },
            startTime: {
                id: 'tm1',
                departureDays: 1,
                departureTime: '04:39:00',
            },
            endTime: { id: 'tm2', arrivalDays: 1, arrivalTime: '05:10:00' },
        },
        next: null,
    };

    beforeEach(async () => {
        vi.clearAllMocks();
        service = await buildService();
    });

    it('現在位置(複数): fields に挙げた資源だけを削り、挙げない資源は全項目', async () => {
        mockOperationCurrentPositionReader.findManyForCurrentPosition.mockResolvedValue(
            [operationModel],
        );

        const result = await service.findManyWithCurrentPosition({
            operationIds: ['op1'],
            searchTime: '2026-10-24T05:00:00+09:00',
            fields: { trip: 'tripNumber' },
        });

        expect(result).toEqual([
            {
                operation: position.operation,
                current: {
                    id: 'tol1',
                    tripId: 't1',
                    trip: { id: 't1', tripNumber: '6000' },
                    startTime: {
                        id: 'tm1',
                        departureDays: 1,
                        departureTime: '04:39:00',
                    },
                    endTime: {
                        id: 'tm2',
                        arrivalDays: 1,
                        arrivalTime: '05:10:00',
                    },
                },
            },
        ]);
    });

    it('現在位置(1 件): fields で削る。運用が無ければ null のまま', async () => {
        mockOperationQuery.findOneForCurrentPosition.mockResolvedValue(
            operationModel,
        );
        await expect(
            service.findOneWithCurrentPosition({
                operationId: 'op1',
                fields: { operation: 'operationNumber' },
            }),
        ).resolves.toMatchObject({
            operation: { id: 'op1', operationNumber: '54' },
        });

        mockOperationQuery.findOneForCurrentPosition.mockResolvedValue(null);
        await expect(
            service.findOneWithCurrentPosition({
                operationId: 'op1',
                fields: { operation: 'operationNumber' },
            }),
        ).resolves.toBeNull();
    });

    it('現在位置: fields が無ければ組み立てた現在位置をそのまま返す', async () => {
        mockOperationCurrentPositionReader.findManyForCurrentPosition.mockResolvedValue(
            [operationModel],
        );

        const result = await service.findManyWithCurrentPosition({
            operationIds: ['op1'],
            searchTime: '2026-10-24T05:00:00+09:00',
        });

        expect(result).toMatchObject([position]);
        expect(
            mockOperationCurrentPositionReader.findManyForCurrentPosition,
        ).toHaveBeenCalledWith({ operationIds: ['op1'], bypass: undefined });
    });

    it('JSON を通したモデルでも位置の計算の結果が同じ', async () => {
        const viaJson = JSON.parse(JSON.stringify(operationModel));
        // createdAt・updatedAt は Date から ISO 文字列になる
        expect(operationModel.createdAt).toBeInstanceOf(Date);
        expect(viaJson.createdAt).toBe(new Date(0).toISOString());
        for (const fields of [undefined, { trip: 'tripNumber' }]) {
            mockOperationCurrentPositionReader.findManyForCurrentPosition.mockResolvedValueOnce(
                [operationModel],
            );
            const original = await service.findManyWithCurrentPosition({
                operationIds: ['op1'],
                searchTime: '2026-10-24T05:00:00+09:00',
                fields,
            });
            mockOperationCurrentPositionReader.findManyForCurrentPosition.mockResolvedValueOnce(
                [viaJson],
            );
            const cached = await service.findManyWithCurrentPosition({
                operationIds: ['op1'],
                searchTime: '2026-10-24T05:00:00+09:00',
                fields,
            });
            expect(JSON.parse(JSON.stringify(cached))).toEqual(
                JSON.parse(JSON.stringify(original)),
            );
        }
    });

    it('bypassCache を reader に渡す', async () => {
        mockOperationCurrentPositionReader.findManyForCurrentPosition.mockResolvedValue(
            [],
        );

        await service.findManyWithCurrentPosition({
            operationIds: ['op1'],
            bypassCache: true,
        });

        expect(
            mockOperationCurrentPositionReader.findManyForCurrentPosition,
        ).toHaveBeenCalledWith({ operationIds: ['op1'], bypass: true });
    });

    it('現在位置: include は 400', async () => {
        await expect(
            service.findOneWithCurrentPosition({
                operationId: 'op1',
                include: 'current',
            }),
        ).rejects.toThrow(BadRequestException);
        expect(
            mockOperationQuery.findOneForCurrentPosition,
        ).not.toHaveBeenCalled();
    });

    it('つながり: fields で削る。include は 400', async () => {
        mockItinerarySegmentReader.findManyByCalendarId.mockResolvedValue([
            {
                id: 'a',
                tripId: 'ta',
                tripBlockId: 'ta',
                operationId: 'opA',
                operationNumber: '11K',
                startStationId: 's1',
                endStationId: 'ebina',
                startSeconds: 100,
                endSeconds: 200,
                nextTripOperationListId: 'b',
            },
            {
                id: 'b',
                tripId: 'tb',
                tripBlockId: 'tb',
                operationId: 'opB',
                operationNumber: '12K',
                startStationId: 'ebina',
                endStationId: 's2',
                startSeconds: 300,
                endSeconds: 400,
                nextTripOperationListId: null,
            },
        ]);

        const result = await service.findManyItineraryLinks({
            calendarId: 'c1',
            fields: { itineraryLinkEnd: 'operationNumber' },
        });

        expect(result).toEqual([
            {
                tripOperationListId: 'a',
                tripId: 'ta',
                operationId: 'opA',
                next: { tripOperationListId: 'b', operationNumber: '12K' },
            },
            {
                tripOperationListId: 'b',
                tripId: 'tb',
                operationId: 'opB',
                previous: { tripOperationListId: 'a', operationNumber: '11K' },
            },
        ]);
        await expect(
            service.findManyItineraryLinks({
                calendarId: 'c1',
                include: 'previous',
            }),
        ).rejects.toThrow(BadRequestException);
    });

    it('calendarId も date も無ければ UnexpectedError（黙って空を返さない）', async () => {
        await expect(service.findManyItineraryLinks({})).rejects.toThrow(
            UnexpectedError,
        );
        expect(mockDailyTimetableReader.resolve).not.toHaveBeenCalled();
    });

    it('次の運用の候補: fields で削る', async () => {
        mockItinerarySegmentReader.findManyByCalendarId.mockResolvedValue([
            {
                id: 'b',
                tripId: 'tb',
                tripBlockId: 'tb',
                operationId: 'opB',
                operationNumber: '12K',
                startStationId: 'ebina',
                endStationId: 's2',
                startSeconds: 300,
                endSeconds: 400,
                nextTripOperationListId: null,
            },
        ]);

        const result = await service.findManyNextSegmentCandidates({
            calendarId: 'c1',
            stationId: 'ebina',
            afterSeconds: 0,
            fields: { nextSegmentCandidate: 'operationNumber,isTaken' },
        });

        expect(result).toEqual([
            {
                tripOperationListId: 'b',
                operationNumber: '12K',
                isTaken: false,
            },
        ]);
    });

    it('次の運用の候補: 駅が無くても fields は検める', async () => {
        await expect(
            service.findManyNextSegmentCandidates({
                calendarId: 'c1',
                afterSeconds: 0,
                fields: { nextSegmentCandidate: 'password' },
            }),
        ).rejects.toThrow(BadRequestException);
    });

    it('次の運用の候補: 駅が無ければ空で、query も呼ばない', async () => {
        await expect(
            service.findManyNextSegmentCandidates({
                calendarId: 'c1',
                afterSeconds: 0,
            }),
        ).resolves.toEqual([]);
        expect(
            mockItinerarySegmentReader.findManyByCalendarId,
        ).not.toHaveBeenCalled();
    });
});

describe('OperationV3Service - 日付で取る', () => {
    let service: OperationV3Service;

    beforeEach(async () => {
        vi.clearAllMocks();
        service = await buildService();
    });

    const daily = (
        operationCalendarIds: string[],
        specialCalendarIds: string[] = [],
    ) => ({
        date: '2027-03-01',
        regulars: [],
        tripCalendarIds: operationCalendarIds,
        specialCalendarIds,
        operationCalendarIds,
    });

    it('findManyActive: replace の臨時が有効な日は臨時の運用だけを query に頼む', async () => {
        mockDailyTimetableReader.resolve.mockResolvedValue(
            daily(['special-1']),
        );
        const expected = [{ operationId: 'op-s' }];
        mockOperationQuery.findManyByCalendarIds.mockResolvedValue(expected);

        const result = await service.findManyActive({ date: '2027-03-01' });

        expect(mockDailyTimetableReader.resolve).toHaveBeenCalledWith(
            '2027-03-01',
        );
        expect(mockOperationQuery.findManyByCalendarIds).toHaveBeenCalledWith({
            calendarIds: ['special-1'],
        });
        expect(result).toBe(expected);
    });

    it('findManyActive: 有効なカレンダーが無い日は [] で query を呼ばない', async () => {
        mockDailyTimetableReader.resolve.mockResolvedValue(null);

        expect(await service.findManyActive({ date: '2027-03-01' })).toEqual(
            [],
        );
        expect(mockOperationQuery.findManyByCalendarIds).not.toHaveBeenCalled();
    });

    it('findManyActive: 運用を取るカレンダーが空でも [] で query を呼ばない', async () => {
        mockDailyTimetableReader.resolve.mockResolvedValue(daily([]));

        expect(await service.findManyActive({ date: '2027-03-01' })).toEqual(
            [],
        );
        expect(mockOperationQuery.findManyByCalendarIds).not.toHaveBeenCalled();
    });

    it('findManyActive: 臨時の無い日は calendar/:calendarId と同じ id で query を呼ぶ', async () => {
        mockDailyTimetableReader.resolve.mockResolvedValue(daily(['cal-1']));
        mockOperationQuery.findManyByCalendarIds.mockResolvedValue([]);
        mockOperationQuery.findManyByCalendarId.mockResolvedValue([]);

        await service.findManyActive({ date: '2027-03-01' });
        await service.findManyByCalendarId({ calendarId: 'cal-1' });

        expect(
            mockOperationQuery.findManyByCalendarIds.mock.calls[0][0]
                .calendarIds,
        ).toEqual(['cal-1']);
        expect(
            mockOperationQuery.findManyByCalendarId.mock.calls[0][0].calendarId,
        ).toBe('cal-1');
    });

    it('findManyActive: fields があれば選んだ項目だけを返す', async () => {
        mockDailyTimetableReader.resolve.mockResolvedValue(daily(['cal-1']));
        mockOperationQuery.findManyByCalendarIds.mockResolvedValue([
            { id: 'o1', operationNumber: '1', calendarId: 'cal-1' },
        ]);

        const result = await service.findManyActive({
            date: '2027-03-01',
            fields: { operation: 'operationNumber' },
        });

        expect(result).toEqual([{ id: 'o1', operationNumber: '1' }]);
    });

    it('findManyItineraryLinks: date は operationCalendarIds の区間を束ねて読む', async () => {
        mockDailyTimetableReader.resolve.mockResolvedValue(daily(['a', 'b']));
        mockItinerarySegmentReader.findManyByCalendarIds.mockResolvedValue([]);

        const result = await service.findManyItineraryLinks({
            date: '2027-03-01',
        });

        expect(
            mockItinerarySegmentReader.findManyByCalendarIds,
        ).toHaveBeenCalledWith({ calendarIds: ['a', 'b'] });
        expect(result).toEqual([]);
    });

    it('findManyItineraryLinks: date で有効なカレンダーが無ければ [] で reader を呼ばない', async () => {
        mockDailyTimetableReader.resolve.mockResolvedValue(null);

        expect(
            await service.findManyItineraryLinks({ date: '2027-03-01' }),
        ).toEqual([]);
        expect(
            mockItinerarySegmentReader.findManyByCalendarIds,
        ).not.toHaveBeenCalled();
    });
});

describe('OperationV3Service - asSpecial（臨時ダイヤの日の運用）', () => {
    let service: OperationV3Service;

    const appendSource: SpecialDaySource = {
        id: 'S',
        kind: 'special',
        parentCalendarIds: ['P'],
        operationMode: 'append',
        cancelledCalendarIds: ['C1', 'C2'],
    };
    const scope = {
        specialCalendarId: 'S',
        cancelledCalendarIds: ['C1', 'C2'],
    };

    beforeEach(async () => {
        vi.clearAllMocks();
        service = await buildService();
        mockSpecialDayReader.load.mockResolvedValue(appendSource);
    });

    it('asSpecial なしなら SpecialDayReader を呼ばず、今と同じ引数で query を呼ぶ', async () => {
        mockOperationQuery.findManyWithTrips.mockResolvedValue([]);
        mockOperationQuery.findManyByCalendarId.mockResolvedValue([]);
        mockOperationQuery.findOneWithTrips.mockResolvedValue(null);

        await service.findManyWithTrips({ calendarId: 'P' });
        await service.findManyByCalendarId({ calendarId: 'P' });
        await service.findOneWithTrips({ operationId: 'op1' });

        expect(mockOperationQuery.findManyWithTrips).toHaveBeenCalledWith({
            calendarIds: ['P'],
        });
        expect(mockOperationQuery.findManyByCalendarId).toHaveBeenCalledWith({
            calendarId: 'P',
        });
        expect(mockOperationQuery.findOneWithTrips).toHaveBeenCalledWith({
            operationId: 'op1',
        });
        expect(mockSpecialDayReader.load).not.toHaveBeenCalled();
    });

    it('findManyWithTrips: 追加の S は親と S の運用を、scope つきで引く', async () => {
        mockOperationQuery.findManyWithTrips.mockResolvedValue([]);

        await service.findManyWithTrips({ calendarId: 'P', asSpecial: 'S' });

        expect(mockSpecialDayReader.load).toHaveBeenCalledWith('S');
        expect(mockOperationQuery.findManyWithTrips).toHaveBeenCalledWith({
            calendarIds: ['P', 'S'],
            scope,
        });
    });

    it('findManyWithTrips: fields 付きなら選択の口に同じ引数を渡す', async () => {
        mockOperationQuery.findManyWithTripsWithSelection.mockResolvedValue([]);

        await service.findManyWithTrips({
            calendarId: 'P',
            asSpecial: 'S',
            include: 'trips',
        });

        expect(
            mockOperationQuery.findManyWithTripsWithSelection,
        ).toHaveBeenCalledWith(
            { calendarIds: ['P', 'S'], scope },
            expect.objectContaining({ paths: new Set(['operation', 'trips']) }),
        );
    });

    it('findManyByCalendarId: asSpecial があれば findManyByCalendarIds を使う', async () => {
        const expected = [{ operationId: 'op-1' }];
        mockOperationQuery.findManyByCalendarIds.mockResolvedValue(expected);

        const result = await service.findManyByCalendarId({
            calendarId: 'P',
            asSpecial: 'S',
        });

        expect(mockOperationQuery.findManyByCalendarIds).toHaveBeenCalledWith({
            calendarIds: ['P', 'S'],
        });
        expect(mockOperationQuery.findManyByCalendarId).not.toHaveBeenCalled();
        expect(result).toBe(expected);
    });

    it('findManyWithTrips: S の親でないダイヤは UseCaseError', async () => {
        await expect(
            service.findManyWithTrips({ calendarId: 'X', asSpecial: 'S' }),
        ).rejects.toThrow(UseCaseError);
    });

    describe('findOneWithTrips', () => {
        it('運用のダイヤが S の日の運用に入れば scope つきで引く', async () => {
            mockOperationQuery.findCalendarIdByOperationIds.mockResolvedValue([
                { operationId: 'op1', calendarId: 'P', tripCalendarId: null },
            ]);
            mockOperationQuery.findOneWithTrips.mockResolvedValue({
                operation: {},
                trips: [],
            });

            await service.findOneWithTrips({
                operationId: 'op1',
                asSpecial: 'S',
            });

            expect(
                mockOperationQuery.findCalendarIdByOperationIds,
            ).toHaveBeenCalledWith({ operationIds: ['op1'] });
            expect(mockOperationQuery.findOneWithTrips).toHaveBeenCalledWith({
                operationId: 'op1',
                scope,
            });
        });

        it('運用のダイヤが S の日の運用に入らなければ UseCaseError', async () => {
            mockOperationQuery.findCalendarIdByOperationIds.mockResolvedValue([
                { operationId: 'op1', calendarId: 'X', tripCalendarId: null },
            ]);

            await expect(
                service.findOneWithTrips({
                    operationId: 'op1',
                    asSpecial: 'S',
                }),
            ).rejects.toMatchObject({
                context: { operationId: 'op1', specialCalendarId: 'S' },
            });
            expect(mockOperationQuery.findOneWithTrips).not.toHaveBeenCalled();
        });

        describe('date でその日の決まりを選ぶ（ADR-0032）', () => {
            const dayOf = (specialCalendarIds: string[]) => ({
                date: '2026-04-04',
                regulars: [],
                tripCalendarIds: ['P', ...specialCalendarIds],
                specialCalendarIds,
                operationCalendarIds: ['P', ...specialCalendarIds],
            });
            beforeEach(() => {
                mockOperationQuery.findCalendarIdByOperationIds.mockResolvedValue(
                    [
                        {
                            operationId: 'op1',
                            calendarId: 'P',
                            tripCalendarId: null,
                        },
                    ],
                );
                mockOperationQuery.findOneWithTrips.mockResolvedValue({
                    operation: {},
                    trips: [],
                });
            });

            it('臨時の日は、その臨時の scope で引く（運休させた定期の列車が消え、臨時の列車が並ぶ）', async () => {
                mockDailyTimetableReader.resolve.mockResolvedValue(
                    dayOf(['S']),
                );

                await service.findOneWithTrips({
                    operationId: 'op1',
                    date: '2026-04-04',
                });

                expect(mockDailyTimetableReader.resolve).toHaveBeenCalledWith(
                    '2026-04-04',
                );
                expect(
                    mockOperationQuery.findOneWithTrips,
                ).toHaveBeenCalledWith({
                    operationId: 'op1',
                    scope,
                });
            });

            it('定期の日は、scope なし（定期の日の決まり）で引く（親の運用に載せた臨時の列車は出ない）', async () => {
                mockDailyTimetableReader.resolve.mockResolvedValue(dayOf([]));

                await service.findOneWithTrips({
                    operationId: 'op1',
                    date: '2026-04-05',
                });

                expect(
                    mockOperationQuery.findOneWithTrips,
                ).toHaveBeenCalledWith({
                    operationId: 'op1',
                });
            });

            it('臨時が 2 件以上当たる日は、絞らない指定で引く（scope なしにはしない）', async () => {
                mockDailyTimetableReader.resolve.mockResolvedValue(
                    dayOf(['S', 'T']),
                );

                await service.findOneWithTrips({
                    operationId: 'op1',
                    date: '2026-04-04',
                });

                expect(
                    mockOperationQuery.findOneWithTrips,
                ).toHaveBeenCalledWith({
                    operationId: 'op1',
                    scope: { unfiltered: true },
                });
            });

            it('運用のダイヤがその日に走らなければ、reason 付きの UseCaseError（client はこれだけを列車なしにする）', async () => {
                mockDailyTimetableReader.resolve.mockResolvedValue({
                    ...dayOf([]),
                    operationCalendarIds: ['Q'],
                });

                await expect(
                    service.findOneWithTrips({
                        operationId: 'op1',
                        date: '2026-04-05',
                    }),
                ).rejects.toMatchObject({
                    context: { reason: 'operation_not_on_date' },
                });
            });

            it('asSpecial と date の併用は UseCaseError（422）', async () => {
                await expect(
                    service.findOneWithTrips({
                        operationId: 'op1',
                        asSpecial: 'S',
                        date: '2026-04-04',
                    }),
                ).rejects.toThrow(UseCaseError);
                expect(
                    mockOperationQuery.findOneWithTrips,
                ).not.toHaveBeenCalled();
            });
        });

        it('運用が無ければ null', async () => {
            mockOperationQuery.findCalendarIdByOperationIds.mockResolvedValue(
                [],
            );

            const result = await service.findOneWithTrips({
                operationId: 'op1',
                asSpecial: 'S',
            });

            expect(result).toBeNull();
            expect(mockOperationQuery.findOneWithTrips).not.toHaveBeenCalled();
        });

        it('fields 付きなら選択の口に scope を渡す', async () => {
            mockOperationQuery.findCalendarIdByOperationIds.mockResolvedValue([
                { operationId: 'op1', calendarId: 'S', tripCalendarId: null },
            ]);
            mockOperationQuery.findOneWithTripsWithSelection.mockResolvedValue(
                null,
            );

            await service.findOneWithTrips({
                operationId: 'op1',
                asSpecial: 'S',
                include: 'trips',
            });

            expect(
                mockOperationQuery.findOneWithTripsWithSelection,
            ).toHaveBeenCalledWith(
                { operationId: 'op1', scope },
                expect.objectContaining({
                    paths: new Set(['operation', 'trips']),
                }),
            );
        });
    });

    describe('findManyItineraryLinks', () => {
        const segment = (
            id: string,
            operationNumber: string,
            tripCalendarId: string | null,
            tripCalendarSpecial: boolean,
            next: string | null,
            start: number,
        ) => ({
            id,
            tripId: `t-${id}`,
            tripBlockId: `b-${id}`,
            operationId: `o-${operationNumber}`,
            operationNumber,
            startStationId: 'a',
            endStationId: 'b',
            startSeconds: start,
            endSeconds: start + 10,
            nextTripOperationListId: next,
            operationCalendarId: 'P',
            tripCalendarId,
            tripCalendarSpecial,
        });
        const segments = [
            segment('a', '11', 'P', false, 'b', 0),
            // 別の臨時ダイヤ T の列車だけを持つ運用
            segment('b', '12', 'T', true, null, 100),
        ];

        it('asSpecial があれば、S の日の運用のダイヤの区間を読み、外した列車だけを持つ運用へのつながりは返さない', async () => {
            mockItinerarySegmentReader.findManyByCalendarIds.mockResolvedValue(
                segments,
            );

            const result = await service.findManyItineraryLinks({
                calendarId: 'P',
                asSpecial: 'S',
            });

            expect(mockSpecialDayReader.load).toHaveBeenCalledWith('S');
            expect(
                mockItinerarySegmentReader.findManyByCalendarIds,
            ).toHaveBeenCalledWith({ calendarIds: ['P', 'S'] });
            expect(result).toEqual([]);
        });

        it('calendarId だけ（asSpecial なし）なら、別の臨時の列車の区間を外し、その区間を指すつながりも返さない', async () => {
            mockItinerarySegmentReader.findManyByCalendarId.mockResolvedValue(
                segments,
            );

            const result = await service.findManyItineraryLinks({
                calendarId: 'P',
            });

            expect(mockSpecialDayReader.load).not.toHaveBeenCalled();
            expect(result).toEqual([]);
        });

        describe('date', () => {
            it('臨時が当たっていない日は、別の臨時の列車の区間を外す', async () => {
                mockDailyTimetableReader.resolve.mockResolvedValue({
                    date: '2027-03-01',
                    regulars: [],
                    tripCalendarIds: ['P'],
                    specialCalendarIds: [],
                    operationCalendarIds: ['P'],
                });
                mockItinerarySegmentReader.findManyByCalendarIds.mockResolvedValue(
                    segments,
                );

                const result = await service.findManyItineraryLinks({
                    date: '2027-03-01',
                });

                expect(mockSpecialDayReader.load).not.toHaveBeenCalled();
                expect(result).toEqual([]);
            });

            it('臨時 S が 1 つ当たっている日は、S の日の規則で絞る（S の列車は残り、別の臨時 T は外れる）', async () => {
                mockDailyTimetableReader.resolve.mockResolvedValue({
                    date: '2027-03-01',
                    regulars: [],
                    tripCalendarIds: ['P', 'S'],
                    specialCalendarIds: ['S'],
                    operationCalendarIds: ['P', 'S'],
                });
                mockSpecialDayReader.load.mockResolvedValue({
                    id: 'S',
                    kind: 'special',
                    parentCalendarIds: ['P'],
                    operationMode: 'append',
                    cancelledCalendarIds: [],
                });
                mockItinerarySegmentReader.findManyByCalendarIds.mockResolvedValue(
                    [
                        segment('a', '11', 'P', false, 'b', 0),
                        segment('b', '12', 'S', true, 'c', 100),
                        segment('c', '13', 'T', true, null, 200),
                    ],
                );

                const result = await service.findManyItineraryLinks({
                    date: '2027-03-01',
                });

                expect(mockSpecialDayReader.load).toHaveBeenCalledWith('S');
                const ids = result.map(
                    (r) =>
                        (r as { tripOperationListId: string })
                            .tripOperationListId,
                );
                expect(ids).toEqual(['a', 'b']);
            });

            it('臨時が 2 つ以上当たっている日は絞らない', async () => {
                mockDailyTimetableReader.resolve.mockResolvedValue({
                    date: '2027-03-01',
                    regulars: [],
                    tripCalendarIds: ['P', 'S', 'T'],
                    specialCalendarIds: ['S', 'T'],
                    operationCalendarIds: ['P', 'S', 'T'],
                });
                mockItinerarySegmentReader.findManyByCalendarIds.mockResolvedValue(
                    segments,
                );

                const result = await service.findManyItineraryLinks({
                    date: '2027-03-01',
                });

                expect(mockSpecialDayReader.load).not.toHaveBeenCalled();
                expect(result).toHaveLength(2);
            });
        });
    });
});

describe('OperationV3Service - 次の運用の候補', () => {
    let service: OperationV3Service;
    const seg = (
        id: string,
        operationCalendarId: string,
        tripCalendarId: string,
        special: boolean,
    ) => ({
        id,
        tripId: `t-${id}`,
        tripBlockId: `b-${id}`,
        operationId: `o-${operationCalendarId}`,
        operationNumber: '11',
        startStationId: 'st',
        endStationId: 'en',
        startSeconds: 100,
        endSeconds: 200,
        nextTripOperationListId: null,
        operationCalendarId,
        tripCalendarId,
        tripCalendarSpecial: special,
    });
    const ids = (r: unknown) =>
        (r as { tripOperationListId: string }[]).map(
            (x) => x.tripOperationListId,
        );

    beforeEach(async () => {
        vi.clearAllMocks();
        service = await buildService();
    });

    it('asSpecial なしは定期の日の決まりで、臨時の列車を候補に出さない', async () => {
        mockItinerarySegmentReader.findManyByCalendarId.mockResolvedValue([
            seg('p', 'P', 'P', false),
            seg('s', 'P', 'S', true),
            seg('t', 'P', 'T', true),
        ]);

        const result = await service.findManyNextSegmentCandidates({
            calendarId: 'P',
            stationId: 'st',
            afterSeconds: 0,
        });

        expect(ids(result)).toEqual(['p']);
        expect(mockSpecialDayReader.load).not.toHaveBeenCalled();
    });

    describe('asSpecial あり', () => {
        beforeEach(() => {
            mockSpecialDayReader.load.mockResolvedValue({
                id: 'S',
                kind: 'special',
                parentCalendarIds: ['P'],
                operationMode: 'append',
                cancelledCalendarIds: ['C'],
            });
            mockItinerarySegmentReader.findManyByCalendarIds.mockResolvedValue([
                seg('p', 'P', 'P', false),
                seg('s', 'P', 'S', true),
                seg('t', 'P', 'T', true),
                seg('c', 'P', 'C', false),
                seg('own', 'S', 'S', true),
            ]);
        });

        it('S の日の運用の区間で絞る。親の運用に載せた S の列車と S の運用の列車は出て、ほかの臨時 T と運休させる C は出ない', async () => {
            const result = await service.findManyNextSegmentCandidates({
                calendarId: 'P',
                stationId: 'st',
                afterSeconds: 0,
                asSpecial: 'S',
            });

            expect(mockSpecialDayReader.load).toHaveBeenCalledWith('S');
            expect(
                mockItinerarySegmentReader.findManyByCalendarIds,
            ).toHaveBeenCalledWith({ calendarIds: ['P', 'S'] });
            expect(ids(result).sort()).toEqual(['own', 'p', 's']);
        });

        it('calendarId が S の親でなければ UseCaseError（422）', async () => {
            await expect(
                service.findManyNextSegmentCandidates({
                    calendarId: 'X',
                    stationId: 'st',
                    afterSeconds: 0,
                    asSpecial: 'S',
                }),
            ).rejects.toBeInstanceOf(UseCaseError);
        });
    });
});

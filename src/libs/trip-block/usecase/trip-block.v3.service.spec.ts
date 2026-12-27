import type { MockedFunction } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { UseCaseError } from '../../../core/classes/custom-error.js';
import { CdnInvalidation } from '../../../core/modules/cdn-invalidation/cdn-invalidation.js';
import { SharedCache } from '../../../core/modules/shared-cache/shared-cache.js';
import { calendarCacheTags } from '../../../core/modules/cdn-invalidation/cache-tags.js';
import { selectionCacheKey } from '../../../core/modules/shared-cache/bypass.js';
import { SocketSignal } from '../../../core/modules/socket-signal/socket-signal.js';
import { ItinerarySegmentQuery } from '../../operation/infrastructure/queries/itinerary-segment.query.js';
import { OperationQuery } from '../../operation/infrastructure/queries/operation.query.js';
import { NextOperationPolicy } from '../../operation/domain/next-operation-policy.domain.js';
import { CalendarQuery } from '../../calendar/infrastructure/queries/calendar.query.js';
import { TripBlockCommand } from '../infrastructure/commands/trip-block.command.js';
import { TripBlockQuery } from '../infrastructure/queries/trip-block.query.js';
import { TripSummaryQuery } from '../infrastructure/queries/trip-summary.query.js';
import {
    TripBlockDomainBuilder,
    TripBlocksDomainBuilder,
} from './builders/trip-block.domain.builder.js';
import { TripBlockV3Service } from './trip-block.v3.service.js';

type AnyMock = MockedFunction<(...args: any[]) => any>;

const mockItinerarySegmentQuery = {
    findManyByCalendarId: vi.fn() as AnyMock,
    findManyLinksTo: vi.fn(async () => []) as AnyMock,
};
const mockTripBlockCommand = {
    replaceOneTripBlockByDomain: vi.fn() as AnyMock,
    bulkCreate: vi.fn() as AnyMock,
    deleteOneTripBlockByDomain: vi.fn() as AnyMock,
};
const mockSignalSend = vi.fn() as AnyMock;
const mockInvalidate = vi.fn() as AnyMock;
const mockSharedCache = {
    getOrLoad: vi.fn() as AnyMock,
    invalidateAfterWrite: vi.fn() as AnyMock,
    forgetWrite: vi.fn(async () => undefined) as AnyMock,
};

const mockCalendarQuery = {
    findChildCalendarIds: vi.fn() as AnyMock,
    findSpecialCalendarIds: vi.fn(async () => []) as AnyMock,
    findOneSpecialDaySource: vi.fn() as AnyMock,
};

const mockOperationQuery = {
    findCalendarIdByOperationIds: vi.fn(async () => []) as AnyMock,
};

const mockTripBlockQuery = {
    findOneTripBlockByTripBlockId: vi.fn() as AnyMock,
    findOneTripBlockByTripId: vi.fn() as AnyMock,
    findOneById: vi.fn() as AnyMock,
    findManyByFilter: vi.fn() as AnyMock,
    findManyByFilterWithSelection: vi.fn() as AnyMock,
    findOneByIdWithSelection: vi.fn() as AnyMock,
};

const mockTripSummaryQuery = {
    findManyByCalendarIds: vi.fn() as AnyMock,
    findManyByTripBlockId: vi.fn() as AnyMock,
};

/** 書き込みのトランザクション。順番を確かめる describe では txCalls に積む */
const txCalls: string[] = [];
const txManager = {
    query: vi.fn(async (sql: string) => {
        txCalls.push(`query:${sql}`);
    }),
};
const mockDataSource = {
    transaction: vi.fn(async (cb: (m: unknown) => unknown) => {
        txCalls.push('begin');
        const result = await cb(txManager);
        txCalls.push('commit');
        return result;
    }),
};

const callsOf = (namespace: string) =>
    mockSharedCache.getOrLoad.mock.calls
        .map((c) => c[0])
        .filter((arg) => arg.namespace === namespace);

describe('TripBlockV3Service - findManyByFilter', () => {
    let service: TripBlockV3Service;

    beforeEach(async () => {
        vi.clearAllMocks();
        mockSharedCache.getOrLoad.mockImplementation(
            (params: { load: () => Promise<unknown> }) => params.load(),
        );
        mockSharedCache.invalidateAfterWrite.mockResolvedValue(new Map());
        mockCalendarQuery.findChildCalendarIds.mockResolvedValue([]);
        mockTripBlockQuery.findOneTripBlockByTripBlockId.mockResolvedValue(
            null,
        );
        const module: TestingModule = await Test.createTestingModule({
            providers: [
                TripBlockV3Service,
                { provide: TripBlockQuery, useValue: mockTripBlockQuery },
                { provide: TripBlockCommand, useValue: mockTripBlockCommand },
                {
                    provide: ItinerarySegmentQuery,
                    useValue: mockItinerarySegmentQuery,
                },
                { provide: SocketSignal, useValue: { send: mockSignalSend } },
                {
                    provide: CdnInvalidation,
                    useValue: { invalidate: mockInvalidate },
                },
                { provide: SharedCache, useValue: mockSharedCache },
                { provide: CalendarQuery, useValue: mockCalendarQuery },
                { provide: OperationQuery, useValue: mockOperationQuery },
                { provide: TripSummaryQuery, useValue: mockTripSummaryQuery },
                { provide: DataSource, useValue: mockDataSource },
            ],
        }).compile();
        service = module.get(TripBlockV3Service);
    });

    it('fields が無ければ今までどおり全項目の取得をする', async () => {
        const expected = [{ tripBlockId: 'b1' }];
        mockTripBlockQuery.findManyByFilter.mockResolvedValue(expected);

        const result = await service.findManyByFilter({
            calendarId: 'c1',
            tripDirection: 0,
        });

        expect(mockTripBlockQuery.findManyByFilter).toHaveBeenCalledWith({
            calendarIds: ['c1'],
            tripDirection: 0,
        });
        expect(
            mockTripBlockQuery.findManyByFilterWithSelection,
        ).not.toHaveBeenCalled();
        expect(result).toBe(expected);
    });

    it('fields があれば木で検めてから項目を絞った取得をする', async () => {
        const expected = [{ id: 'b1', trips: [] }];
        mockTripBlockQuery.findManyByFilterWithSelection.mockResolvedValue(
            expected,
        );

        const result = await service.findManyByFilter({
            calendarId: 'c1',
            tripDirection: 1,
            fields: { trip: 'tripNumber', time: 'stationId,arrivalTime' },
        });

        expect(
            mockTripBlockQuery.findManyByFilterWithSelection,
        ).toHaveBeenCalledWith(
            { calendarIds: ['c1'], tripDirection: 1 },
            {
                paths: new Set(['trips', 'trips.times']),
                fields: new Map([
                    ['trip', new Set(['tripNumber'])],
                    ['time', new Set(['stationId', 'arrivalTime'])],
                ]),
            },
        );
        expect(mockTripBlockQuery.findManyByFilter).not.toHaveBeenCalled();
        expect(result).toBe(expected);
    });

    it('一覧は namespace trip-blocks-v2・key [昇順の id, 方向, selectionCacheKey]・タグ calendar:<id> で共有キャッシュを通す', async () => {
        mockTripBlockQuery.findManyByFilterWithSelection.mockResolvedValue([]);

        await service.findManyByFilter({
            calendarId: 'Cal-1',
            tripDirection: 1,
            fields: { trip: 'tripNumber' },
        });

        expect(callsOf('trip-blocks-v2')).toHaveLength(1);
        const arg = callsOf('trip-blocks-v2')[0];
        expect(arg.namespace).toBe('trip-blocks-v2');
        expect(arg.key).toEqual([
            'Cal-1',
            1,
            selectionCacheKey({ fields: { trip: 'tripNumber' } }),
        ]);
        expect(arg.tags).toEqual(calendarCacheTags(['Cal-1']));
    });

    it('calendarId=R: 子の運休日つき C を束ね、includeSpecials 無しなら臨時 S は含めない。キーとタグも同じ組', async () => {
        mockCalendarQuery.findChildCalendarIds.mockResolvedValue(['C']);
        mockTripBlockQuery.findManyByFilter.mockResolvedValue([]);

        await service.findManyByFilter({ calendarId: 'R', tripDirection: 0 });

        expect(mockCalendarQuery.findChildCalendarIds).toHaveBeenCalledWith({
            parentCalendarId: 'R',
            kinds: ['cancellable'],
        });
        expect(mockTripBlockQuery.findManyByFilter).toHaveBeenCalledWith({
            calendarIds: ['C', 'R'],
            tripDirection: 0,
        });
        const arg = callsOf('trip-blocks-v2')[0];
        expect(arg.key).toEqual(['C,R', 0, '']);
        expect(arg.tags).toEqual(calendarCacheTags(['C', 'R']));
    });

    it('calendarId=R・includeSpecials: 臨時 S も束ねる', async () => {
        mockCalendarQuery.findChildCalendarIds.mockResolvedValue(['C', 'S']);
        mockTripBlockQuery.findManyByFilter.mockResolvedValue([]);

        await service.findManyByFilter({
            calendarId: 'R',
            tripDirection: 0,
            includeSpecials: true,
        });

        expect(mockCalendarQuery.findChildCalendarIds).toHaveBeenCalledWith({
            parentCalendarId: 'R',
            kinds: ['cancellable', 'special'],
        });
        expect(mockTripBlockQuery.findManyByFilter).toHaveBeenCalledWith({
            calendarIds: ['C', 'R', 'S'],
            tripDirection: 0,
        });
        const arg = callsOf('trip-blocks-v2')[0];
        expect(arg.key).toEqual(['C,R,S', 0, '']);
        expect(arg.tags).toEqual(calendarCacheTags(['C', 'R', 'S']));
    });

    it('子の一覧は namespace calendar-children・key [親, kinds]・タグ calendar:<親> で共有キャッシュを通す', async () => {
        mockCalendarQuery.findChildCalendarIds.mockResolvedValue(['C']);
        mockTripBlockQuery.findManyByFilter.mockResolvedValue([]);

        await service.findManyByFilter({ calendarId: 'R', tripDirection: 0 });
        await service.findManyByFilter({
            calendarId: 'R',
            tripDirection: 0,
            includeSpecials: true,
        });

        const [plain, withSpecials] = callsOf('calendar-children');
        expect(plain.key).toEqual(['R', 'cancellable']);
        expect(plain.tags).toEqual(calendarCacheTags(['R']));
        expect(withSpecials.key).toEqual(['R', 'cancellable,special']);
    });

    it('子の一覧が共有キャッシュに当たれば、子を DB から引かない', async () => {
        mockSharedCache.getOrLoad.mockImplementation(
            async (params: {
                namespace: string;
                load: () => Promise<unknown>;
            }) =>
                params.namespace === 'calendar-children'
                    ? ['S']
                    : params.load(),
        );
        mockTripBlockQuery.findManyByFilter.mockResolvedValue([]);

        await service.findManyByFilter({ calendarId: 'R', tripDirection: 0 });

        expect(mockCalendarQuery.findChildCalendarIds).not.toHaveBeenCalled();
        expect(mockTripBlockQuery.findManyByFilter).toHaveBeenCalledWith({
            calendarIds: ['R', 'S'],
            tripDirection: 0,
        });
        expect(callsOf('trip-blocks-v2')[0].key).toEqual(['R,S', 0, '']);
    });

    it('bypassCache を子の一覧の getOrLoad にも渡す', async () => {
        mockTripBlockQuery.findManyByFilter.mockResolvedValue([]);

        await service.findManyByFilter({
            calendarId: 'R',
            tripDirection: 0,
            bypassCache: true,
        });

        expect(callsOf('calendar-children')[0].bypass).toBe(true);
    });

    it('calendarId も calendarIds も無ければ UseCaseError', async () => {
        await expect(
            service.findManyByFilter({ tripDirection: 0 }),
        ).rejects.toThrow(UseCaseError);
        expect(mockSharedCache.getOrLoad).not.toHaveBeenCalled();
    });

    it('calendarIds=[R, S]: 子を引かずにそのまま渡す（includeSpecials は無視）', async () => {
        mockTripBlockQuery.findManyByFilter.mockResolvedValue([]);

        await service.findManyByFilter({
            calendarIds: ['S', 'R'],
            tripDirection: 0,
            includeSpecials: true,
        });

        expect(mockCalendarQuery.findChildCalendarIds).not.toHaveBeenCalled();
        expect(mockTripBlockQuery.findManyByFilter).toHaveBeenCalledWith({
            calendarIds: ['R', 'S'],
            tripDirection: 0,
        });
        const arg = callsOf('trip-blocks-v2')[0];
        expect(arg.key).toEqual(['R,S', 0, '']);
        expect(arg.tags).toEqual(calendarCacheTags(['R', 'S']));
    });

    it('bypassCache を getOrLoad の bypass に渡す', async () => {
        mockTripBlockQuery.findManyByFilter.mockResolvedValue([]);

        await service.findManyByFilter({
            calendarId: 'c1',
            tripDirection: 0,
            bypassCache: true,
        });

        expect(callsOf('trip-blocks-v2')[0].bypass).toBe(true);
    });

    it('include・fields が無い一覧もキャッシュを通す', async () => {
        mockTripBlockQuery.findManyByFilter.mockResolvedValue([]);

        await service.findManyByFilter({ calendarId: 'c1', tripDirection: 0 });

        expect(callsOf('trip-blocks-v2')).toHaveLength(1);
        expect(callsOf('trip-blocks-v2')[0].key).toEqual(['c1', 0, '']);
    });

    it('不正な要求はキャッシュに触れずに 400', async () => {
        await expect(
            service.findManyByFilter({
                calendarId: 'c1',
                tripDirection: 0,
                fields: { trip: 'password' },
            }),
        ).rejects.toThrow(BadRequestException);
        expect(mockSharedCache.getOrLoad).not.toHaveBeenCalled();
    });

    it('許可リストに無い項目は 400', async () => {
        await expect(
            service.findManyByFilter({
                calendarId: 'c1',
                tripDirection: 0,
                fields: { trip: 'password' },
            }),
        ).rejects.toThrow(BadRequestException);
        expect(
            mockTripBlockQuery.findManyByFilterWithSelection,
        ).not.toHaveBeenCalled();
    });

    it('include があれば木で検めてから関連を選んだ取得をする', async () => {
        mockTripBlockQuery.findManyByFilterWithSelection.mockResolvedValue([]);

        await service.findManyByFilter({
            calendarId: 'c1',
            tripDirection: 0,
            include: 'trips.tripClass',
        });

        expect(
            mockTripBlockQuery.findManyByFilterWithSelection,
        ).toHaveBeenCalledWith(
            { calendarIds: ['c1'], tripDirection: 0 },
            { paths: new Set(['trips', 'trips.tripClass']), fields: new Map() },
        );
    });

    it('木に無い道筋は 400', async () => {
        await expect(
            service.findManyByFilter({
                calendarId: 'c1',
                tripDirection: 0,
                include: 'trips.service',
            }),
        ).rejects.toThrow(BadRequestException);
    });

    it('include が崩れた形（オブジェクト）なら 400', async () => {
        await expect(
            service.findManyByFilter({
                calendarId: 'c1',
                tripDirection: 0,
                include: { a: 'b' },
            }),
        ).rejects.toThrow(BadRequestException);
    });

    it('fields が崩れた形（文字列）なら 400', async () => {
        await expect(
            service.findManyByFilter({
                calendarId: 'c1',
                tripDirection: 0,
                fields: 'tripNumber',
            }),
        ).rejects.toThrow(
            new BadRequestException(
                'fields は fields[資源]=項目,項目 の形で指定する',
            ),
        );
    });
});

describe('TripBlockV3Service - findOneById の include・fields', () => {
    let service: TripBlockV3Service;

    beforeEach(async () => {
        vi.clearAllMocks();
        mockSharedCache.getOrLoad.mockImplementation(
            (params: { load: () => Promise<unknown> }) => params.load(),
        );
        mockSharedCache.invalidateAfterWrite.mockResolvedValue(new Map());
        const module: TestingModule = await Test.createTestingModule({
            providers: [
                TripBlockV3Service,
                { provide: TripBlockQuery, useValue: mockTripBlockQuery },
                { provide: TripBlockCommand, useValue: mockTripBlockCommand },
                {
                    provide: ItinerarySegmentQuery,
                    useValue: mockItinerarySegmentQuery,
                },
                { provide: SocketSignal, useValue: { send: mockSignalSend } },
                {
                    provide: CdnInvalidation,
                    useValue: { invalidate: mockInvalidate },
                },
                { provide: SharedCache, useValue: mockSharedCache },
                { provide: CalendarQuery, useValue: mockCalendarQuery },
                { provide: OperationQuery, useValue: mockOperationQuery },
                { provide: TripSummaryQuery, useValue: mockTripSummaryQuery },
                { provide: DataSource, useValue: mockDataSource },
            ],
        }).compile();
        service = module.get(TripBlockV3Service);
    });

    it('指定が無ければ今の取得', async () => {
        mockTripBlockQuery.findOneById.mockResolvedValue({ id: 'b1' });
        await expect(service.findOneById({ id: 'b1' })).resolves.toEqual({
            id: 'b1',
        });
        expect(mockTripBlockQuery.findOneById).toHaveBeenCalledWith({
            id: 'b1',
        });
        expect(
            mockTripBlockQuery.findOneByIdWithSelection,
        ).not.toHaveBeenCalled();
    });

    it('指定があれば選択の取得', async () => {
        mockTripBlockQuery.findOneByIdWithSelection.mockResolvedValue({
            id: 'b1',
        });
        await service.findOneById({
            id: 'b1',
            fields: { trip: 'tripNumber' },
        });
        expect(
            mockTripBlockQuery.findOneByIdWithSelection,
        ).toHaveBeenCalledWith(
            { id: 'b1' },
            {
                paths: new Set(['trips']),
                fields: new Map([['trip', new Set(['tripNumber'])]]),
            },
        );
    });

    it('崩れた指定は 400 で、query を呼ばない', async () => {
        await expect(
            service.findOneById({ id: 'b1', include: 'operation' }),
        ).rejects.toThrow(
            new BadRequestException('include に指定できない道筋: operation'),
        );
        expect(mockTripBlockQuery.findOneById).not.toHaveBeenCalled();
        expect(
            mockTripBlockQuery.findOneByIdWithSelection,
        ).not.toHaveBeenCalled();
    });
});

describe('TripBlockV3Service - 次の運用の検め', () => {
    let service: TripBlockV3Service;

    afterEach(() => vi.restoreAllMocks());

    beforeEach(async () => {
        vi.clearAllMocks();
        mockSharedCache.getOrLoad.mockImplementation(
            (params: { load: () => Promise<unknown> }) => params.load(),
        );
        mockSharedCache.invalidateAfterWrite.mockResolvedValue(new Map());
        mockTripBlockQuery.findOneTripBlockByTripBlockId.mockResolvedValue(
            null,
        );
        const module: TestingModule = await Test.createTestingModule({
            providers: [
                TripBlockV3Service,
                { provide: TripBlockQuery, useValue: mockTripBlockQuery },
                { provide: TripBlockCommand, useValue: mockTripBlockCommand },
                {
                    provide: ItinerarySegmentQuery,
                    useValue: mockItinerarySegmentQuery,
                },
                { provide: SocketSignal, useValue: { send: mockSignalSend } },
                {
                    provide: CdnInvalidation,
                    useValue: { invalidate: mockInvalidate },
                },
                { provide: SharedCache, useValue: mockSharedCache },
                { provide: CalendarQuery, useValue: mockCalendarQuery },
                { provide: OperationQuery, useValue: mockOperationQuery },
                { provide: TripSummaryQuery, useValue: mockTripSummaryQuery },
                { provide: DataSource, useValue: mockDataSource },
            ],
        }).compile();
        service = module.get(TripBlockV3Service);
    });

    it('次の運用が輪になる書き込みは保存しない', async () => {
        mockItinerarySegmentQuery.findManyByCalendarId.mockResolvedValue([
            { id: 'a', nextTripOperationListId: null },
            { id: 'b', nextTripOperationListId: 'a' },
        ]);
        await expect(
            service.replaceOneTripBlock({
                id: 'blk',
                dto: {
                    trips: [
                        {
                            calendarId: 'c',
                            tripOperationLists: [
                                { id: 'a', nextTripOperationListId: 'b' },
                            ],
                        },
                    ],
                } as never,
            }),
        ).rejects.toThrow('次の運用が輪になっています');
        expect(
            mockTripBlockCommand.replaceOneTripBlockByDomain,
        ).not.toHaveBeenCalled();
        expect(mockSignalSend).not.toHaveBeenCalled();
    });

    const seg = (id: string, next: string | null) => ({
        id,
        tripId: id,
        tripBlockId: `blk-${id}`,
        operationId: 'o',
        operationNumber: '1',
        startStationId: 'a',
        endStationId: 'b',
        startSeconds: 0,
        endSeconds: 1,
        nextTripOperationListId: next,
    });

    it('別の列車へ付け替えた「次の運用」（外す側が先でも）は通す', async () => {
        mockItinerarySegmentQuery.findManyByCalendarId.mockResolvedValue([
            seg('a', 'T'),
            seg('b', null),
            seg('T', null),
        ]);
        const dto = {
            trips: [
                {
                    calendarId: 'c',
                    tripOperationLists: [
                        { id: 'a', nextTripOperationListId: null },
                    ],
                },
                {
                    calendarId: 'c',
                    tripOperationLists: [
                        { id: 'b', nextTripOperationListId: 'T' },
                    ],
                },
            ],
        };
        vi.spyOn(TripBlockDomainBuilder, 'buildFromReplaceDto').mockReturnValue(
            {} as never,
        );
        mockTripBlockCommand.replaceOneTripBlockByDomain.mockResolvedValue({});
        await expect(
            service.replaceOneTripBlock({ id: 'blk', dto: dto as never }),
        ).resolves.toBeDefined();
        expect(
            mockTripBlockCommand.replaceOneTripBlockByDomain,
        ).toHaveBeenCalledTimes(1);
        expect(mockSignalSend).toHaveBeenCalledWith({ type: 'timetable' });
    });

    it('置き換えで消える区間の指していた先は、新しい区間が指せる', async () => {
        mockItinerarySegmentQuery.findManyByCalendarId.mockResolvedValue([
            seg('a', null),
            seg('c', 'T'),
            seg('T', null),
        ]);
        mockTripBlockQuery.findOneTripBlockByTripBlockId.mockResolvedValue({
            trips: [{ tripOperationLists: [{ id: 'c' }, { id: 'a' }] }],
        });
        vi.spyOn(TripBlockDomainBuilder, 'buildFromReplaceDto').mockReturnValue(
            {} as never,
        );
        mockTripBlockCommand.replaceOneTripBlockByDomain.mockResolvedValue({});
        await expect(
            service.replaceOneTripBlock({
                id: 'blk',
                dto: {
                    trips: [
                        {
                            calendarId: 'c',
                            tripOperationLists: [
                                { id: 'a', nextTripOperationListId: 'T' },
                            ],
                        },
                    ],
                } as never,
            }),
        ).resolves.toBeDefined();
        expect(
            mockTripBlockCommand.replaceOneTripBlockByDomain,
        ).toHaveBeenCalledTimes(1);
    });

    it('親から写した行（定期の列車に臨時の運用）は、臨時のダイヤの区間で突き合わせて保存できる', async () => {
        mockOperationQuery.findCalendarIdByOperationIds.mockResolvedValue([
            { operationId: 'opS', calendarId: 'special', tripCalendarId: 'p' },
        ]);
        mockItinerarySegmentQuery.findManyByCalendarId.mockImplementation(
            async ({ calendarId }: { calendarId: string }) =>
                calendarId === 'special' ? [seg('a', 'b'), seg('b', null)] : [],
        );
        vi.spyOn(TripBlockDomainBuilder, 'buildFromReplaceDto').mockReturnValue(
            {} as never,
        );
        mockTripBlockCommand.replaceOneTripBlockByDomain.mockResolvedValue({});
        await expect(
            service.replaceOneTripBlock({
                id: 'blk',
                dto: {
                    trips: [
                        {
                            calendarId: 'p',
                            tripOperationLists: [
                                {
                                    id: 'a',
                                    operationId: 'opS',
                                    nextTripOperationListId: 'b',
                                },
                                {
                                    id: 'b',
                                    operationId: 'opS',
                                    nextTripOperationListId: null,
                                },
                            ],
                        },
                    ],
                } as never,
            }),
        ).resolves.toBeDefined();
        expect(
            mockItinerarySegmentQuery.findManyByCalendarId,
        ).toHaveBeenCalledWith({ calendarId: 'special' }, txManager);
        expect(
            mockItinerarySegmentQuery.findManyByCalendarId,
        ).not.toHaveBeenCalledWith({ calendarId: 'p' });
    });

    it('ダイヤのない列車に次の運用は付けられない', async () => {
        await expect(
            service.replaceOneTripBlock({
                id: 'blk',
                dto: {
                    trips: [
                        {
                            calendarId: null,
                            tripOperationLists: [
                                { id: 'a', nextTripOperationListId: 'b' },
                            ],
                        },
                    ],
                } as never,
            }),
        ).rejects.toThrow('ダイヤのない列車には次の運用を設定できません');
    });

    it('次の運用がすべて null か省略なら、区間の読み込みはしない（現在の取得は失効のために行う）', async () => {
        await service
            .replaceOneTripBlock({
                id: 'blk',
                dto: {
                    trips: [
                        {
                            calendarId: 'c',
                            tripOperationLists: [
                                { id: 'a', nextTripOperationListId: null },
                                { id: 'b' },
                            ],
                        },
                    ],
                } as never,
            })
            .catch(() => undefined);
        expect(
            mockTripBlockQuery.findOneTripBlockByTripBlockId,
        ).toHaveBeenCalledTimes(1);
        expect(
            mockItinerarySegmentQuery.findManyByCalendarId,
        ).not.toHaveBeenCalled();
    });

    it('1 つでも次の運用があれば、今までどおり取得して検める', async () => {
        mockItinerarySegmentQuery.findManyByCalendarId.mockResolvedValue([]);
        await service
            .replaceOneTripBlock({
                id: 'blk',
                dto: {
                    trips: [
                        {
                            calendarId: 'c',
                            tripOperationLists: [
                                { id: 'a', nextTripOperationListId: 'b' },
                            ],
                        },
                    ],
                } as never,
            })
            .catch(() => undefined);
        expect(
            mockTripBlockQuery.findOneTripBlockByTripBlockId,
        ).toHaveBeenCalledTimes(1);
        expect(
            mockItinerarySegmentQuery.findManyByCalendarId,
        ).toHaveBeenCalled();
    });

    it('新しく作る列車の区間が決まり 1 とぶつかる次の運用は 422', async () => {
        const blk = { ...seg('B', null), tripBlockId: 'blk-old' };
        mockItinerarySegmentQuery.findManyByCalendarId.mockResolvedValue([
            {
                ...blk,
                id: 'B',
                tripBlockId: 'new-block-0',
                startStationId: 'X',
                startSeconds: 100,
                endSeconds: 200,
            },
            seg('Z', null),
        ]);
        await expect(
            service.createManyTripBlocks([
                {
                    trips: [
                        {
                            calendarId: 'c',
                            times: [
                                {
                                    stationId: 's',
                                    departureDays: 1,
                                    departureTime: '00:00:00',
                                    arrivalDays: null,
                                    arrivalTime: null,
                                },
                                {
                                    stationId: 'X',
                                    arrivalDays: 1,
                                    arrivalTime: '00:01:40',
                                    departureDays: 1,
                                    departureTime: '00:01:40',
                                },
                            ],
                            tripOperationLists: [
                                {
                                    operationId: 'o',
                                    startStationId: 's',
                                    endStationId: 'X',
                                    nextTripOperationListId: 'Z',
                                },
                            ],
                        },
                    ],
                },
            ] as never),
        ).rejects.toThrow('列車の途中で運番が替わる区間には');
    });

    describe('臨時の列車の「次の運用」', () => {
        const segments: Record<string, ReturnType<typeof seg>[]> = {
            parent: [seg('a', null), seg('p', null)],
            S: [seg('s', null), seg('s2', null)],
            other: [seg('x', null)],
        };
        const operationCalendars: Record<string, string> = {
            op22K: 'parent',
            op12K2: 'S',
        };
        const useSpecial = (operationMode: 'append' | 'replace' | 'none') => {
            mockCalendarQuery.findSpecialCalendarIds.mockImplementation(
                async ({ ids }: { ids: string[] }) =>
                    ids.filter((id) => id === 'S'),
            );
            mockCalendarQuery.findOneSpecialDaySource.mockResolvedValue({
                id: 'S',
                kind: 'special',
                parentCalendarIds: ['parent'],
                operationMode,
                cancelledCalendarIds: [],
            });
        };
        const save = (
            trips: {
                calendarId: string;
                lists: [id: string, operationId: string, next: string | null][];
            }[],
        ) =>
            service.replaceOneTripBlock({
                id: 'blk',
                dto: {
                    trips: trips.map(({ calendarId, lists }) => ({
                        calendarId,
                        tripOperationLists: lists.map(
                            ([id, operationId, nextTripOperationListId]) => ({
                                id,
                                operationId,
                                nextTripOperationListId,
                            }),
                        ),
                    })),
                } as never,
            });

        beforeEach(() => {
            useSpecial('append');
            mockOperationQuery.findCalendarIdByOperationIds.mockImplementation(
                async ({ operationIds }: { operationIds: string[] }) =>
                    operationIds.map((operationId) => ({
                        operationId,
                        calendarId: operationCalendars[operationId],
                        tripCalendarId: null,
                    })),
            );
            mockItinerarySegmentQuery.findManyByCalendarId.mockImplementation(
                async ({ calendarId }: { calendarId: string }) =>
                    segments[calendarId] ?? [],
            );
            vi.spyOn(
                TripBlockDomainBuilder,
                'buildFromReplaceDto',
            ).mockReturnValue({} as never);
            mockTripBlockCommand.replaceOneTripBlockByDomain.mockResolvedValue(
                {},
            );
        });

        afterEach(() => {
            mockCalendarQuery.findSpecialCalendarIds.mockResolvedValue([]);
            mockOperationQuery.findCalendarIdByOperationIds.mockResolvedValue(
                [],
            );
        });

        it('親の運用（22K）から、臨時ダイヤの運用（12K(2)）の区間へつなげる', async () => {
            await expect(
                save([{ calendarId: 'S', lists: [['a', 'op22K', 's']] }]),
            ).resolves.toBeDefined();
        });

        it('臨時ダイヤの運用から、親の運用の区間へつなげる', async () => {
            await expect(
                save([{ calendarId: 'S', lists: [['s', 'op12K2', 'p']] }]),
            ).resolves.toBeDefined();
        });

        it('臨時の設定はトランザクションの接続で読む', async () => {
            await save([{ calendarId: 'S', lists: [['a', 'op22K', 's']] }]);
            expect(
                mockCalendarQuery.findSpecialCalendarIds,
            ).toHaveBeenCalledWith(expect.anything(), txManager);
            expect(
                mockCalendarQuery.findOneSpecialDaySource,
            ).toHaveBeenCalledWith({ id: 'S' }, txManager);
        });

        it('ダイヤをまたいで輪になる「次の運用」は拒む', async () => {
            await expect(
                save([
                    {
                        calendarId: 'S',
                        lists: [
                            ['a', 'op22K', 's'],
                            ['s', 'op12K2', 'a'],
                        ],
                    },
                ]),
            ).rejects.toThrow('次の運用が輪になっています');
        });

        it('ダイヤをまたいで同じ区間を 2 つの区間が指すのは拒む', async () => {
            await expect(
                save([
                    {
                        calendarId: 'S',
                        lists: [
                            ['a', 'op22K', 's2'],
                            ['s', 'op12K2', 's2'],
                        ],
                    },
                ]),
            ).rejects.toThrow(
                'この区間はすでに別の区間の次の運用になっています',
            );
        });

        it('その臨時の日に走らないダイヤの区間は、今までどおり拒む', async () => {
            await expect(
                save([{ calendarId: 'S', lists: [['a', 'op22K', 'x']] }]),
            ).rejects.toThrow('次の運用は同じダイヤの運用の区間を選んで');
        });

        it('定期の列車から、臨時ダイヤの運用の区間へはつなげない', async () => {
            await expect(
                save([{ calendarId: 'parent', lists: [['a', 'op22K', 's']] }]),
            ).rejects.toThrow('次の運用は同じダイヤの運用の区間を選んで');
        });

        it('別の臨時ダイヤの運用がすでに指している区間は、索引に当たる前に拒む', async () => {
            mockItinerarySegmentQuery.findManyLinksTo.mockResolvedValueOnce([
                { id: 'x', nextTripOperationListId: 'p' },
            ]);
            await expect(
                save([{ calendarId: 'S', lists: [['s', 'op12K2', 'p']] }]),
            ).rejects.toThrow(
                'この区間はすでに別の区間の次の運用になっています',
            );
        });

        it('定期の列車から外した「次」を、同じ保存で臨時の列車が指せる', async () => {
            mockItinerarySegmentQuery.findManyByCalendarId.mockImplementation(
                async ({ calendarId }: { calendarId: string }) =>
                    calendarId === 'parent'
                        ? [seg('a', null), seg('b', 'p'), seg('p', null)]
                        : [],
            );
            await expect(
                save([
                    { calendarId: 'S', lists: [['a', 'op22K', 'p']] },
                    { calendarId: 'parent', lists: [['b', 'op22K', null]] },
                ]),
            ).resolves.toBeDefined();
        });
    });
});

describe('TripBlockV3Service - 保存を socket に知らせる', () => {
    let service: TripBlockV3Service;

    afterEach(() => vi.restoreAllMocks());

    beforeEach(async () => {
        vi.clearAllMocks();
        mockSharedCache.getOrLoad.mockImplementation(
            (params: { load: () => Promise<unknown> }) => params.load(),
        );
        mockSharedCache.invalidateAfterWrite.mockResolvedValue(new Map());
        const module: TestingModule = await Test.createTestingModule({
            providers: [
                TripBlockV3Service,
                { provide: TripBlockQuery, useValue: mockTripBlockQuery },
                { provide: TripBlockCommand, useValue: mockTripBlockCommand },
                {
                    provide: ItinerarySegmentQuery,
                    useValue: mockItinerarySegmentQuery,
                },
                { provide: SocketSignal, useValue: { send: mockSignalSend } },
                {
                    provide: CdnInvalidation,
                    useValue: { invalidate: mockInvalidate },
                },
                { provide: SharedCache, useValue: mockSharedCache },
                { provide: CalendarQuery, useValue: mockCalendarQuery },
                { provide: OperationQuery, useValue: mockOperationQuery },
                { provide: TripSummaryQuery, useValue: mockTripSummaryQuery },
                { provide: DataSource, useValue: mockDataSource },
            ],
        }).compile();
        service = module.get(TripBlockV3Service);
    });

    it('createManyTripBlocks は保存後に timetable を知らせる', async () => {
        vi.spyOn(TripBlocksDomainBuilder, 'buildFromCreateDto').mockReturnValue(
            [] as never,
        );
        mockTripBlockCommand.bulkCreate.mockResolvedValue([]);
        await service.createManyTripBlocks([]);
        expect(mockSignalSend).toHaveBeenCalledWith({ type: 'timetable' });
    });

    it('createManyTripBlocks の保存が失敗したら知らせない', async () => {
        vi.spyOn(TripBlocksDomainBuilder, 'buildFromCreateDto').mockReturnValue(
            [] as never,
        );
        mockTripBlockCommand.bulkCreate.mockRejectedValue(new Error('db'));
        await expect(service.createManyTripBlocks([])).rejects.toThrow('db');
        expect(mockSignalSend).not.toHaveBeenCalled();
    });

    it('replaceOneTripBlock は保存後に timetable を知らせる', async () => {
        vi.spyOn(TripBlockDomainBuilder, 'buildFromReplaceDto').mockReturnValue(
            {} as never,
        );
        mockTripBlockCommand.replaceOneTripBlockByDomain.mockResolvedValue({});
        await service.replaceOneTripBlock({
            id: 'blk',
            dto: { trips: [] } as never,
        });
        expect(mockSignalSend).toHaveBeenCalledWith({ type: 'timetable' });
    });

    it('addTripToTripBlock は保存後に timetable を知らせる', async () => {
        const trip = {};
        const from = {
            getTripByTripId: vi.fn().mockReturnValue(trip),
            removeTrip: vi.fn(),
            isTripEmpty: vi.fn().mockReturnValue(true),
        };
        const to = { addTrip: vi.fn() };
        mockTripBlockQuery.findOneTripBlockByTripId.mockResolvedValue({
            trips: [],
        });
        mockTripBlockQuery.findOneTripBlockByTripBlockId.mockResolvedValue({
            trips: [],
        });
        mockTripBlockQuery.findOneById.mockResolvedValue({ id: 'to' });
        vi.spyOn(TripBlockDomainBuilder, 'buildFromDetailsDto')
            .mockReturnValueOnce(from as never)
            .mockReturnValueOnce(to as never);
        mockTripBlockCommand.replaceOneTripBlockByDomain.mockResolvedValue({});
        mockTripBlockCommand.deleteOneTripBlockByDomain.mockResolvedValue(
            undefined,
        );
        await service.addTripToTripBlock({
            id: 'to',
            dto: { tripId: 't1' } as never,
        });
        expect(mockSignalSend).toHaveBeenCalledWith({ type: 'timetable' });
    });

    it('addTripToTripBlock が見つからなければ知らせない', async () => {
        mockTripBlockQuery.findOneTripBlockByTripId.mockResolvedValue(null);
        mockTripBlockQuery.findOneTripBlockByTripBlockId.mockResolvedValue({
            trips: [],
        });
        await expect(
            service.addTripToTripBlock({
                id: 'to',
                dto: { tripId: 't1' } as never,
            }),
        ).rejects.toThrow();
        expect(mockSignalSend).not.toHaveBeenCalled();
    });

    it('deleteTripFromTripBlock は保存後に timetable を知らせる', async () => {
        const block = {
            getTripByTripId: vi.fn().mockReturnValue({}),
            removeTrip: vi.fn(),
            isTripEmpty: vi.fn().mockReturnValue(false),
        };
        mockTripBlockQuery.findOneTripBlockByTripBlockId.mockResolvedValue({
            trips: [],
        });
        mockTripBlockQuery.findOneById.mockResolvedValue({ id: 'blk' });
        vi.spyOn(TripBlockDomainBuilder, 'buildFromDetailsDto').mockReturnValue(
            block as never,
        );
        mockTripBlockCommand.replaceOneTripBlockByDomain.mockResolvedValue({});
        await service.deleteTripFromTripBlock({
            id: 'blk',
            dto: { tripId: 't1', holdAsAnotherTripBlock: false } as never,
        });
        expect(mockSignalSend).toHaveBeenCalledWith({ type: 'timetable' });
    });

    it('deleteTripFromTripBlock が見つからなければ知らせない', async () => {
        mockTripBlockQuery.findOneTripBlockByTripBlockId.mockResolvedValue(
            null,
        );
        await expect(
            service.deleteTripFromTripBlock({
                id: 'blk',
                dto: { tripId: 't1' } as never,
            }),
        ).rejects.toThrow();
        expect(mockSignalSend).not.toHaveBeenCalled();
    });
});

describe('TripBlockV3Service - 書き込みで画面の CDN キャッシュを捨てる', () => {
    let service: TripBlockV3Service;

    afterEach(() => {
        vi.restoreAllMocks();
        mockOperationQuery.findCalendarIdByOperationIds.mockReset();
        mockOperationQuery.findCalendarIdByOperationIds.mockResolvedValue([]);
    });

    beforeEach(async () => {
        vi.clearAllMocks();
        mockSharedCache.getOrLoad.mockImplementation(
            (params: { load: () => Promise<unknown> }) => params.load(),
        );
        mockSharedCache.invalidateAfterWrite.mockResolvedValue(new Map());
        mockInvalidate.mockResolvedValue(true);
        const module: TestingModule = await Test.createTestingModule({
            providers: [
                TripBlockV3Service,
                { provide: TripBlockQuery, useValue: mockTripBlockQuery },
                { provide: TripBlockCommand, useValue: mockTripBlockCommand },
                {
                    provide: ItinerarySegmentQuery,
                    useValue: mockItinerarySegmentQuery,
                },
                { provide: SocketSignal, useValue: { send: mockSignalSend } },
                {
                    provide: CdnInvalidation,
                    useValue: { invalidate: mockInvalidate },
                },
                { provide: SharedCache, useValue: mockSharedCache },
                { provide: CalendarQuery, useValue: mockCalendarQuery },
                { provide: OperationQuery, useValue: mockOperationQuery },
                { provide: TripSummaryQuery, useValue: mockTripSummaryQuery },
                { provide: DataSource, useValue: mockDataSource },
            ],
        }).compile();
        service = module.get(TripBlockV3Service);
    });

    const tagsOf = () => {
        expect(mockInvalidate).toHaveBeenCalledTimes(1);
        return [...mockInvalidate.mock.calls[0][0].tags].sort();
    };

    const setupAdd = (
        fromCalendars: (string | null)[],
        toCalendars: (string | null)[],
    ) => {
        const from = {
            getTripByTripId: vi.fn().mockReturnValue({}),
            removeTrip: vi.fn(),
            isTripEmpty: vi.fn().mockReturnValue(false),
        };
        const to = { addTrip: vi.fn() };
        mockTripBlockQuery.findOneTripBlockByTripId.mockResolvedValue({
            trips: fromCalendars.map((calendarId) => ({ calendarId })),
        });
        mockTripBlockQuery.findOneTripBlockByTripBlockId.mockResolvedValue({
            trips: toCalendars.map((calendarId) => ({ calendarId })),
        });
        mockTripBlockQuery.findOneById.mockResolvedValue({ id: 'to' });
        vi.spyOn(TripBlockDomainBuilder, 'buildFromDetailsDto')
            .mockReturnValueOnce(from as never)
            .mockReturnValueOnce(to as never);
        mockTripBlockCommand.replaceOneTripBlockByDomain.mockResolvedValue({});
    };

    it('createManyTripBlocks は dto の全列車の calendarId（null と重複を除く）で 1 回捨てる', async () => {
        vi.spyOn(TripBlocksDomainBuilder, 'buildFromCreateDto').mockReturnValue(
            [] as never,
        );
        mockTripBlockCommand.bulkCreate.mockResolvedValue([]);
        await service.createManyTripBlocks([
            { trips: [{ calendarId: 'Cal-A' }, { calendarId: null }] },
            { trips: [{ calendarId: 'cal-a' }, { calendarId: 'cal-b' }] },
        ] as never);
        expect(tagsOf()).toEqual(['calendar:cal-a', 'calendar:cal-b']);
    });

    it('書いたら同じタグで sharedCache.invalidate も呼ぶ', async () => {
        vi.spyOn(TripBlocksDomainBuilder, 'buildFromCreateDto').mockReturnValue(
            [] as never,
        );
        mockTripBlockCommand.bulkCreate.mockResolvedValue([]);
        await service.createManyTripBlocks([
            { trips: [{ calendarId: 'cal-a' }, { calendarId: 'cal-b' }] },
        ] as never);
        expect(mockSharedCache.invalidateAfterWrite).toHaveBeenCalledTimes(1);
        expect(
            [
                ...mockSharedCache.invalidateAfterWrite.mock.calls[0][0].tags,
            ].sort(),
        ).toEqual(tagsOf());
    });

    it('書く前の検査は共有キャッシュを通さず itinerarySegmentQuery を直に呼ぶ', async () => {
        vi.spyOn(TripBlocksDomainBuilder, 'buildFromCreateDto').mockReturnValue(
            [] as never,
        );
        mockTripBlockCommand.bulkCreate.mockResolvedValue([]);
        mockItinerarySegmentQuery.findManyByCalendarId.mockResolvedValue([]);
        await service
            .createManyTripBlocks([
                {
                    trips: [
                        {
                            calendarId: 'cal-a',
                            tripOperationLists: [
                                {
                                    operationId: 'o',
                                    startStationId: 's',
                                    endStationId: 'e',
                                    nextTripOperationListId: 'x',
                                },
                            ],
                        },
                    ],
                },
            ] as never)
            .catch(() => undefined);
        expect(
            mockItinerarySegmentQuery.findManyByCalendarId,
        ).toHaveBeenCalledWith({ calendarId: 'cal-a' }, txManager);
        expect(mockSharedCache.getOrLoad).not.toHaveBeenCalled();
    });

    it('createManyTripBlocks の保存が失敗したら捨てない', async () => {
        vi.spyOn(TripBlocksDomainBuilder, 'buildFromCreateDto').mockReturnValue(
            [] as never,
        );
        mockTripBlockCommand.bulkCreate.mockRejectedValue(new Error('db'));
        await expect(
            service.createManyTripBlocks([
                { trips: [{ calendarId: 'cal-a' }] },
            ] as never),
        ).rejects.toThrow('db');
        expect(mockInvalidate).not.toHaveBeenCalled();
    });

    it('replaceOneTripBlock は、もとからある列車のダイヤを変えようとすると 422 にして書かない', async () => {
        mockTripBlockQuery.findOneTripBlockByTripBlockId.mockResolvedValue({
            trips: [
                {
                    id: 't-1',
                    calendarId: 'cal-regular',
                    tripOperationLists: [],
                },
                { id: 't-2', calendarId: 'cal-cancel', tripOperationLists: [] },
            ],
        });
        await expect(
            service.replaceOneTripBlock({
                id: 'blk',
                dto: {
                    trips: [
                        { id: 't-1', calendarId: 'cal-regular' },
                        { id: 't-2', calendarId: 'cal-regular' },
                    ],
                } as never,
            }),
        ).rejects.toMatchObject({
            context: { reason: 'trip_calendar_changed' },
        });
        expect(
            mockTripBlockCommand.replaceOneTripBlockByDomain,
        ).not.toHaveBeenCalled();
    });

    it('replaceOneTripBlock は、新しく足す列車（id なし）は開いたダイヤで書ける', async () => {
        mockTripBlockQuery.findOneTripBlockByTripBlockId.mockResolvedValue({
            trips: [
                { id: 't-2', calendarId: 'cal-cancel', tripOperationLists: [] },
            ],
        });
        vi.spyOn(TripBlockDomainBuilder, 'buildFromReplaceDto').mockReturnValue(
            {} as never,
        );
        mockTripBlockCommand.replaceOneTripBlockByDomain.mockResolvedValue({});
        await service.replaceOneTripBlock({
            id: 'blk',
            dto: {
                trips: [
                    { id: 't-2', calendarId: 'cal-cancel' },
                    { calendarId: 'cal-regular' },
                ],
            } as never,
        });
        expect(
            mockTripBlockCommand.replaceOneTripBlockByDomain,
        ).toHaveBeenCalledTimes(1);
    });

    it('replaceOneTripBlock は書き換え前と dto の calendarId を合わせて捨てる', async () => {
        mockTripBlockQuery.findOneTripBlockByTripBlockId.mockResolvedValue({
            trips: [{ calendarId: 'cal-old', tripOperationLists: [] }],
        });
        vi.spyOn(TripBlockDomainBuilder, 'buildFromReplaceDto').mockReturnValue(
            {} as never,
        );
        mockTripBlockCommand.replaceOneTripBlockByDomain.mockResolvedValue({});
        await service.replaceOneTripBlock({
            id: 'blk',
            dto: { trips: [{ calendarId: 'cal-new' }] } as never,
        });
        expect(tagsOf()).toEqual(['calendar:cal-new', 'calendar:cal-old']);
        expect(
            mockTripBlockQuery.findOneTripBlockByTripBlockId,
        ).toHaveBeenCalledTimes(1);
    });

    it('replaceOneTripBlock は列車に張った運用の臨時のダイヤも、列車のダイヤと一緒に捨てる', async () => {
        mockTripBlockQuery.findOneTripBlockByTripBlockId.mockResolvedValue({
            trips: [{ calendarId: 'cal-r', tripOperationLists: [] }],
        });
        mockOperationQuery.findCalendarIdByOperationIds.mockImplementation(
            async ({ operationIds }: { operationIds: string[] }) =>
                operationIds.map((operationId) => ({
                    operationId,
                    calendarId: 'cal-s',
                    tripCalendarId: 'cal-r',
                })),
        );
        vi.spyOn(TripBlockDomainBuilder, 'buildFromReplaceDto').mockReturnValue(
            {} as never,
        );
        mockTripBlockCommand.replaceOneTripBlockByDomain.mockResolvedValue({});
        await service.replaceOneTripBlock({
            id: 'blk',
            dto: {
                trips: [
                    {
                        calendarId: 'cal-r',
                        tripOperationLists: [{ operationId: 'op-s' }],
                    },
                ],
            } as never,
        });
        expect(tagsOf()).toEqual(['calendar:cal-r', 'calendar:cal-s']);
    });

    it('replaceOneTripBlock は外した古い結び付きの運用のダイヤも捨てる', async () => {
        mockTripBlockQuery.findOneTripBlockByTripBlockId.mockResolvedValue({
            trips: [
                {
                    calendarId: 'cal-r',
                    tripOperationLists: [{ id: 'l1', operationId: 'op-old' }],
                },
            ],
        });
        mockOperationQuery.findCalendarIdByOperationIds.mockImplementation(
            async ({ operationIds }: { operationIds: string[] }) =>
                operationIds.map((operationId) => ({
                    operationId,
                    calendarId: 'cal-old-op',
                    tripCalendarId: 'cal-r',
                })),
        );
        vi.spyOn(TripBlockDomainBuilder, 'buildFromReplaceDto').mockReturnValue(
            {} as never,
        );
        mockTripBlockCommand.replaceOneTripBlockByDomain.mockResolvedValue({});
        await service.replaceOneTripBlock({
            id: 'blk',
            dto: {
                trips: [{ calendarId: 'cal-r', tripOperationLists: [] }],
            } as never,
        });
        expect(tagsOf()).toEqual(['calendar:cal-old-op', 'calendar:cal-r']);
    });

    it('replaceOneTripBlock は書き換え前の block が無くても dto の calendarId で捨てる', async () => {
        mockTripBlockQuery.findOneTripBlockByTripBlockId.mockResolvedValue(
            null,
        );
        vi.spyOn(TripBlockDomainBuilder, 'buildFromReplaceDto').mockReturnValue(
            {} as never,
        );
        mockTripBlockCommand.replaceOneTripBlockByDomain.mockResolvedValue({});
        await service.replaceOneTripBlock({
            id: 'blk',
            dto: { trips: [{ calendarId: 'cal-new' }] } as never,
        });
        expect(tagsOf()).toEqual(['calendar:cal-new']);
    });

    it('replaceOneTripBlock の保存が失敗したら捨てない', async () => {
        mockTripBlockQuery.findOneTripBlockByTripBlockId.mockResolvedValue({
            trips: [{ calendarId: 'cal-old' }],
        });
        vi.spyOn(TripBlockDomainBuilder, 'buildFromReplaceDto').mockReturnValue(
            {} as never,
        );
        mockTripBlockCommand.replaceOneTripBlockByDomain.mockRejectedValue(
            new Error('db'),
        );
        await expect(
            service.replaceOneTripBlock({
                id: 'blk',
                dto: { trips: [{ calendarId: 'cal-new' }] } as never,
            }),
        ).rejects.toThrow('db');
        expect(mockInvalidate).not.toHaveBeenCalled();
    });

    it('addTripToTripBlock は from と to の calendarId で捨てる', async () => {
        setupAdd(['cal-from'], ['cal-to', null]);
        await service.addTripToTripBlock({
            id: 'to',
            dto: { tripId: 't1' } as never,
        });
        expect(tagsOf()).toEqual(['calendar:cal-from', 'calendar:cal-to']);
    });

    it('addTripToTripBlock の列車の calendarId がすべて null なら CDN を捨てない', async () => {
        setupAdd([null], [null]);
        await service.addTripToTripBlock({
            id: 'to',
            dto: { tripId: 't1' } as never,
        });
        expect(mockInvalidate).not.toHaveBeenCalled();
    });

    it('addTripToTripBlock が見つからなければ捨てない', async () => {
        mockTripBlockQuery.findOneTripBlockByTripId.mockResolvedValue(null);
        mockTripBlockQuery.findOneTripBlockByTripBlockId.mockResolvedValue({
            trips: [],
        });
        await expect(
            service.addTripToTripBlock({
                id: 'to',
                dto: { tripId: 't1' } as never,
            }),
        ).rejects.toThrow();
        expect(mockInvalidate).not.toHaveBeenCalled();
    });

    const setupDelete = () => {
        const block = {
            getTripByTripId: vi.fn().mockReturnValue({}),
            removeTrip: vi.fn(),
            isTripEmpty: vi.fn().mockReturnValue(false),
        };
        mockTripBlockQuery.findOneTripBlockByTripBlockId.mockResolvedValue({
            trips: [{ calendarId: 'cal-a' }, { calendarId: 'cal-b' }],
        });
        mockTripBlockQuery.findOneById.mockResolvedValue({ id: 'blk' });
        vi.spyOn(TripBlockDomainBuilder, 'buildFromDetailsDto').mockReturnValue(
            block as never,
        );
        mockTripBlockCommand.replaceOneTripBlockByDomain.mockResolvedValue({});
    };

    it.each([false, true])(
        'deleteTripFromTripBlock（holdAsAnotherTripBlock: %s）は対象 block の calendarId で捨てる',
        async (holdAsAnotherTripBlock) => {
            setupDelete();
            await service.deleteTripFromTripBlock({
                id: 'blk',
                dto: { tripId: 't1', holdAsAnotherTripBlock } as never,
            });
            expect(tagsOf()).toEqual(['calendar:cal-a', 'calendar:cal-b']);
        },
    );

    const sharedTagsOf = () => {
        expect(mockSharedCache.invalidateAfterWrite).toHaveBeenCalledTimes(1);
        return [
            ...mockSharedCache.invalidateAfterWrite.mock.calls[0][0].tags,
        ].sort();
    };

    it('replaceOneTripBlock は CDN と同じタグで sharedCache.invalidate も呼ぶ', async () => {
        mockTripBlockQuery.findOneTripBlockByTripBlockId.mockResolvedValue({
            trips: [{ calendarId: 'cal-old', tripOperationLists: [] }],
        });
        vi.spyOn(TripBlockDomainBuilder, 'buildFromReplaceDto').mockReturnValue(
            {} as never,
        );
        mockTripBlockCommand.replaceOneTripBlockByDomain.mockResolvedValue({});
        await service.replaceOneTripBlock({
            id: 'blk',
            dto: { trips: [{ calendarId: 'cal-new' }] } as never,
        });
        expect(sharedTagsOf()).toEqual(tagsOf());
        expect(sharedTagsOf()).toEqual([
            'calendar:cal-new',
            'calendar:cal-old',
        ]);
    });

    it('addTripToTripBlock は CDN と同じタグで sharedCache.invalidate も呼ぶ', async () => {
        setupAdd(['cal-from'], ['cal-to', null]);
        await service.addTripToTripBlock({
            id: 'to',
            dto: { tripId: 't1' } as never,
        });
        expect(sharedTagsOf()).toEqual(tagsOf());
        expect(sharedTagsOf()).toEqual([
            'calendar:cal-from',
            'calendar:cal-to',
        ]);
    });

    it.each([false, true])(
        'deleteTripFromTripBlock（holdAsAnotherTripBlock: %s）は CDN と同じタグで sharedCache.invalidate も呼ぶ',
        async (holdAsAnotherTripBlock) => {
            setupDelete();
            await service.deleteTripFromTripBlock({
                id: 'blk',
                dto: { tripId: 't1', holdAsAnotherTripBlock } as never,
            });
            expect(sharedTagsOf()).toEqual(tagsOf());
            expect(sharedTagsOf()).toEqual([
                'calendar:cal-a',
                'calendar:cal-b',
            ]);
        },
    );

    it('保存が失敗したら sharedCache.invalidate も呼ばない', async () => {
        mockTripBlockQuery.findOneTripBlockByTripBlockId.mockResolvedValue({
            trips: [{ calendarId: 'cal-old' }],
        });
        vi.spyOn(TripBlockDomainBuilder, 'buildFromReplaceDto').mockReturnValue(
            {} as never,
        );
        mockTripBlockCommand.replaceOneTripBlockByDomain.mockRejectedValue(
            new Error('db'),
        );
        await expect(
            service.replaceOneTripBlock({
                id: 'blk',
                dto: { trips: [{ calendarId: 'cal-new' }] } as never,
            }),
        ).rejects.toThrow('db');
        expect(mockSharedCache.invalidateAfterWrite).not.toHaveBeenCalled();
    });

    it('deleteTripFromTripBlock が見つからなければ捨てない', async () => {
        mockTripBlockQuery.findOneTripBlockByTripBlockId.mockResolvedValue(
            null,
        );
        await expect(
            service.deleteTripFromTripBlock({
                id: 'blk',
                dto: { tripId: 't1' } as never,
            }),
        ).rejects.toThrow();
        expect(mockInvalidate).not.toHaveBeenCalled();
    });
});

describe('TripBlockV3Service - trip summaries', () => {
    let service: TripBlockV3Service;

    beforeEach(async () => {
        vi.clearAllMocks();
        mockSharedCache.getOrLoad.mockImplementation(
            (params: { load: () => Promise<unknown> }) => params.load(),
        );
        mockCalendarQuery.findChildCalendarIds.mockResolvedValue(['c2']);
        const module: TestingModule = await Test.createTestingModule({
            providers: [
                TripBlockV3Service,
                { provide: TripBlockQuery, useValue: mockTripBlockQuery },
                { provide: TripBlockCommand, useValue: mockTripBlockCommand },
                {
                    provide: ItinerarySegmentQuery,
                    useValue: mockItinerarySegmentQuery,
                },
                { provide: SocketSignal, useValue: { send: mockSignalSend } },
                {
                    provide: CdnInvalidation,
                    useValue: { invalidate: mockInvalidate },
                },
                { provide: SharedCache, useValue: mockSharedCache },
                { provide: CalendarQuery, useValue: mockCalendarQuery },
                { provide: OperationQuery, useValue: mockOperationQuery },
                { provide: TripSummaryQuery, useValue: mockTripSummaryQuery },
                { provide: DataSource, useValue: mockDataSource },
            ],
        }).compile();
        service = module.get(TripBlockV3Service);
    });

    it('findTripSummaries は子を広げた id で引き、共有キャッシュに載せる', async () => {
        const expected = [{ tripId: 't1' }];
        mockTripSummaryQuery.findManyByCalendarIds.mockResolvedValue(expected);

        const result = await service.findTripSummaries({
            calendarId: 'c1',
            tripDirection: 0,
            bypassCache: true,
        });

        expect(mockCalendarQuery.findChildCalendarIds).toHaveBeenCalledWith({
            parentCalendarId: 'c1',
            kinds: ['cancellable'],
        });
        expect(mockTripSummaryQuery.findManyByCalendarIds).toHaveBeenCalledWith(
            {
                calendarIds: ['c1', 'c2'],
                tripDirection: 0,
                stationId: undefined,
            },
        );
        const [call] = callsOf('trip-summaries-v2');
        expect(call.key).toEqual(['c1,c2', 0, '']);
        expect(call.tags).toEqual(calendarCacheTags(['c1', 'c2']));
        expect(call.bypass).toBe(true);
        expect(result).toBe(expected);
    });

    it('findTripSummaries は stationId をキーと query に渡す', async () => {
        mockTripSummaryQuery.findManyByCalendarIds.mockResolvedValue([]);

        await service.findTripSummaries({
            calendarId: 'c1',
            tripDirection: 0,
            stationId: 's5',
        });

        expect(mockTripSummaryQuery.findManyByCalendarIds).toHaveBeenCalledWith(
            { calendarIds: ['c1', 'c2'], tripDirection: 0, stationId: 's5' },
        );
        const [call] = callsOf('trip-summaries-v2');
        expect(call.key).toEqual(['c1,c2', 0, 's5']);
    });

    it('findTripSummaries は tripDirection を省くと、キーの向きの欄を空文字にして 0・1 と別に持つ', async () => {
        mockTripSummaryQuery.findManyByCalendarIds.mockResolvedValue([]);

        await service.findTripSummaries({ calendarId: 'c1' });

        expect(mockTripSummaryQuery.findManyByCalendarIds).toHaveBeenCalledWith(
            {
                calendarIds: ['c1', 'c2'],
                tripDirection: undefined,
                stationId: undefined,
            },
        );
        const [call] = callsOf('trip-summaries-v2');
        expect(call.key).toEqual(['c1,c2', '', '']);
    });

    it('findTripSummariesByTripBlockId は結果をそのまま返し、共有キャッシュに載せない', async () => {
        mockTripSummaryQuery.findManyByTripBlockId.mockResolvedValue([]);

        const result = await service.findTripSummariesByTripBlockId('b1');

        expect(mockTripSummaryQuery.findManyByTripBlockId).toHaveBeenCalledWith(
            'b1',
        );
        expect(callsOf('trip-summaries-v2')).toHaveLength(0);
        expect(result).toEqual([]);
    });
});

describe('TripBlockV3Service - 書き込みを臨時ダイヤの書き込みと同じロックで並べる', () => {
    const LOCK =
        "query:SELECT pg_advisory_xact_lock(hashtext('timetable-write'))";
    let service: TripBlockV3Service;

    afterEach(() => vi.restoreAllMocks());

    beforeEach(async () => {
        vi.clearAllMocks();
        txCalls.length = 0;
        // 決まりそのものは別の spec で確かめる。ここでは読む場所と順番だけを見る
        vi.spyOn(NextOperationPolicy, 'validate').mockImplementation(
            () => undefined,
        );
        mockSharedCache.invalidateAfterWrite.mockImplementation(async () => {
            txCalls.push('invalidate');
            return new Map();
        });
        mockInvalidate.mockResolvedValue(true);
        mockSignalSend.mockImplementation(async () => {
            txCalls.push('signal');
        });
        mockOperationQuery.findCalendarIdByOperationIds.mockResolvedValue([]);
        mockItinerarySegmentQuery.findManyByCalendarId.mockImplementation(
            async () => {
                txCalls.push('segments');
                return [];
            },
        );
        mockTripBlockQuery.findOneTripBlockByTripBlockId.mockImplementation(
            async () => {
                txCalls.push('findBlock');
                return {
                    id: 'blk',
                    trips: [
                        {
                            id: 't-1',
                            calendarId: 'cal-r',
                            tripOperationLists: [],
                        },
                    ],
                };
            },
        );
        mockTripBlockQuery.findOneTripBlockByTripId.mockImplementation(
            async () => {
                txCalls.push('findBlockByTrip');
                return {
                    id: 'from',
                    trips: [
                        {
                            id: 't-9',
                            calendarId: 'cal-r',
                            tripOperationLists: [],
                        },
                    ],
                };
            },
        );
        mockTripBlockQuery.findOneById.mockImplementation(async () => {
            txCalls.push('findResult');
            return { id: 'blk' };
        });
        mockTripBlockCommand.replaceOneTripBlockByDomain.mockImplementation(
            async () => {
                txCalls.push('replace');
                return { id: 'blk' };
            },
        );
        mockTripBlockCommand.bulkCreate.mockImplementation(async () => {
            txCalls.push('bulkCreate');
            return [];
        });
        mockTripBlockCommand.deleteOneTripBlockByDomain.mockImplementation(
            async () => {
                txCalls.push('delete');
                return {};
            },
        );
        const module: TestingModule = await Test.createTestingModule({
            providers: [
                TripBlockV3Service,
                { provide: TripBlockQuery, useValue: mockTripBlockQuery },
                { provide: TripBlockCommand, useValue: mockTripBlockCommand },
                {
                    provide: ItinerarySegmentQuery,
                    useValue: mockItinerarySegmentQuery,
                },
                { provide: SocketSignal, useValue: { send: mockSignalSend } },
                {
                    provide: CdnInvalidation,
                    useValue: { invalidate: mockInvalidate },
                },
                { provide: SharedCache, useValue: mockSharedCache },
                { provide: CalendarQuery, useValue: mockCalendarQuery },
                { provide: OperationQuery, useValue: mockOperationQuery },
                { provide: TripSummaryQuery, useValue: mockTripSummaryQuery },
                { provide: DataSource, useValue: mockDataSource },
            ],
        }).compile();
        service = module.get(TripBlockV3Service);
    });

    it('replaceOneTripBlock は、ロックを取ってから同じトランザクションで読み・検め・書き、失効と合図はコミットのあと', async () => {
        vi.spyOn(TripBlockDomainBuilder, 'buildFromReplaceDto').mockReturnValue(
            {} as never,
        );
        await service.replaceOneTripBlock({
            id: 'blk',
            dto: {
                trips: [
                    {
                        id: 't-1',
                        calendarId: 'cal-r',
                        tripOperationLists: [
                            {
                                operationId: 'op-1',
                                startStationId: 'a',
                                endStationId: 'b',
                                nextTripOperationListId: 'x',
                            },
                        ],
                    },
                ],
            } as never,
        });

        expect(txCalls).toEqual([
            'begin',
            LOCK,
            'findBlock',
            'segments',
            'replace',
            'commit',
            'invalidate',
            'signal',
        ]);
        expect(
            mockTripBlockQuery.findOneTripBlockByTripBlockId,
        ).toHaveBeenCalledWith('blk', txManager);
        expect(
            mockItinerarySegmentQuery.findManyByCalendarId,
        ).toHaveBeenCalledWith({ calendarId: 'cal-r' }, txManager);
        expect(
            mockTripBlockCommand.replaceOneTripBlockByDomain,
        ).toHaveBeenCalledWith({}, txManager);
        // 書き換え前の運用のダイヤも、同じトランザクションで読む
        expect(
            mockOperationQuery.findCalendarIdByOperationIds,
        ).toHaveBeenCalledWith({ operationIds: ['op-1'] }, txManager);
    });

    it('replaceOneTripBlock は、ロックの中で読んだ列車のダイヤで検め、変わっていれば書かずに 422', async () => {
        await expect(
            service.replaceOneTripBlock({
                id: 'blk',
                dto: {
                    trips: [{ id: 't-1', calendarId: 'cal-other' }],
                } as never,
            }),
        ).rejects.toMatchObject({
            context: { reason: 'trip_calendar_changed' },
        });
        expect(txCalls).toEqual(['begin', LOCK, 'findBlock']);
        expect(mockInvalidate).not.toHaveBeenCalled();
        expect(mockSignalSend).not.toHaveBeenCalled();
    });

    it('createManyTripBlocks は、ロックを取ってから同じトランザクションで検め・書く', async () => {
        vi.spyOn(TripBlocksDomainBuilder, 'buildFromCreateDto').mockReturnValue(
            [] as never,
        );
        await service.createManyTripBlocks([
            {
                trips: [
                    {
                        calendarId: 'cal-r',
                        tripOperationLists: [
                            {
                                operationId: 'op-1',
                                startStationId: 'a',
                                endStationId: 'b',
                                nextTripOperationListId: 'x',
                            },
                        ],
                    },
                ],
            },
        ] as never);

        expect(txCalls).toEqual([
            'begin',
            LOCK,
            'segments',
            'bulkCreate',
            'commit',
            'invalidate',
            'signal',
        ]);
        expect(
            mockItinerarySegmentQuery.findManyByCalendarId,
        ).toHaveBeenCalledWith({ calendarId: 'cal-r' }, txManager);
        expect(mockTripBlockCommand.bulkCreate).toHaveBeenCalledWith(
            [],
            txManager,
        );
    });

    it('addTripToTripBlock は、ロックを取ってから同じトランザクションで読み・書き、空になったまとまりも消す', async () => {
        vi.spyOn(
            TripBlockDomainBuilder,
            'buildFromDetailsDto',
        ).mockImplementation(
            (dto: { id: string }) =>
                ({
                    id: dto.id,
                    getTripByTripId: () => ({}),
                    removeTrip: () => undefined,
                    addTrip: () => undefined,
                    isTripEmpty: () => dto.id === 'from',
                }) as never,
        );
        await service.addTripToTripBlock({
            id: 'blk',
            dto: { tripId: 't-9' } as never,
        });

        expect(txCalls).toEqual([
            'begin',
            LOCK,
            'findBlockByTrip',
            'findBlock',
            'replace',
            'findResult',
            'delete',
            'commit',
            'invalidate',
            'signal',
        ]);
        expect(
            mockTripBlockQuery.findOneTripBlockByTripId,
        ).toHaveBeenCalledWith('t-9', txManager);
        expect(
            mockTripBlockQuery.findOneTripBlockByTripBlockId,
        ).toHaveBeenCalledWith('blk', txManager);
        expect(mockTripBlockQuery.findOneById).toHaveBeenCalledWith(
            { id: 'blk' },
            txManager,
        );
        expect(
            mockTripBlockCommand.replaceOneTripBlockByDomain,
        ).toHaveBeenCalledWith(expect.anything(), txManager);
        expect(
            mockTripBlockCommand.deleteOneTripBlockByDomain,
        ).toHaveBeenCalledWith(expect.anything(), txManager);
    });

    it('deleteTripFromTripBlock は、ロックを取ってから同じトランザクションで読み・書く', async () => {
        vi.spyOn(TripBlockDomainBuilder, 'buildFromDetailsDto').mockReturnValue(
            {
                getTripByTripId: () => ({}),
                removeTrip: () => undefined,
                isTripEmpty: () => true,
            } as never,
        );
        await service.deleteTripFromTripBlock({
            id: 'blk',
            dto: { tripId: 't-1', holdAsAnotherTripBlock: false } as never,
        });

        expect(txCalls).toEqual([
            'begin',
            LOCK,
            'findBlock',
            'replace',
            'findResult',
            'delete',
            'commit',
            'invalidate',
            'signal',
        ]);
        expect(
            mockTripBlockQuery.findOneTripBlockByTripBlockId,
        ).toHaveBeenCalledWith('blk', txManager);
        expect(mockTripBlockQuery.findOneById).toHaveBeenCalledWith(
            { id: 'blk' },
            txManager,
        );
        expect(
            mockTripBlockCommand.replaceOneTripBlockByDomain,
        ).toHaveBeenCalledWith(expect.anything(), txManager);
        expect(
            mockTripBlockCommand.deleteOneTripBlockByDomain,
        ).toHaveBeenCalledWith(expect.anything(), txManager);
    });
});

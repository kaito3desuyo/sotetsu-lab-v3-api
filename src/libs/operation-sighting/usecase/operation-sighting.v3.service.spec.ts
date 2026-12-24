import type { MockedFunction } from 'vitest';
import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import dayjs from 'dayjs';
import customParseFormat from 'dayjs/plugin/customParseFormat.js';
import timezone from 'dayjs/plugin/timezone.js';
import utc from 'dayjs/plugin/utc.js';
import { DataSource } from 'typeorm';
import { lockFormationCache } from '../infrastructure/command/formation-cache-lock.js';
import { OperationSightingLatestCacheCommand } from '../infrastructure/command/operation-sighting-latest-cache.command.js';
import { OperationSightingCommand } from '../infrastructure/command/operation-sighting.command.js';
import { OperationSightingAuthorCommand } from '../infrastructure/command/operation-sighting-author.command.js';
import { UserAccessTraceService } from '../../user/usecase/user-access-trace.service.js';
import { CdnInvalidation } from '../../../core/modules/cdn-invalidation/cdn-invalidation.js';
import { SocketSignal } from '../../../core/modules/socket-signal/socket-signal.js';
import { OperationSightingLatestCacheQuery } from '../infrastructure/queries/operation-sighting-latest-cache.query.js';
import { OperationSightingQuery } from '../infrastructure/queries/operation-sighting.query.js';
import { DailyTimetableReader } from '../../calendar/usecase/daily-timetable.reader.js';
import { FormationQuery } from '../../formation/infrastructure/queries/formation.query.js';
import type { SpecialDayReader } from '../../calendar/usecase/special-day.reader.js';
import { DaySegmentFilter } from '../../operation/usecase/day-segment.filter.js';
import { ItinerarySegmentReader } from '../../operation/usecase/itinerary-segment.reader.js';
import { OperationQuery } from '../../operation/infrastructure/queries/operation.query.js';
import { UseCaseError } from '../../../core/classes/custom-error.js';
import { UnexpectedError } from '../../../core/classes/unexpected-error.js';
import {
    INVALIDATE_MANY_TIME_BUDGET_MS,
    INVALIDATE_MANY_UNEXPECTED_MESSAGE,
    OperationSightingV3Service,
} from './operation-sighting.v3.service.js';

dayjs.extend(utc);
dayjs.extend(timezone);
dayjs.extend(customParseFormat);
dayjs.tz.setDefault('Asia/Tokyo');

vi.mock('../infrastructure/command/formation-cache-lock.js', () => ({
    lockFormationCache: vi.fn().mockResolvedValue(undefined),
}));
const mockLock = vi.mocked(lockFormationCache);

/** calendarId を持つ運用の最小の形 */
const opOf = (id: string, operationNumber: string, calendarId = 'cal-1') => ({
    id,
    operationNumber,
    calendarId,
});

type AnyMock = MockedFunction<(...args: any[]) => any>;

const mockManager: any = {};
const mockSave: AnyMock = vi.fn();
const mockOperationSightingCommand = { save: mockSave };
const mockAuthorCreate: AnyMock = vi.fn();
const mockOperationSightingAuthorCommand = { create: mockAuthorCreate };
const mockRecordPost: AnyMock = vi.fn().mockResolvedValue(undefined);
const mockPurgeExpiredIfDue: AnyMock = vi.fn().mockResolvedValue(undefined);
const mockAccessTraces = {
    recordPost: mockRecordPost,
    purgeExpiredIfDue: mockPurgeExpiredIfDue,
};
const mockSignalSend: AnyMock = vi.fn().mockResolvedValue(undefined);
const mockSocketSignal = { send: mockSignalSend };
const mockInvalidate: AnyMock = vi.fn().mockResolvedValue(undefined);
const mockCdnInvalidation = { invalidate: mockInvalidate };
const mockOperationSightingLatestCacheCommand = {
    save: vi.fn() as AnyMock,
    remove: vi.fn() as AnyMock,
};
const mockOperationSightingLatestCacheQuery = {
    findOneByFormationNumber: vi.fn() as AnyMock,
    findManyLatestGroupByFormationByOperationNumbersAndSightingTimeRange:
        vi.fn() as AnyMock,
    findManyByFormationNumbers: vi.fn() as AnyMock,
};
const mockOperationSightingQuery = {
    findOneById: vi.fn() as AnyMock,
    findOneLatestByOperationNumberAndBeforeSightingTime: vi.fn() as AnyMock,
    findOneLatestByFormationNumberAndBeforeSightingTime: vi.fn() as AnyMock,
    findManyLatestByOperationNumbersAndBeforeSightingTime: vi.fn() as AnyMock,
    findManyLatestByFormationNumbersAndBeforeSightingTime: vi.fn() as AnyMock,
    findManyBySightingTimeRange: vi.fn() as AnyMock,
    findManyBySpecificPeriod: vi.fn() as AnyMock,
};
/** 絞りは day-segment.filter.spec で確かめる。ここでは通すだけ */
const mockDaySegmentFilter = {
    apply: vi.fn(async (segments: unknown[], _daily?: unknown) => segments),
};

const mockItinerarySegmentReader = {
    findManyByCalendarIds: vi.fn() as AnyMock,
};
const mockDataSource = {
    transaction: vi
        .fn()
        .mockImplementation(async (fn: any) => fn(mockManager)) as AnyMock,
};
const mockDaily = { resolve: vi.fn() as AnyMock };
const dailyOf = (id: string, startDate = '2026-01-01') => ({
    date: '2026-06-01',
    regulars: [{ id, startDate, kind: 'regular' }],
    tripCalendarIds: [id],
    operationCalendarIds: [id],
});
const mockFormationQuery = {
    findManyBySpecificPeriod: vi.fn() as AnyMock,
    findOneByAgencyIdAndFormationNumberAndDate: vi.fn() as AnyMock,
    findOneByAgencyIdAndVehicleNumberAndDate: vi.fn() as AnyMock,
};
const mockOperationQuery = {
    findManyByCalendarIdsAndOperationNumber: vi.fn() as AnyMock,
    findManyByCalendarIds: vi.fn() as AnyMock,
};

async function buildService(): Promise<OperationSightingV3Service> {
    // 既定は区間なし・今日の目撃なし（今の判定の経路を使う）
    mockItinerarySegmentReader.findManyByCalendarIds.mockResolvedValue([]);
    mockOperationSightingQuery.findManyBySightingTimeRange.mockResolvedValue(
        [],
    );
    const module: TestingModule = await Test.createTestingModule({
        providers: [
            OperationSightingV3Service,
            { provide: DataSource, useValue: mockDataSource },
            {
                provide: OperationSightingCommand,
                useValue: mockOperationSightingCommand,
            },
            {
                provide: OperationSightingAuthorCommand,
                useValue: mockOperationSightingAuthorCommand,
            },
            { provide: SocketSignal, useValue: mockSocketSignal },
            { provide: UserAccessTraceService, useValue: mockAccessTraces },
            { provide: CdnInvalidation, useValue: mockCdnInvalidation },
            {
                provide: OperationSightingLatestCacheCommand,
                useValue: mockOperationSightingLatestCacheCommand,
            },
            {
                provide: OperationSightingLatestCacheQuery,
                useValue: mockOperationSightingLatestCacheQuery,
            },
            {
                provide: OperationSightingQuery,
                useValue: mockOperationSightingQuery,
            },
            { provide: DailyTimetableReader, useValue: mockDaily },
            { provide: FormationQuery, useValue: mockFormationQuery },
            { provide: OperationQuery, useValue: mockOperationQuery },
            {
                provide: ItinerarySegmentReader,
                useValue: mockItinerarySegmentReader,
            },
            { provide: DaySegmentFilter, useValue: mockDaySegmentFilter },
        ],
    }).compile();
    return module.get(OperationSightingV3Service);
}

describe('OperationSightingV3Service - write side cache', () => {
    let service: OperationSightingV3Service;

    beforeEach(async () => {
        vi.clearAllMocks();
        mockDataSource.transaction.mockImplementation(async (fn: any) =>
            fn(mockManager),
        );
        service = await buildService();
    });

    it('invalidate: キャッシュターゲットかつ前の有効目撃がない場合、cache が削除される', async () => {
        const sightingId = 'sighting-uuid';
        const dto = {
            operationSightingId: sightingId,
            formationId: 'f-id',
            operationId: 'o-id',
            sightingTime: new Date('2026-05-01T10:00:00+09:00'),
            operation: { operationNumber: '61' },
            formation: { formationNumber: '8001' },
            invalidation: null,
            managementLogs: [],
        };
        mockOperationSightingQuery.findOneById.mockResolvedValue(dto);
        mockOperationSightingLatestCacheQuery.findOneByFormationNumber.mockResolvedValue(
            {
                id: 'cache-uuid',
                operationSightingId: sightingId,
                operationNumber: '61',
                formationNumber: '8001',
                sightingTime: '2026-05-01T10:00:00+09:00',
            },
        );
        mockOperationSightingQuery.findOneLatestByFormationNumberAndBeforeSightingTime.mockResolvedValue(
            null,
        );
        mockSave.mockResolvedValue({ operationSightingId: sightingId });

        await service.invalidate({
            operationSightingId: sightingId,
            userId: 'u1',
            reason: 'test',
        });

        expect(
            mockOperationSightingLatestCacheCommand.remove,
        ).toHaveBeenCalledWith(
            expect.objectContaining({
                props: expect.objectContaining({ formationNumber: '8001' }),
            }),
            mockManager,
        );
        expect(
            mockOperationSightingLatestCacheCommand.save,
        ).not.toHaveBeenCalled();
        expect(mockSignalSend).toHaveBeenCalledWith({ type: 'sighting' });
    });

    it('invalidate: キャッシュターゲットかつ前の有効目撃がある場合、cache が付け替えられる', async () => {
        const sightingId = 'sighting-uuid';
        const dto = {
            operationSightingId: sightingId,
            formationId: 'f-id',
            operationId: 'o-id',
            sightingTime: new Date('2026-05-02T10:00:00+09:00'),
            operation: { operationNumber: '61' },
            formation: { formationNumber: '8001' },
            invalidation: null,
            managementLogs: [],
        };
        const prevSighting = {
            operationSightingId: 'sighting-prev',
            operation: { operationNumber: '61' },
            formation: { formationNumber: '8001' },
            sightingTime: new Date('2026-05-01T10:00:00+09:00'),
        };
        mockOperationSightingQuery.findOneById.mockResolvedValue(dto);
        mockOperationSightingLatestCacheQuery.findOneByFormationNumber.mockResolvedValue(
            {
                id: 'cache-uuid',
                operationSightingId: sightingId,
                operationNumber: '61',
                formationNumber: '8001',
                sightingTime: '2026-05-02T10:00:00+09:00',
            },
        );
        mockOperationSightingQuery.findOneLatestByFormationNumberAndBeforeSightingTime.mockResolvedValue(
            prevSighting,
        );
        mockSave.mockResolvedValue({ operationSightingId: sightingId });

        await service.invalidate({
            operationSightingId: sightingId,
            userId: 'u1',
            reason: 'test',
        });

        expect(mockOperationSightingLatestCacheCommand.save).toHaveBeenCalled();
        const savedCache = mockOperationSightingLatestCacheCommand.save.mock
            .calls[0][0] as any;
        expect(savedCache.props.operationSightingId).toBe('sighting-prev');
        expect(
            mockOperationSightingLatestCacheCommand.remove,
        ).not.toHaveBeenCalled();
        expect(mockSignalSend).toHaveBeenCalledWith({ type: 'sighting' });
    });

    it('invalidate: キャッシュターゲットでない場合、cache は変更されない', async () => {
        const sightingId = 'sighting-old';
        const dto = {
            operationSightingId: sightingId,
            formationId: 'f-id',
            operationId: 'o-id',
            sightingTime: new Date('2026-04-30T10:00:00+09:00'),
            operation: { operationNumber: '61' },
            formation: { formationNumber: '8001' },
            invalidation: null,
            managementLogs: [],
        };
        mockOperationSightingQuery.findOneById.mockResolvedValue(dto);
        mockOperationSightingLatestCacheQuery.findOneByFormationNumber.mockResolvedValue(
            {
                id: 'cache-uuid',
                operationSightingId: 'sighting-newer',
                operationNumber: '62',
                formationNumber: '8001',
                sightingTime: '2026-05-01T10:00:00+09:00',
            },
        );
        mockSave.mockResolvedValue({ operationSightingId: sightingId });

        await service.invalidate({
            operationSightingId: sightingId,
            userId: 'u1',
            reason: 'test',
        });

        expect(
            mockOperationSightingLatestCacheCommand.save,
        ).not.toHaveBeenCalled();
        expect(
            mockOperationSightingLatestCacheCommand.remove,
        ).not.toHaveBeenCalled();
        expect(mockSignalSend).toHaveBeenCalledWith({ type: 'sighting' });
    });

    it('restore: 現在のキャッシュより新しい場合、cache が更新される', async () => {
        const sightingId = 'sighting-uuid';
        const dto = {
            operationSightingId: sightingId,
            formationId: 'f-id',
            operationId: 'o-id',
            sightingTime: new Date('2026-05-02T10:00:00+09:00'),
            operation: { operationNumber: '62' },
            formation: { formationNumber: '8001' },
            invalidation: {
                operationSightingId: sightingId,
                operationSightingInvalidationId: 'inv-id',
            },
            managementLogs: [],
        };
        mockOperationSightingQuery.findOneById.mockResolvedValue(dto);
        mockOperationSightingLatestCacheQuery.findOneByFormationNumber.mockResolvedValue(
            {
                id: 'cache-uuid',
                operationSightingId: 'sighting-older',
                operationNumber: '61',
                formationNumber: '8001',
                sightingTime: '2026-05-01T10:00:00+09:00',
            },
        );
        mockSave.mockResolvedValue({ operationSightingId: sightingId });

        await service.restore({
            operationSightingId: sightingId,
            userId: 'u1',
            reason: 'test',
        });

        expect(mockOperationSightingLatestCacheCommand.save).toHaveBeenCalled();
        const savedCache = mockOperationSightingLatestCacheCommand.save.mock
            .calls[0][0] as any;
        expect(savedCache.props.operationSightingId).toBe(sightingId);
        expect(savedCache.props.operationNumber).toBe('62');
        expect(mockSignalSend).toHaveBeenCalledWith({ type: 'sighting' });
    });
});

describe('OperationSightingV3Service - 編成ごとの lock', () => {
    let service: OperationSightingV3Service;
    const sightingId = 'sighting-uuid';
    const baseDto = {
        operationSightingId: sightingId,
        formationId: 'f-id',
        operationId: 'o-id',
        sightingTime: new Date('2026-05-02T10:00:00+09:00'),
        operation: { operationNumber: '62' },
        formation: { formationNumber: '8001' },
        invalidation: undefined,
        managementLogs: [],
    };
    const invalidated = {
        operationSightingId: sightingId,
        operationSightingInvalidationId: 'inv-id',
    };
    const params = {
        operationSightingId: sightingId,
        userId: 'u1',
        reason: 'r',
    };

    beforeEach(async () => {
        vi.clearAllMocks();
        mockDataSource.transaction.mockImplementation(async (fn: any) =>
            fn(mockManager),
        );
        service = await buildService();
        mockSave.mockResolvedValue({ operationSightingId: sightingId });
    });

    it('post: transaction の中で lock → 同じ manager でキャッシュを読む。外では読まない', async () => {
        const order: string[] = [];
        mockDaily.resolve.mockResolvedValue(dailyOf('cal-1'));
        mockFormationQuery.findOneByAgencyIdAndFormationNumberAndDate.mockResolvedValue(
            { id: 'f-1', formationNumber: '10708' },
        );
        mockOperationQuery.findManyByCalendarIdsAndOperationNumber.mockResolvedValue(
            [opOf('op-100', '100')],
        );
        mockDataSource.transaction.mockImplementation(async (fn: any) => {
            order.push('tx-start');
            const r = await fn(mockManager);
            order.push('tx-end');
            return r;
        });
        mockLock.mockImplementation(async () => {
            order.push('lock');
        });
        mockOperationSightingLatestCacheQuery.findOneByFormationNumber.mockImplementation(
            async () => {
                order.push('read-cache');
                return null;
            },
        );
        mockSave.mockImplementation(async () => {
            order.push('save');
            return { operationSightingId: 'n' };
        });

        await service.post({
            agencyId: 'agency-uuid',
            formationOrVehicleNumber: '10708',
            operationNumber: '100',
            sightingTime: '2026-05-01T10:00:00+09:00',
            viewer: { ip: null, userAgent: null },
            userId: null,
        });

        expect(order).toEqual([
            'tx-start',
            'lock',
            'read-cache',
            'save',
            'tx-end',
        ]);
        expect(mockLock).toHaveBeenCalledWith(mockManager, '10708');
        expect(
            mockOperationSightingLatestCacheQuery.findOneByFormationNumber,
        ).toHaveBeenCalledWith({ formationNumber: '10708' }, mockManager);
    });

    it('invalidate: lock の後に manager で目撃・キャッシュ・直前の目撃を読み直す', async () => {
        const order: string[] = [];
        mockOperationSightingQuery.findOneById.mockImplementation(
            async (_p: any, manager?: any) => {
                order.push(manager ? 'reread' : 'first-read');
                return { ...baseDto };
            },
        );
        mockLock.mockImplementation(async () => {
            order.push('lock');
        });
        mockOperationSightingLatestCacheQuery.findOneByFormationNumber.mockResolvedValue(
            {
                id: 'cache-uuid',
                operationSightingId: sightingId,
                operationNumber: '62',
                formationNumber: '8001',
                sightingTime: '2026-05-02T10:00:00+09:00',
            },
        );
        mockOperationSightingQuery.findOneLatestByFormationNumberAndBeforeSightingTime.mockResolvedValue(
            null,
        );

        await service.invalidate(params);

        expect(order).toEqual(['first-read', 'lock', 'reread']);
        expect(mockLock).toHaveBeenCalledWith(mockManager, '8001');
        expect(mockOperationSightingQuery.findOneById).toHaveBeenLastCalledWith(
            { id: sightingId },
            mockManager,
        );
        expect(
            mockOperationSightingLatestCacheQuery.findOneByFormationNumber,
        ).toHaveBeenCalledWith({ formationNumber: '8001' }, mockManager);
        expect(
            mockOperationSightingQuery.findOneLatestByFormationNumberAndBeforeSightingTime,
        ).toHaveBeenCalledWith(expect.anything(), mockManager);
    });

    it('invalidate: lock の後に無効になっていたら already_invalidated・保存も合図もしない', async () => {
        mockOperationSightingQuery.findOneById
            .mockResolvedValueOnce({ ...baseDto })
            .mockResolvedValueOnce({ ...baseDto, invalidation: invalidated });

        const error = await service.invalidate(params).catch((e) => e);

        expect(error).toBeInstanceOf(UseCaseError);
        expect(error.context.reason).toBe('already_invalidated');
        expect(mockSave).not.toHaveBeenCalled();
        expect(mockSignalSend).not.toHaveBeenCalled();
    });

    it('restore: lock の後に manager で目撃・キャッシュを読み直す', async () => {
        const order: string[] = [];
        mockOperationSightingQuery.findOneById.mockImplementation(
            async (_p: any, manager?: any) => {
                order.push(manager ? 'reread' : 'first-read');
                return { ...baseDto, invalidation: invalidated };
            },
        );
        mockLock.mockImplementation(async () => {
            order.push('lock');
        });
        mockOperationSightingLatestCacheQuery.findOneByFormationNumber.mockResolvedValue(
            null,
        );

        await service.restore(params);

        expect(order).toEqual(['first-read', 'lock', 'reread']);
        expect(mockLock).toHaveBeenCalledWith(mockManager, '8001');
        expect(
            mockOperationSightingLatestCacheQuery.findOneByFormationNumber,
        ).toHaveBeenCalledWith({ formationNumber: '8001' }, mockManager);
        expect(mockOperationSightingLatestCacheCommand.save).toHaveBeenCalled();
    });

    it('restore: 読み直した目撃が有効なら already_valid・保存しない', async () => {
        mockOperationSightingQuery.findOneById
            .mockResolvedValueOnce({ ...baseDto, invalidation: invalidated })
            .mockResolvedValueOnce({ ...baseDto });

        const error = await service.restore(params).catch((e) => e);

        expect(error).toBeInstanceOf(UseCaseError);
        expect(error.context.reason).toBe('already_valid');
        expect(mockSave).not.toHaveBeenCalled();
        expect(mockSignalSend).not.toHaveBeenCalled();
    });

    it('restore: 最初から有効な目撃も already_valid（素の Error にしない）', async () => {
        mockOperationSightingQuery.findOneById.mockResolvedValue({
            ...baseDto,
        });

        const error = await service.restore(params).catch((e) => e);

        expect(error).toBeInstanceOf(UseCaseError);
        expect(error.context.reason).toBe('already_valid');
        expect(mockSave).not.toHaveBeenCalled();
    });
});

describe('OperationSightingV3Service - post', () => {
    let service: OperationSightingV3Service;

    const baseParams = {
        agencyId: 'agency-uuid',
        formationOrVehicleNumber: '10708',
        operationNumber: '100',
        sightingTime: '2026-05-01T10:00:00+09:00',
        viewer: { ip: null, userAgent: null },
    };

    beforeEach(async () => {
        vi.clearAllMocks();
        mockDataSource.transaction.mockImplementation(async (fn: any) =>
            fn(mockManager),
        );
        service = await buildService();

        mockDaily.resolve.mockResolvedValue(dailyOf('cal-1'));
        mockFormationQuery.findOneByAgencyIdAndFormationNumberAndDate.mockResolvedValue(
            { id: 'f-1', formationNumber: '10708' },
        );
        mockOperationSightingLatestCacheQuery.findOneByFormationNumber.mockResolvedValue(
            null,
        );
        mockSave.mockResolvedValue({
            operationSightingId: 'new-sighting-uuid',
        });
    });

    it('休車（100番）は始発時刻を持たないため、始発時刻の検証を行わずに投稿できる', async () => {
        mockOperationQuery.findManyByCalendarIdsAndOperationNumber.mockResolvedValue(
            [opOf('op-100', '100')],
        );

        const result = await service.post({ ...baseParams, userId: 'user-1' });

        expect(result.operationSightingId).toBe('new-sighting-uuid');
        expect(mockSave).toHaveBeenCalled();
        expect(
            mockItinerarySegmentReader.findManyByCalendarIds,
        ).not.toHaveBeenCalled();
    });

    it('休車（100番）は早朝の時刻でも投稿できる', async () => {
        mockOperationQuery.findManyByCalendarIdsAndOperationNumber.mockResolvedValue(
            [opOf('op-100', '100')],
        );

        const result = await service.post({
            ...baseParams,
            userId: 'user-1',
            sightingTime: '2026-05-01T04:10:00+09:00',
        });

        expect(result.operationSightingId).toBe('new-sighting-uuid');
    });

    it('通常運用で始発時刻が特定できない場合はエラーになる', async () => {
        mockOperationQuery.findManyByCalendarIdsAndOperationNumber.mockResolvedValue(
            [opOf('op-11', '11')],
        );

        await expect(
            service.post({
                ...baseParams,
                userId: 'user-1',
                operationNumber: '11',
            }),
        ).rejects.toThrow('対象運用の始発時刻を特定できません');
    });

    it('通常運用で始発時刻の30分前より早い場合はエラーになる', async () => {
        mockOperationQuery.findManyByCalendarIdsAndOperationNumber.mockResolvedValue(
            [opOf('op-11', '11')],
        );

        mockItinerarySegmentReader.findManyByCalendarIds.mockResolvedValue([
            {
                id: 'a',
                tripId: 't',
                tripBlockId: 'b',
                operationId: 'op-11',
                operationNumber: '11',
                startStationId: 'X',
                endStationId: 'Y',
                startSeconds: 10 * 3600,
                endSeconds: 11 * 3600,
                nextTripOperationListId: null,
            },
        ]);

        await expect(
            service.post({
                ...baseParams,
                userId: 'user-1',
                operationNumber: '11',
                sightingTime: '2026-05-01T09:00:00+09:00',
            }),
        ).rejects.toThrow('始発時刻の30分前より前の時刻は投稿できません');
    });

    describe('乗り移りで始まる運用', () => {
        const seg = (id: string, operationNumber: string, p: object) => ({
            id,
            tripId: `trip-${id}`,
            tripBlockId: `block-${id}`,
            operationId: `op-${operationNumber}`,
            operationNumber,
            startStationId: 'X',
            endStationId: 'Y',
            startSeconds: 0,
            endSeconds: 0,
            nextTripOperationListId: null,
            ...p,
        });
        // 11K が 8:22 に着き、そのまま 12K（始発 8:30）に乗り移る
        const transferSegments = [
            seg('a', '11K', {
                startSeconds: 7 * 3600 + 30 * 60,
                endSeconds: 8 * 3600 + 22 * 60,
                nextTripOperationListId: 'b',
            }),
            seg('b', '12K', {
                startSeconds: 8 * 3600 + 30 * 60,
                endSeconds: 9 * 3600 + 30 * 60,
            }),
        ];

        beforeEach(() => {
            mockOperationQuery.findManyByCalendarIdsAndOperationNumber.mockResolvedValue(
                [opOf('op-12K', '12K')],
            );
            mockItinerarySegmentReader.findManyByCalendarIds.mockResolvedValue(
                transferSegments,
            );
        });

        it('到着の 1 分前は弾く（始発の 30 分前より後でも）', async () => {
            const error = await service
                .post({
                    ...baseParams,
                    userId: 'user-1',
                    operationNumber: '12K',
                    sightingTime: '2026-05-01T08:21:00+09:00',
                })
                .catch((e) => e);

            expect(error).toBeInstanceOf(UseCaseError);
            expect(error.message).toBe(
                '前の運用（11K）の列車が着く 08:22 より前は、12K で投稿できません',
            );
            expect(error.context).toMatchObject({
                operationId: 'op-12K',
                operationNumber: '12K',
                date: '2026-05-01',
                earliestPostTime: '2026-05-01 08:22',
                previousOperationNumber: '11K',
                reason: 'before_transfer_arrival',
            });
            expect(
                mockItinerarySegmentReader.findManyByCalendarIds,
            ).toHaveBeenCalledWith({ calendarIds: ['cal-1'] });
            expect(mockSave).not.toHaveBeenCalled();
        });

        it('到着ちょうどは通す', async () => {
            const result = await service.post({
                ...baseParams,
                userId: 'user-1',
                operationNumber: '12K',
                sightingTime: '2026-05-01T08:22:00+09:00',
            });

            expect(result.operationSightingId).toBe('new-sighting-uuid');
        });

        it('着いてから始発まで間が長い運用は、始発の 30 分前の判定が勝つ（今より早く投稿できるようにはしない）', async () => {
            // 16K が 11:27 に着き、15K の始発は 16:51（本番の平日ダイヤにある形）
            mockItinerarySegmentReader.findManyByCalendarIds.mockResolvedValue([
                seg('a', '11K', {
                    startSeconds: 10 * 3600,
                    endSeconds: 11 * 3600 + 27 * 60,
                    nextTripOperationListId: 'b',
                }),
                seg('b', '12K', {
                    startSeconds: 16 * 3600 + 51 * 60,
                    endSeconds: 17 * 3600 + 30 * 60,
                }),
            ]);

            const error = await service
                .post({
                    ...baseParams,
                    userId: 'user-1',
                    operationNumber: '12K',
                    sightingTime: '2026-05-01T12:00:00+09:00',
                })
                .catch((e) => e);
            expect(error.context.reason).toBe('too_early_post');
            expect(error.context.earliestPostTime).toBe('2026-05-01 16:21');

            const ok = await service.post({
                ...baseParams,
                userId: 'user-1',
                operationNumber: '12K',
                sightingTime: '2026-05-01T16:21:00+09:00',
            });
            expect(ok.operationSightingId).toBe('new-sighting-uuid');
        });

        it('乗り移りで始まらない運用は、今の始発の 30 分前の判定のまま', async () => {
            mockOperationQuery.findManyByCalendarIdsAndOperationNumber.mockResolvedValue(
                [opOf('op-12K', '12K')],
            );
            mockItinerarySegmentReader.findManyByCalendarIds.mockResolvedValue([
                transferSegments[1],
            ]);

            const error = await service
                .post({
                    ...baseParams,
                    userId: 'user-1',
                    operationNumber: '12K',
                    sightingTime: '2026-05-01T07:59:00+09:00',
                })
                .catch((e) => e);
            expect(error.context.reason).toBe('too_early_post');

            const ok = await service.post({
                ...baseParams,
                userId: 'user-1',
                operationNumber: '12K',
                sightingTime: '2026-05-01T08:00:00+09:00',
            });
            expect(ok.operationSightingId).toBe('new-sighting-uuid');
        });
    });

    it('post: 投稿者を同じトランザクションで記録し、保存の後に sighting の合図を送る', async () => {
        mockOperationQuery.findManyByCalendarIdsAndOperationNumber.mockResolvedValue(
            [opOf('op-100', '100')],
        );
        mockSave.mockResolvedValue({ operationSightingId: 'new-id' });

        await service.post({ ...baseParams, userId: 'user-1' });

        expect(mockAuthorCreate).toHaveBeenCalledWith(
            { operationSightingId: 'new-id', userId: 'user-1' },
            mockManager,
        );
        expect(mockSignalSend).toHaveBeenCalledWith({ type: 'sighting' });
    });

    describe('端末の時計の進み', () => {
        const NOW = '2026-05-01T10:00:00.000+09:00';

        beforeEach(() => {
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(new Date(NOW));
            mockOperationQuery.findManyByCalendarIdsAndOperationNumber.mockResolvedValue(
                [opOf('op-100', '100')],
            );
        });

        afterEach(() => {
            vi.useRealTimers();
        });

        it('60 秒以内の未来の時刻は受け付け、受け付けた時刻で保存する', async () => {
            await service.post({
                ...baseParams,
                userId: 'user-1',
                sightingTime: '2026-05-01T10:00:59.000+09:00',
            });

            const saved = mockSave.mock.calls[0][0].props.sightingTime as Date;
            expect(saved.toISOString()).toBe(new Date(NOW).toISOString());
        });

        it('60 秒を超える未来の時刻は弾く', async () => {
            await expect(
                service.post({
                    ...baseParams,
                    userId: 'user-1',
                    sightingTime: '2026-05-01T10:01:01.000+09:00',
                }),
            ).rejects.toThrow('未来の時刻は指定できません');
            expect(mockSave).not.toHaveBeenCalled();
        });
    });

    describe('始発の時刻は、その日の臨時の決まりで絞った列車から決める（ADR-0032）', () => {
        const seg = (
            id: string,
            tripCalendarId: string,
            tripCalendarSpecial: boolean,
            startSeconds: number,
        ) => ({
            id,
            tripId: `trip-${id}`,
            tripBlockId: `block-${id}`,
            operationId: 'op-54',
            operationNumber: '54',
            startStationId: 'X',
            endStationId: 'Y',
            startSeconds,
            endSeconds: startSeconds + 3600,
            nextTripOperationListId: null,
            operationCalendarId: 'P',
            tripCalendarId,
            tripCalendarSpecial,
        });
        const dayOf = (specialCalendarIds: string[]) => ({
            date: '2026-05-01',
            regulars: [{ id: 'P', startDate: '2026-01-01', kind: 'regular' }],
            tripCalendarIds: ['P', ...specialCalendarIds],
            specialCalendarIds,
            operationCalendarIds: ['P'],
        });
        const load = vi.fn();

        beforeEach(() => {
            const real = new DaySegmentFilter({
                load,
            } as unknown as SpecialDayReader);
            mockDaySegmentFilter.apply.mockImplementation(
                (segments: any[], daily: any) => real.apply(segments, daily),
            );
            load.mockResolvedValue({
                id: 'S',
                kind: 'special',
                parentCalendarIds: ['P'],
                operationMode: 'append',
                cancelledCalendarIds: ['C'],
            });
            mockOperationQuery.findManyByCalendarIdsAndOperationNumber.mockResolvedValue(
                [opOf('op-54', '54', 'P')],
            );
        });
        afterEach(() => {
            mockDaySegmentFilter.apply.mockImplementation(
                async (segments: unknown[]) => segments,
            );
        });

        it('臨時の日は、運休させた定期の列車の始発が早くても、臨時の列車の始発（5:00）から数える', async () => {
            mockDaily.resolve.mockResolvedValue(dayOf(['S']));
            // 旧: SQL が全列車の最小（4:30）を返していた
            mockItinerarySegmentReader.findManyByCalendarIds.mockResolvedValue([
                seg('cancelled', 'C', false, 4 * 3600 + 30 * 60),
                seg('special', 'S', true, 5 * 3600),
            ]);

            const error = await service
                .post({
                    ...baseParams,
                    userId: 'user-1',
                    operationNumber: '54',
                    sightingTime: '2026-05-01T04:20:00+09:00',
                })
                .catch((e) => e);
            expect(error.context.reason).toBe('too_early_post');
            expect(error.context.earliestPostTime).toBe('2026-05-01 04:30');
        });

        it('定期の日は、親の運用に載せた臨時の列車の始発が早くても、定期の列車の始発（5:00）から数える', async () => {
            mockDaily.resolve.mockResolvedValue(dayOf([]));
            mockItinerarySegmentReader.findManyByCalendarIds.mockResolvedValue([
                seg('special', 'S', true, 4 * 3600 + 30 * 60),
                seg('regular', 'P', false, 5 * 3600),
            ]);

            const error = await service
                .post({
                    ...baseParams,
                    userId: 'user-1',
                    operationNumber: '54',
                    sightingTime: '2026-05-01T04:20:00+09:00',
                })
                .catch((e) => e);
            expect(error.context.reason).toBe('too_early_post');
            expect(error.context.earliestPostTime).toBe('2026-05-01 04:30');
        });
    });

    describe('その日のダイヤ全部から運用を引く', () => {
        const special = {
            date: '2026-05-01',
            regulars: [
                { id: 'cal-1', startDate: '2026-01-01', kind: 'regular' },
            ],
            tripCalendarIds: ['cal-1', 'cal-sp'],
            operationCalendarIds: ['cal-1', 'cal-sp'],
        };

        it('追加の臨時の運用番号 91K を、臨時の運用で受け付ける', async () => {
            mockDaily.resolve.mockResolvedValue(special);
            mockOperationQuery.findManyByCalendarIdsAndOperationNumber.mockResolvedValue(
                [
                    {
                        id: 'op-91K',
                        operationNumber: '91K',
                        calendarId: 'cal-sp',
                    },
                ],
            );
            mockItinerarySegmentReader.findManyByCalendarIds.mockResolvedValue([
                {
                    id: 'a',
                    tripId: 't',
                    tripBlockId: 'b',
                    operationId: 'op-91K',
                    operationNumber: '91K',
                    startStationId: 'X',
                    endStationId: 'Y',
                    startSeconds: 9 * 3600,
                    endSeconds: 10 * 3600,
                    nextTripOperationListId: null,
                },
            ]);

            await service.post({
                ...baseParams,
                operationNumber: '91K',
                userId: 'user-1',
            });

            expect(
                mockOperationQuery.findManyByCalendarIdsAndOperationNumber,
            ).toHaveBeenCalledWith({
                calendarIds: ['cal-1', 'cal-sp'],
                operationNumber: '91K',
            });
            expect(mockSave.mock.calls[0][0].props.operationId).toBe('op-91K');
            expect(
                mockItinerarySegmentReader.findManyByCalendarIds,
            ).toHaveBeenCalledWith({ calendarIds: ['cal-1', 'cal-sp'] });
        });

        it('その日のダイヤが無ければ calendar_not_found の 422', async () => {
            mockDaily.resolve.mockResolvedValue(null);
            await expect(
                service.post({ ...baseParams, userId: 'user-1' }),
            ).rejects.toMatchObject({
                context: { reason: 'calendar_not_found' },
            });
            expect(mockSave).not.toHaveBeenCalled();
        });

        it('運用を取るカレンダーが空でも calendar_not_found の 422', async () => {
            mockDaily.resolve.mockResolvedValue({
                ...special,
                operationCalendarIds: [],
            });
            await expect(
                service.post({ ...baseParams, userId: 'user-1' }),
            ).rejects.toMatchObject({
                context: { reason: 'calendar_not_found' },
            });
        });

        it('運用番号が無ければ operation_not_found の 422', async () => {
            mockDaily.resolve.mockResolvedValue(special);
            mockOperationQuery.findManyByCalendarIdsAndOperationNumber.mockResolvedValue(
                [],
            );
            await expect(
                service.post({ ...baseParams, userId: 'user-1' }),
            ).rejects.toMatchObject({
                context: {
                    reason: 'operation_not_found',
                    calendarIds: ['cal-1', 'cal-sp'],
                },
            });
        });

        it('同じ運用番号の運用が 2 つあれば UnexpectedError', async () => {
            mockDaily.resolve.mockResolvedValue(special);
            mockOperationQuery.findManyByCalendarIdsAndOperationNumber.mockResolvedValue(
                [
                    { id: 'op-a', operationNumber: '91K', calendarId: 'cal-1' },
                    {
                        id: 'op-b',
                        operationNumber: '91K',
                        calendarId: 'cal-sp',
                    },
                ],
            );
            const error = await service
                .post({ ...baseParams, operationNumber: '91K', userId: 'u' })
                .catch((e: unknown) => e);
            expect(error).toBeInstanceOf(UnexpectedError);
            expect((error as UnexpectedError).context).toEqual({
                date: '2026-05-01',
                operationNumber: '91K',
                operationIds: ['op-a', 'op-b'],
            });
        });
    });

    it('post: userId が null なら投稿者を記録せず、合図は送る', async () => {
        mockOperationQuery.findManyByCalendarIdsAndOperationNumber.mockResolvedValue(
            [opOf('op-100', '100')],
        );
        mockSave.mockResolvedValue({ operationSightingId: 'new-id' });

        const result = await service.post({ ...baseParams, userId: null });

        expect(result.operationSightingId).toBe('new-id');
        expect(mockAuthorCreate).not.toHaveBeenCalled();
        expect(mockSignalSend).toHaveBeenCalledWith({ type: 'sighting' });
    });

    it('post: userId と ip があればトランザクションの中で recordPost を呼ぶ', async () => {
        mockOperationQuery.findManyByCalendarIdsAndOperationNumber.mockResolvedValue(
            [opOf('op-100', '100')],
        );
        mockSave.mockResolvedValue({ operationSightingId: 'new-id' });
        const calls: string[] = [];
        mockAuthorCreate.mockImplementation(async () => {
            calls.push('author');
        });
        mockRecordPost.mockImplementation(async () => {
            calls.push('trace');
        });
        mockDataSource.transaction.mockImplementation(async (fn: any) => {
            const result = await fn(mockManager);
            calls.push('commit');
            return result;
        });

        await service.post({
            ...baseParams,
            userId: 'user-1',
            viewer: { ip: '203.0.113.7', userAgent: 'UA' },
        });

        expect(mockRecordPost).toHaveBeenCalledWith(
            {
                userId: 'user-1',
                operationSightingId: 'new-id',
                ip: '203.0.113.7',
                userAgent: 'UA',
            },
            mockManager,
        );
        expect(calls).toEqual(['author', 'trace', 'commit']);
    });

    it('post: 投稿の記録を書いたら commit の後に purgeExpiredIfDue を呼ぶ', async () => {
        mockOperationQuery.findManyByCalendarIdsAndOperationNumber.mockResolvedValue(
            [opOf('op-100', '100')],
        );
        mockSave.mockResolvedValue({ operationSightingId: 'new-id' });
        const calls: string[] = [];
        mockPurgeExpiredIfDue.mockImplementation(async () => {
            calls.push('purge');
        });
        mockDataSource.transaction.mockImplementation(async (fn: any) => {
            const result = await fn(mockManager);
            calls.push('commit');
            return result;
        });

        await service.post({
            ...baseParams,
            userId: 'user-1',
            viewer: { ip: '203.0.113.7', userAgent: null },
        });

        expect(calls).toEqual(['commit', 'purge']);
    });

    it('post: ip が null なら recordPost も purge も呼ばないが投稿は保存する', async () => {
        mockOperationQuery.findManyByCalendarIdsAndOperationNumber.mockResolvedValue(
            [opOf('op-100', '100')],
        );
        mockSave.mockResolvedValue({ operationSightingId: 'new-id' });

        const result = await service.post({
            ...baseParams,
            userId: 'user-1',
            viewer: { ip: null, userAgent: 'UA' },
        });

        expect(result.operationSightingId).toBe('new-id');
        expect(mockAuthorCreate).toHaveBeenCalled();
        expect(mockRecordPost).not.toHaveBeenCalled();
        expect(mockPurgeExpiredIfDue).not.toHaveBeenCalled();
    });

    it('post: userId が null（匿名）なら ip があっても recordPost も purge も呼ばない', async () => {
        mockOperationQuery.findManyByCalendarIdsAndOperationNumber.mockResolvedValue(
            [opOf('op-100', '100')],
        );
        mockSave.mockResolvedValue({ operationSightingId: 'new-id' });

        await service.post({
            ...baseParams,
            userId: null,
            viewer: { ip: '203.0.113.7', userAgent: 'UA' },
        });

        expect(mockRecordPost).not.toHaveBeenCalled();
        expect(mockPurgeExpiredIfDue).not.toHaveBeenCalled();
    });

    it('post: 保存に失敗したら合図を送らない', async () => {
        mockOperationQuery.findManyByCalendarIdsAndOperationNumber.mockResolvedValue(
            [opOf('op-100', '100')],
        );
        mockSave.mockRejectedValue(new Error('db down'));

        await expect(
            service.post({ ...baseParams, userId: 'user-1' }),
        ).rejects.toThrow('db down');
        expect(mockSignalSend).not.toHaveBeenCalled();
    });
});

describe('OperationSightingV3Service - 過去の日の目撃の CDN 失効', () => {
    let service: OperationSightingV3Service;

    const postParams = {
        agencyId: 'agency-uuid',
        formationOrVehicleNumber: '10708',
        operationNumber: '100',
        userId: 'user-1',
        viewer: { ip: null, userAgent: null },
    };

    function buildDto(params: { sightingTime: Date; invalidated: boolean }) {
        return {
            operationSightingId: 'sighting-uuid',
            formationId: 'f-id',
            operationId: 'o-id',
            sightingTime: params.sightingTime,
            operation: { operationNumber: '61' },
            formation: { formationNumber: '8001' },
            invalidation: params.invalidated
                ? {
                      operationSightingId: 'sighting-uuid',
                      operationSightingInvalidationId: 'inv-id',
                  }
                : null,
            managementLogs: [],
        };
    }

    beforeEach(async () => {
        vi.clearAllMocks();
        mockInvalidate.mockResolvedValue(undefined);
        // 今は 2026-10-27 の運行日（4 時区切り）。Date だけ止める
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-10-27T04:30:00+09:00'));
        mockDataSource.transaction.mockImplementation(async (fn: any) =>
            fn(mockManager),
        );
        service = await buildService();

        mockDaily.resolve.mockResolvedValue(dailyOf('cal-1'));
        mockOperationQuery.findManyByCalendarIdsAndOperationNumber.mockResolvedValue(
            [opOf('op-100', '100')],
        );
        mockFormationQuery.findOneByAgencyIdAndFormationNumberAndDate.mockResolvedValue(
            { id: 'f-1', formationNumber: '10708' },
        );
        mockOperationSightingLatestCacheQuery.findOneByFormationNumber.mockResolvedValue(
            null,
        );
        mockSave.mockResolvedValue({ operationSightingId: 'sighting-uuid' });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('post: 前の運行日の目撃なら、その日のタグで失効し、合図の前に呼ぶ', async () => {
        await service.post({
            ...postParams,
            sightingTime: '2026-10-26T12:00:00+09:00',
        });

        expect(mockInvalidate).toHaveBeenCalledTimes(1);
        expect(mockInvalidate).toHaveBeenCalledWith({
            tags: ['sighting-date:2026-10-26'],
        });
        expect(mockInvalidate.mock.invocationCallOrder[0]).toBeLessThan(
            mockSignalSend.mock.invocationCallOrder[0],
        );
    });

    it('post: 今日の運行日の目撃なら、失効を呼ばない', async () => {
        // 05:00 の目撃を未来にしないため、今を 06:00 にずらす
        vi.setSystemTime(new Date('2026-10-27T06:00:00+09:00'));

        await service.post({
            ...postParams,
            sightingTime: '2026-10-27T05:00:00+09:00',
        });

        expect(mockInvalidate).not.toHaveBeenCalled();
        expect(mockSignalSend).toHaveBeenCalledWith({ type: 'sighting' });
    });

    it('post: 保存に失敗したら失効を呼ばない', async () => {
        mockSave.mockRejectedValue(new Error('db down'));

        await expect(
            service.post({
                ...postParams,
                sightingTime: '2026-10-26T12:00:00+09:00',
            }),
        ).rejects.toThrow('db down');
        expect(mockInvalidate).not.toHaveBeenCalled();
    });

    it('invalidate: 読んだ目撃が前の運行日なら、その日のタグで失効し、合図の前に呼ぶ', async () => {
        mockOperationSightingQuery.findOneById.mockResolvedValue(
            buildDto({
                sightingTime: new Date('2026-10-26T12:00:00+09:00'),
                invalidated: false,
            }),
        );

        await service.invalidate({
            operationSightingId: 'sighting-uuid',
            userId: 'u1',
            reason: 'test',
        });

        expect(mockInvalidate).toHaveBeenCalledTimes(1);
        expect(mockInvalidate).toHaveBeenCalledWith({
            tags: ['sighting-date:2026-10-26'],
        });
        expect(mockInvalidate.mock.invocationCallOrder[0]).toBeLessThan(
            mockSignalSend.mock.invocationCallOrder[0],
        );
    });

    it('invalidate: 読んだ目撃が今日の運行日なら、失効を呼ばない', async () => {
        mockOperationSightingQuery.findOneById.mockResolvedValue(
            buildDto({
                sightingTime: new Date('2026-10-27T04:10:00+09:00'),
                invalidated: false,
            }),
        );

        await service.invalidate({
            operationSightingId: 'sighting-uuid',
            userId: 'u1',
            reason: 'test',
        });

        expect(mockInvalidate).not.toHaveBeenCalled();
    });

    it('restore: 読んだ目撃が前の運行日なら、その日のタグで失効し、合図の前に呼ぶ', async () => {
        mockOperationSightingQuery.findOneById.mockResolvedValue(
            buildDto({
                sightingTime: new Date('2026-10-26T12:00:00+09:00'),
                invalidated: true,
            }),
        );

        await service.restore({
            operationSightingId: 'sighting-uuid',
            userId: 'u1',
            reason: 'test',
        });

        expect(mockInvalidate).toHaveBeenCalledTimes(1);
        expect(mockInvalidate).toHaveBeenCalledWith({
            tags: ['sighting-date:2026-10-26'],
        });
        expect(mockInvalidate.mock.invocationCallOrder[0]).toBeLessThan(
            mockSignalSend.mock.invocationCallOrder[0],
        );
    });

    it('restore: 読んだ目撃が今日の運行日なら、失効を呼ばない', async () => {
        mockOperationSightingQuery.findOneById.mockResolvedValue(
            buildDto({
                sightingTime: new Date('2026-10-27T04:10:00+09:00'),
                invalidated: true,
            }),
        );

        await service.restore({
            operationSightingId: 'sighting-uuid',
            userId: 'u1',
            reason: 'test',
        });

        expect(mockInvalidate).not.toHaveBeenCalled();
    });
});

describe('OperationSightingV3Service - 無効化（1 件・まとめて）', () => {
    let service: OperationSightingV3Service;

    function dtoOf(params: {
        id: string;
        sightingTime?: Date;
        invalidated?: boolean;
    }) {
        return {
            operationSightingId: params.id,
            formationId: 'f-id',
            operationId: 'o-id',
            sightingTime:
                params.sightingTime ?? new Date('2026-10-26T12:00:00+09:00'),
            operation: { operationNumber: '61' },
            formation: { formationNumber: '8001' },
            invalidation: params.invalidated
                ? {
                      operationSightingId: params.id,
                      operationSightingInvalidationId: 'inv-id',
                  }
                : null,
            managementLogs: [],
        };
    }

    /** id => dto（null は存在しない・Error は読む時点で落ちる） */
    function stubSightings(map: Record<string, any>) {
        mockOperationSightingQuery.findOneById.mockImplementation(
            async ({ id }: { id: string }) => {
                const v = map[id];
                if (v instanceof Error) {
                    throw v;
                }
                return v ?? null;
            },
        );
    }

    beforeEach(async () => {
        vi.clearAllMocks();
        mockInvalidate.mockResolvedValue(undefined);
        mockSignalSend.mockResolvedValue(undefined);
        // 今は 2026-10-27 の運行日（4 時区切り）。Date だけ止める
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-10-27T04:30:00+09:00'));
        mockDataSource.transaction.mockImplementation(async (fn: any) =>
            fn(mockManager),
        );
        service = await buildService();
        mockOperationSightingLatestCacheQuery.findOneByFormationNumber.mockResolvedValue(
            null,
        );
        mockSave.mockImplementation(async (domain: any) => ({
            operationSightingId: domain.id.value,
        }));
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    const params = { userId: 'u1', reason: '荒らし' };

    it('invalidate: すでに無効な目撃は UseCaseError(already_invalidated)・保存も合図もしない', async () => {
        stubSightings({ a: dtoOf({ id: 'a', invalidated: true }) });

        const error = await service
            .invalidate({ operationSightingId: 'a', ...params })
            .catch((e) => e);

        expect(error).toBeInstanceOf(UseCaseError);
        expect(error.context).toEqual({
            operationSightingId: 'a',
            reason: 'already_invalidated',
        });
        expect(mockSave).not.toHaveBeenCalled();
        expect(mockSignalSend).not.toHaveBeenCalled();
        expect(mockInvalidate).not.toHaveBeenCalled();
    });

    it('invalidateMany: 無効・存在しない id は skipped、残りは invalidated', async () => {
        stubSightings({
            a: dtoOf({ id: 'a' }),
            c: dtoOf({ id: 'c', invalidated: true }),
            d: dtoOf({ id: 'd' }),
        });

        const result = await service.invalidateMany({
            ids: ['a', 'b', 'c', 'd'],
            ...params,
        });

        expect(result).toEqual({
            invalidated: ['a', 'd'],
            skipped: [
                { id: 'b', reason: 'not_found' },
                { id: 'c', reason: 'already_invalidated' },
            ],
            failed: null,
            pending: [],
        });
        expect(mockSave).toHaveBeenCalledTimes(2);
    });

    it('invalidateMany: 重複した id は 1 回だけ処理する', async () => {
        stubSightings({ a: dtoOf({ id: 'a' }), b: dtoOf({ id: 'b' }) });

        const result = await service.invalidateMany({
            ids: ['a', 'b', 'a'],
            ...params,
        });

        expect(result.invalidated).toEqual(['a', 'b']);
        // 1 件につき、最初の読みと lock の後の読み直しの 2 回。重複した id は処理しない
        expect(mockOperationSightingQuery.findOneById).toHaveBeenCalledTimes(4);
    });

    it('invalidateMany: 予期しない例外で止まり、failed に入れ、未処理は pending に残す', async () => {
        stubSightings({
            a: dtoOf({ id: 'a' }),
            b: dtoOf({ id: 'b' }),
            c: new Error('db down'),
            d: dtoOf({ id: 'd' }),
            e: dtoOf({ id: 'e' }),
        });

        const result = await service.invalidateMany({
            ids: ['a', 'b', 'c', 'd', 'e'],
            ...params,
        });

        expect(result).toEqual({
            invalidated: ['a', 'b'],
            skipped: [],
            failed: { id: 'c', message: INVALIDATE_MANY_UNEXPECTED_MESSAGE },
            pending: ['d', 'e'],
        });
        // 無効にできた分の合図は送る
        expect(mockSignalSend).toHaveBeenCalledTimes(1);
    });

    it('invalidateMany: 予期しない例外は stack と目撃の id を error ログに残し、内部の文言は応答に出さない', async () => {
        const logError = vi
            .spyOn(Logger.prototype, 'error')
            .mockImplementation(() => undefined);
        const boom = new Error('relation "x" does not exist');
        stubSightings({ a: dtoOf({ id: 'a' }), b: boom });

        const result = await service.invalidateMany({
            ids: ['a', 'b'],
            ...params,
        });

        expect(result.failed).toEqual({
            id: 'b',
            message: INVALIDATE_MANY_UNEXPECTED_MESSAGE,
        });
        expect(JSON.stringify(result)).not.toContain('relation');
        expect(logError).toHaveBeenCalledTimes(1);
        const [message, stack] = logError.mock.calls[0];
        expect(message).toContain('operationSightingId: b');
        expect(message).toContain('relation "x" does not exist');
        expect(stack).toBe(boom.stack);
        logError.mockRestore();
    });

    it('invalidateMany: skipped（not_found・already_invalidated）はログに残さない', async () => {
        const logError = vi
            .spyOn(Logger.prototype, 'error')
            .mockImplementation(() => undefined);
        stubSightings({ c: dtoOf({ id: 'c', invalidated: true }) });

        await service.invalidateMany({ ids: ['b', 'c'], ...params });

        expect(logError).not.toHaveBeenCalled();
        logError.mockRestore();
    });

    it('invalidateMany: not_found・already_invalidated 以外の UseCaseError も failed で止まる', async () => {
        stubSightings({
            a: dtoOf({ id: 'a' }),
            b: new UseCaseError('だめ', { reason: 'other' }),
            c: dtoOf({ id: 'c' }),
        });

        const result = await service.invalidateMany({
            ids: ['a', 'b', 'c'],
            ...params,
        });

        expect(result.invalidated).toEqual(['a']);
        expect(result.failed).toEqual({ id: 'b', message: 'だめ' });
        expect(result.pending).toEqual(['c']);
    });

    it('invalidateMany: 時間の予算を超えたら新しい件を始めず、残りを pending に入れる', async () => {
        stubSightings({
            a: dtoOf({ id: 'a' }),
            b: dtoOf({ id: 'b' }),
            c: dtoOf({ id: 'c' }),
        });
        // 開始 0・a の前 0・b の前で予算ちょうど
        const now = vi
            .fn<() => number>()
            .mockReturnValueOnce(0)
            .mockReturnValueOnce(0)
            .mockReturnValue(INVALIDATE_MANY_TIME_BUDGET_MS);

        const result = await service.invalidateMany({
            ids: ['a', 'b', 'c'],
            ...params,
            now,
        });

        expect(result).toEqual({
            invalidated: ['a'],
            skipped: [],
            failed: null,
            pending: ['b', 'c'],
        });
        expect(mockSignalSend).toHaveBeenCalledTimes(1);
    });

    it('invalidateMany: 合図は最後に 1 回だけ（socket 1 回・CDN は重ならない日付で 1 回）', async () => {
        stubSightings({
            a: dtoOf({
                id: 'a',
                sightingTime: new Date('2026-10-26T12:00:00+09:00'),
            }),
            b: dtoOf({
                id: 'b',
                sightingTime: new Date('2026-10-26T15:00:00+09:00'),
            }),
            c: dtoOf({
                id: 'c',
                sightingTime: new Date('2026-10-25T12:00:00+09:00'),
            }),
            d: dtoOf({
                id: 'd',
                sightingTime: new Date('2026-10-27T04:10:00+09:00'),
            }),
        });

        await service.invalidateMany({ ids: ['a', 'b', 'c', 'd'], ...params });

        expect(mockSignalSend).toHaveBeenCalledTimes(1);
        expect(mockSignalSend).toHaveBeenCalledWith({ type: 'sighting' });
        expect(mockInvalidate).toHaveBeenCalledTimes(1);
        expect(mockInvalidate).toHaveBeenCalledWith({
            tags: ['sighting-date:2026-10-26', 'sighting-date:2026-10-25'],
        });
    });

    it('invalidateMany: 1 件も無効にしなければ合図を送らない', async () => {
        stubSightings({ c: dtoOf({ id: 'c', invalidated: true }) });

        const result = await service.invalidateMany({
            ids: ['b', 'c'],
            ...params,
        });

        expect(result.invalidated).toEqual([]);
        expect(mockSignalSend).not.toHaveBeenCalled();
        expect(mockInvalidate).not.toHaveBeenCalled();
    });
});

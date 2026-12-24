import type { MockedFunction } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import dayjs from 'dayjs';
import customParseFormat from 'dayjs/plugin/customParseFormat.js';
import timezone from 'dayjs/plugin/timezone.js';
import utc from 'dayjs/plugin/utc.js';
import { OperationSightingLatestCacheQuery } from '../infrastructure/queries/operation-sighting-latest-cache.query.js';
import { OperationSightingQuery } from '../infrastructure/queries/operation-sighting.query.js';
import { DailyTimetableReader } from '../../calendar/usecase/daily-timetable.reader.js';
import { FormationQuery } from '../../formation/infrastructure/queries/formation.query.js';
import { OperationQuery } from '../../operation/infrastructure/queries/operation.query.js';
import { DaySegmentFilter } from '../../operation/usecase/day-segment.filter.js';
import { ItinerarySegmentReader } from '../../operation/usecase/itinerary-segment.reader.js';
import { ItinerarySegment } from '../../operation/domain/itinerary-link-rule.domain.js';
import { OperationSightingV3TimeCrossSectionService } from './operation-sighting.v3.time-cross-section.service.js';

dayjs.extend(utc);
dayjs.extend(timezone);
dayjs.extend(customParseFormat);
dayjs.tz.setDefault('Asia/Tokyo');

vi.mock('../infrastructure/command/formation-cache-lock.js', () => ({
    lockFormationCache: vi.fn().mockResolvedValue(undefined),
}));

type AnyMock = MockedFunction<(...args: any[]) => any>;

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
    apply: vi.fn(async (segments: unknown[]) => segments),
};

const mockItinerarySegmentReader = {
    findManyByCalendarIds: vi.fn() as AnyMock,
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
    findOneByCalendarIdAndOperationNumber: vi.fn() as AnyMock,
    findOneFirstDepartureTimeByOperationIdAndDate: vi.fn() as AnyMock,
    findManyByCalendarIds: vi.fn() as AnyMock,
};

async function buildService(): Promise<OperationSightingV3TimeCrossSectionService> {
    // 既定は区間なし・今日の目撃なし（今の判定の経路を使う）
    mockItinerarySegmentReader.findManyByCalendarIds.mockResolvedValue([]);
    mockOperationSightingQuery.findManyBySightingTimeRange.mockResolvedValue(
        [],
    );
    const module: TestingModule = await Test.createTestingModule({
        providers: [
            OperationSightingV3TimeCrossSectionService,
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
    return module.get(OperationSightingV3TimeCrossSectionService);
}

describe('OperationSightingV3TimeCrossSectionService - findOneTimeCrossSectionByOperationNumber', () => {
    let service: OperationSightingV3TimeCrossSectionService;

    beforeEach(async () => {
        vi.clearAllMocks();
        service = await buildService();
    });

    it('latestSighting が null の場合は null/null を返す', async () => {
        mockOperationSightingQuery.findOneLatestByOperationNumberAndBeforeSightingTime.mockResolvedValue(
            null,
        );
        mockDaily.resolve.mockResolvedValue(dailyOf('cal-1', '2026-03-13'));

        const result = await service.findOneTimeCrossSectionByOperationNumber({
            operationNumber: '61',
            searchTime: '2026-05-30T15:00:00+09:00',
        });

        expect(result).toEqual({
            latestSighting: null,
            expectedSighting: null,
        });
        expect(
            mockOperationSightingLatestCacheQuery.findManyLatestGroupByFormationByOperationNumbersAndSightingTimeRange,
        ).not.toHaveBeenCalled();
    });

    it('当日の目撃がある場合、キャッシュ検索せずその編成をそのまま返す', async () => {
        const latestSighting = {
            id: 'sighting-1',
            operation: { operationNumber: '65' },
            formation: { formationNumber: '8001' },
            sightingTime: '2026-05-30T10:00:00.000+09:00',
        };
        mockOperationSightingQuery.findOneLatestByOperationNumberAndBeforeSightingTime.mockResolvedValue(
            latestSighting,
        );
        mockDaily.resolve.mockResolvedValue(dailyOf('cal-1', '2026-03-13'));
        mockOperationSightingLatestCacheQuery.findOneByFormationNumber.mockResolvedValue(
            {
                id: 'cache-1',
                operationSightingId: 'sighting-1',
                operationNumber: '65',
                formationNumber: '8001',
                sightingTime: '2026-05-30T10:00:00.000+09:00',
            },
        );

        const result = await service.findOneTimeCrossSectionByOperationNumber({
            operationNumber: '65',
            searchTime: '2026-05-30T15:00:00+09:00',
        });

        expect(result.expectedSighting?.operation?.operationNumber).toBe('65');
        expect(result.expectedSighting?.formation?.formationNumber).toBe(
            '8001',
        );
        expect(
            mockOperationSightingLatestCacheQuery.findManyLatestGroupByFormationByOperationNumbersAndSightingTimeRange,
        ).not.toHaveBeenCalled();
    });

    it('当日の目撃があっても、その後その編成が別運用で目撃されていた場合は expectedSighting: null を返す', async () => {
        const latestSighting = {
            id: 'sighting-1',
            operation: { operationNumber: '65' },
            formation: { formationNumber: '8001' },
            sightingTime: '2026-05-30T10:00:00.000+09:00',
        };
        mockOperationSightingQuery.findOneLatestByOperationNumberAndBeforeSightingTime.mockResolvedValue(
            latestSighting,
        );
        mockDaily.resolve.mockResolvedValue(dailyOf('cal-1', '2026-03-13'));
        mockOperationSightingLatestCacheQuery.findOneByFormationNumber.mockResolvedValue(
            {
                id: 'cache-1',
                operationSightingId: 'sighting-2',
                operationNumber: '66',
                formationNumber: '8001',
                sightingTime: '2026-05-30T11:00:00.000+09:00',
            },
        );

        const result = await service.findOneTimeCrossSectionByOperationNumber({
            operationNumber: '65',
            searchTime: '2026-05-30T15:00:00+09:00',
        });

        expect(result.latestSighting).toBe(latestSighting);
        expect(result.expectedSighting).toBeNull();
    });

    it('calendar が null の場合は expectedSighting: null を返す', async () => {
        const latestSighting = {
            id: 'sighting-1',
            operation: { operationNumber: '65' },
            formation: { formationNumber: '8001' },
            sightingTime: '2026-05-29T15:00:00.000+09:00',
        };
        mockOperationSightingQuery.findOneLatestByOperationNumberAndBeforeSightingTime.mockResolvedValue(
            latestSighting,
        );
        mockDaily.resolve.mockResolvedValue(null);

        const result = await service.findOneTimeCrossSectionByOperationNumber({
            operationNumber: '65',
            searchTime: '2026-05-30T15:00:00+09:00',
        });

        expect(result.latestSighting).toBe(latestSighting);
        expect(result.expectedSighting).toBeNull();
        expect(
            mockOperationSightingLatestCacheQuery.findManyLatestGroupByFormationByOperationNumbersAndSightingTimeRange,
        ).not.toHaveBeenCalled();
    });

    it('キャッシュから候補が見つかり前進投影が opN に一致する場合、その編成を expected として返す', async () => {
        // searchTime=2026-05-30 15:00 JST, today鉄道日=2026-05-30
        // キャッシュ: 63 が 2日前(2026-05-28 15:00)に編成 8001 で目撃
        // forwardK(63, 2) = 65 → searchOpN=65 にヒット
        const cacheSightingTime = '2026-05-28T15:00:00.000+09:00';
        const latestSighting = {
            id: 'sighting-1',
            operation: { operationNumber: '65' },
            formation: { formationNumber: '7001' },
            sightingTime: '2026-05-29T15:00:00.000+09:00',
        };
        mockOperationSightingQuery.findOneLatestByOperationNumberAndBeforeSightingTime.mockResolvedValue(
            latestSighting,
        );
        mockDaily.resolve.mockResolvedValue(dailyOf('cal-1', '2026-03-13'));
        mockOperationSightingLatestCacheQuery.findManyLatestGroupByFormationByOperationNumbersAndSightingTimeRange.mockResolvedValue(
            [
                {
                    id: 'cache-1',
                    operationNumber: '63',
                    formationNumber: '8001',
                    operationSightingId: 'sighting-2',
                    sightingTime: cacheSightingTime,
                },
            ],
        );
        mockFormationQuery.findManyBySpecificPeriod.mockResolvedValue([
            { id: 'f-1', formationNumber: '8001' },
        ]);

        const result = await service.findOneTimeCrossSectionByOperationNumber({
            operationNumber: '65',
            searchTime: '2026-05-30T15:00:00+09:00',
        });

        expect(result.expectedSighting?.formation?.formationNumber).toBe(
            '8001',
        );
        expect(result.expectedSighting?.operation?.operationNumber).toBe('65');
    });

    it('置き換えの臨時が有効な日は、臨時の運用番号で expectedSighting が付く', async () => {
        mockOperationSightingQuery.findOneLatestByFormationNumberAndBeforeSightingTime.mockResolvedValue(
            {
                id: 'sighting-1',
                operation: { id: 'op-63', operationNumber: '63' },
                formation: { id: 'f-1', formationNumber: '8001' },
                sightingTime: '2026-05-28T15:00:00.000+09:00',
            },
        );
        // 定期 cal-1 は臨時 cal-sp に置き換わり、運用は臨時だけから取る
        mockDaily.resolve.mockResolvedValue({
            date: '2026-05-30',
            regulars: [
                { id: 'cal-1', startDate: '2026-03-13', kind: 'regular' },
            ],
            tripCalendarIds: ['cal-1', 'cal-sp'],
            operationCalendarIds: ['cal-sp'],
        });
        mockOperationSightingLatestCacheQuery.findManyLatestGroupByFormationByOperationNumbersAndSightingTimeRange.mockResolvedValue(
            [
                {
                    id: 'cache-64',
                    operationNumber: '64',
                    formationNumber: '8001',
                    operationSightingId: 'sighting-64',
                    sightingTime: '2026-05-29T15:00:00.000+09:00',
                },
                {
                    id: 'cache-65',
                    operationNumber: '65',
                    formationNumber: '8001',
                    operationSightingId: 'sighting-65',
                    sightingTime: '2026-05-30T10:00:00.000+09:00',
                },
            ],
        );
        mockOperationQuery.findManyByCalendarIds.mockResolvedValue([
            { id: 'op-sp-65', operationNumber: '65' },
        ]);

        const result = await service.findOneTimeCrossSectionByFormationNumber({
            formationNumber: '8001',
            searchTime: '2026-05-30T15:00:00+09:00',
        });

        expect(mockOperationQuery.findManyByCalendarIds).toHaveBeenCalledWith({
            calendarIds: ['cal-sp'],
        });
        expect(result.expectedSighting?.operation?.id).toBe('op-sp-65');
    });

    it('定期が空の日は calendar が null のときと同じに扱う', async () => {
        mockOperationSightingQuery.findOneLatestByOperationNumberAndBeforeSightingTime.mockResolvedValue(
            {
                id: 's',
                operation: { operationNumber: '65' },
                formation: { formationNumber: '7001' },
                sightingTime: '2026-05-29T15:00:00.000+09:00',
            },
        );
        mockDaily.resolve.mockResolvedValue({
            date: '2026-05-30',
            regulars: [],
            tripCalendarIds: ['cal-sp'],
            operationCalendarIds: ['cal-sp'],
        });
        const result = await service.findOneTimeCrossSectionByOperationNumber({
            operationNumber: '65',
            searchTime: '2026-05-30T15:00:00+09:00',
        });
        expect(result.expectedSighting).toBeNull();
        expect(
            mockOperationSightingLatestCacheQuery.findManyLatestGroupByFormationByOperationNumbersAndSightingTimeRange,
        ).not.toHaveBeenCalled();
    });

    it('キャッシュに候補がない場合は expectedSighting: null を返す', async () => {
        const latestSighting = {
            id: 'sighting-1',
            operation: { operationNumber: '65' },
            formation: { formationNumber: '7001' },
            sightingTime: '2026-05-29T15:00:00.000+09:00',
        };
        mockOperationSightingQuery.findOneLatestByOperationNumberAndBeforeSightingTime.mockResolvedValue(
            latestSighting,
        );
        mockDaily.resolve.mockResolvedValue(dailyOf('cal-1', '2026-03-13'));
        mockOperationSightingLatestCacheQuery.findManyLatestGroupByFormationByOperationNumbersAndSightingTimeRange.mockResolvedValue(
            [],
        );

        const result = await service.findOneTimeCrossSectionByOperationNumber({
            operationNumber: '65',
            searchTime: '2026-05-30T15:00:00+09:00',
        });

        expect(result.latestSighting).toBe(latestSighting);
        expect(result.expectedSighting).toBeNull();
    });

    it('候補の編成が formations テーブルに存在しない場合は expectedSighting: null を返す', async () => {
        // 64 が 1日前に 8001 で目撃 → buildCirculationPath('64', 1).expectedOperationNumber = '65' → 候補
        const latestSighting = {
            id: 'sighting-1',
            operation: { operationNumber: '65' },
            formation: { formationNumber: '7001' },
            sightingTime: '2026-05-29T15:00:00.000+09:00',
        };
        mockOperationSightingQuery.findOneLatestByOperationNumberAndBeforeSightingTime.mockResolvedValue(
            latestSighting,
        );
        mockDaily.resolve.mockResolvedValue(dailyOf('cal-1', '2026-03-13'));
        mockOperationSightingLatestCacheQuery.findManyLatestGroupByFormationByOperationNumbersAndSightingTimeRange.mockResolvedValue(
            [
                {
                    id: 'cache-1',
                    operationNumber: '64',
                    formationNumber: '8001',
                    operationSightingId: 'sighting-2',
                    sightingTime: '2026-05-29T15:00:00.000+09:00',
                },
            ],
        );
        mockFormationQuery.findManyBySpecificPeriod.mockResolvedValue([]);

        const result = await service.findOneTimeCrossSectionByOperationNumber({
            operationNumber: '65',
            searchTime: '2026-05-30T15:00:00+09:00',
        });

        expect(result.latestSighting).toBe(latestSighting);
        expect(result.expectedSighting).toBeNull();
    });
});

describe('OperationSightingV3TimeCrossSectionService - findOneTimeCrossSectionByFormationNumber', () => {
    let service: OperationSightingV3TimeCrossSectionService;

    beforeEach(async () => {
        vi.clearAllMocks();
        service = await buildService();
    });

    it('latestSighting が null の場合は null/null を返す', async () => {
        mockOperationSightingQuery.findOneLatestByFormationNumberAndBeforeSightingTime.mockResolvedValue(
            null,
        );
        mockDaily.resolve.mockResolvedValue(dailyOf('cal-1', '2026-03-13'));

        const result = await service.findOneTimeCrossSectionByFormationNumber({
            formationNumber: '8001',
            searchTime: '2026-05-30T15:00:00+09:00',
        });

        expect(result).toEqual({
            latestSighting: null,
            expectedSighting: null,
        });
    });

    it('当日の目撃がある場合、キャッシュ検索せずその運用をそのまま返す', async () => {
        const latestSighting = {
            id: 'sighting-1',
            operation: { id: 'op-63', operationNumber: '63' },
            formation: { id: 'f-1', formationNumber: '8001' },
            sightingTime: '2026-05-30T10:00:00.000+09:00',
        };
        mockOperationSightingQuery.findOneLatestByFormationNumberAndBeforeSightingTime.mockResolvedValue(
            latestSighting,
        );
        mockDaily.resolve.mockResolvedValue(dailyOf('cal-1', '2026-03-13'));
        mockOperationSightingQuery.findOneLatestByOperationNumberAndBeforeSightingTime.mockResolvedValue(
            latestSighting,
        );

        const result = await service.findOneTimeCrossSectionByFormationNumber({
            formationNumber: '8001',
            searchTime: '2026-05-30T15:00:00+09:00',
        });

        expect(result.expectedSighting?.operation?.operationNumber).toBe('63');
        expect(
            mockOperationSightingLatestCacheQuery.findManyLatestGroupByFormationByOperationNumbersAndSightingTimeRange,
        ).not.toHaveBeenCalled();
    });

    it('当日の目撃があっても、その後その運用に別編成が目撃されていた場合は expectedSighting: null を返す', async () => {
        const latestSighting = {
            id: 'sighting-1',
            operation: { id: 'op-38K', operationNumber: '38K' },
            formation: { id: 'f-3109', formationNumber: '3109' },
            sightingTime: '2026-05-30T10:00:00.000+09:00',
        };
        mockOperationSightingQuery.findOneLatestByFormationNumberAndBeforeSightingTime.mockResolvedValue(
            latestSighting,
        );
        mockDaily.resolve.mockResolvedValue(dailyOf('cal-1', '2026-03-13'));
        mockOperationSightingQuery.findOneLatestByOperationNumberAndBeforeSightingTime.mockResolvedValue(
            {
                id: 'sighting-2',
                operation: { id: 'op-38K', operationNumber: '38K' },
                formation: { id: 'f-3104', formationNumber: '3104' },
                sightingTime: '2026-05-30T11:00:00.000+09:00',
            },
        );

        const result = await service.findOneTimeCrossSectionByFormationNumber({
            formationNumber: '3109',
            searchTime: '2026-05-30T15:00:00+09:00',
        });

        expect(result.latestSighting).toBe(latestSighting);
        expect(result.expectedSighting).toBeNull();
    });

    it('最新目撃が休車（100番）の場合は operation をそのまま返す', async () => {
        // 前日の目撃なので同日fast-pathは通らない
        const latestSighting = {
            id: 'sighting-1',
            operation: { id: 'op-100', operationNumber: '100' },
            formation: { id: 'f-1', formationNumber: '8001' },
            sightingTime: '2026-05-29T10:00:00.000+09:00',
        };
        mockOperationSightingQuery.findOneLatestByFormationNumberAndBeforeSightingTime.mockResolvedValue(
            latestSighting,
        );
        mockDaily.resolve.mockResolvedValue(dailyOf('cal-1', '2026-03-13'));

        const result = await service.findOneTimeCrossSectionByFormationNumber({
            formationNumber: '8001',
            searchTime: '2026-05-30T15:00:00+09:00',
        });

        expect(result.expectedSighting?.operation?.operationNumber).toBe('100');
        expect(
            mockOperationSightingLatestCacheQuery.findManyLatestGroupByFormationByOperationNumbersAndSightingTimeRange,
        ).not.toHaveBeenCalled();
    });

    it('変位なしの場合、forward^k の運用を expected として返す', async () => {
        // 編成 8001 が 2日前(2026-05-28) に 63 で目撃
        // forwardK(63, 2) = 65 → expected.operation = 65
        const latestSighting = {
            id: 'sighting-1',
            operation: { id: 'op-63', operationNumber: '63' },
            formation: { id: 'f-1', formationNumber: '8001' },
            sightingTime: '2026-05-28T15:00:00.000+09:00',
        };
        mockOperationSightingQuery.findOneLatestByFormationNumberAndBeforeSightingTime.mockResolvedValue(
            latestSighting,
        );
        mockDaily.resolve.mockResolvedValue(dailyOf('cal-1', '2026-03-13'));
        // パス [64, 65] すべて編成 8001 のまま（変位なし）
        mockOperationSightingLatestCacheQuery.findManyLatestGroupByFormationByOperationNumbersAndSightingTimeRange.mockResolvedValue(
            [
                {
                    id: 'cache-64',
                    operationNumber: '64',
                    formationNumber: '8001',
                    operationSightingId: 'sighting-64',
                    sightingTime: '2026-05-29T15:00:00.000+09:00',
                },
                {
                    id: 'cache-65',
                    operationNumber: '65',
                    formationNumber: '8001',
                    operationSightingId: 'sighting-65',
                    sightingTime: '2026-05-30T10:00:00.000+09:00',
                },
            ],
        );
        mockOperationQuery.findManyByCalendarIds.mockResolvedValue([
            { id: 'op-64', operationNumber: '64' },
            { id: 'op-65', operationNumber: '65' },
        ]);

        const result = await service.findOneTimeCrossSectionByFormationNumber({
            formationNumber: '8001',
            searchTime: '2026-05-30T15:00:00+09:00',
        });

        expect(result.expectedSighting?.operation?.operationNumber).toBe('65');
        expect(result.expectedSighting?.formation?.formationNumber).toBe(
            '8001',
        );
    });

    it('パス上に別編成の目撃がある場合は expectedSighting を null で返す', async () => {
        const latestSighting = {
            id: 'sighting-1',
            operation: { id: 'op-63', operationNumber: '63' },
            formation: { id: 'f-1', formationNumber: '8001' },
            sightingTime: '2026-05-28T15:00:00.000+09:00',
        };
        mockOperationSightingQuery.findOneLatestByFormationNumberAndBeforeSightingTime.mockResolvedValue(
            latestSighting,
        );
        mockDaily.resolve.mockResolvedValue(dailyOf('cal-1', '2026-03-13'));
        // 64 に別編成が入っていた
        mockOperationSightingLatestCacheQuery.findManyLatestGroupByFormationByOperationNumbersAndSightingTimeRange.mockResolvedValue(
            [
                {
                    id: 'cache-x',
                    operationNumber: '64',
                    formationNumber: '9001',
                    operationSightingId: 'sighting-x',
                    sightingTime: '2026-05-29T15:00:00.000+09:00',
                },
            ],
        );

        const result = await service.findOneTimeCrossSectionByFormationNumber({
            formationNumber: '8001',
            searchTime: '2026-05-30T15:00:00+09:00',
        });

        expect(result.expectedSighting).toBeNull();
        expect(mockOperationQuery.findManyByCalendarIds).not.toHaveBeenCalled();
    });

    it('calendar が null の場合は expectedSighting: null を返す', async () => {
        const latestSighting = {
            id: 'sighting-1',
            operation: { id: 'op-63', operationNumber: '63' },
            formation: { id: 'f-1', formationNumber: '8001' },
            sightingTime: '2026-05-28T15:00:00.000+09:00',
        };
        mockOperationSightingQuery.findOneLatestByFormationNumberAndBeforeSightingTime.mockResolvedValue(
            latestSighting,
        );
        mockDaily.resolve.mockResolvedValue(null);

        const result = await service.findOneTimeCrossSectionByFormationNumber({
            formationNumber: '8001',
            searchTime: '2026-05-30T15:00:00+09:00',
        });

        expect(result.latestSighting).toBe(latestSighting);
        expect(result.expectedSighting).toBeNull();
        expect(
            mockOperationSightingLatestCacheQuery.findManyLatestGroupByFormationByOperationNumbersAndSightingTimeRange,
        ).not.toHaveBeenCalled();
    });

    it('ダイヤ改正前の目撃の場合は expectedSighting: null を返す', async () => {
        // latestSighting が 2025-12-01（改正前）、calendar.startDate が 2026-03-13
        const latestSighting = {
            id: 'sighting-1',
            operation: { id: 'op-63', operationNumber: '63' },
            formation: { id: 'f-1', formationNumber: '8001' },
            sightingTime: '2025-12-01T15:00:00.000+09:00',
        };
        mockOperationSightingQuery.findOneLatestByFormationNumberAndBeforeSightingTime.mockResolvedValue(
            latestSighting,
        );
        mockDaily.resolve.mockResolvedValue(dailyOf('cal-1', '2026-03-13'));

        const result = await service.findOneTimeCrossSectionByFormationNumber({
            formationNumber: '8001',
            searchTime: '2026-05-30T15:00:00+09:00',
        });

        expect(result.latestSighting).toBe(latestSighting);
        expect(result.expectedSighting).toBeNull();
        expect(
            mockOperationSightingLatestCacheQuery.findManyLatestGroupByFormationByOperationNumbersAndSightingTimeRange,
        ).not.toHaveBeenCalled();
    });

    it('buildCirculationPath が null を返す場合（循環マップ未定義運用）は expectedSighting を null で返す', async () => {
        // operationNumber '99' は循環マップに存在しないため buildCirculationPath が null を返す
        const latestSighting = {
            id: 'sighting-1',
            operation: { id: 'op-99', operationNumber: '99' },
            formation: { id: 'f-1', formationNumber: '8001' },
            sightingTime: '2026-05-28T15:00:00.000+09:00',
        };
        mockOperationSightingQuery.findOneLatestByFormationNumberAndBeforeSightingTime.mockResolvedValue(
            latestSighting,
        );
        mockDaily.resolve.mockResolvedValue(dailyOf('cal-1', '2026-03-13'));

        const result = await service.findOneTimeCrossSectionByFormationNumber({
            formationNumber: '8001',
            searchTime: '2026-05-30T15:00:00+09:00',
        });

        expect(result.latestSighting).toBe(latestSighting);
        expect(result.expectedSighting).toBeNull();
        expect(
            mockOperationSightingLatestCacheQuery.findManyLatestGroupByFormationByOperationNumbersAndSightingTimeRange,
        ).not.toHaveBeenCalled();
    });

    it('候補が見つからない場合は expectedSighting: null を返す', async () => {
        // 編成 8001 が 2日前(2026-05-28)に 63 で目撃
        // buildCirculationPath('63', 2).expectedOperationNumber = '65'
        // キャッシュが空 → candidates.length === 0
        const latestSighting = {
            id: 'sighting-1',
            operation: { id: 'op-63', operationNumber: '63' },
            formation: { id: 'f-1', formationNumber: '8001' },
            sightingTime: '2026-05-28T15:00:00.000+09:00',
        };
        mockOperationSightingQuery.findOneLatestByFormationNumberAndBeforeSightingTime.mockResolvedValue(
            latestSighting,
        );
        mockDaily.resolve.mockResolvedValue(dailyOf('cal-1', '2026-03-13'));
        mockOperationSightingLatestCacheQuery.findManyLatestGroupByFormationByOperationNumbersAndSightingTimeRange.mockResolvedValue(
            [],
        );

        const result = await service.findOneTimeCrossSectionByFormationNumber({
            formationNumber: '8001',
            searchTime: '2026-05-30T15:00:00+09:00',
        });

        expect(result.latestSighting).toBe(latestSighting);
        expect(result.expectedSighting).toBeNull();
    });

    it('expected 運用番号が operations テーブルに存在しない場合は expectedSighting: null を返す', async () => {
        // 63 が 2日前に 8001 で目撃 → buildCirculationPath('63', 2).expectedOperationNumber = '65' → 候補
        // selectedCandidate.formationNumber === '8001' → 自編成 → #buildResultWithOperation へ
        // findManyByCalendarId が空 → operation 見つからず → null
        const latestSighting = {
            id: 'sighting-1',
            operation: { id: 'op-63', operationNumber: '63' },
            formation: { id: 'f-1', formationNumber: '8001' },
            sightingTime: '2026-05-28T15:00:00.000+09:00',
        };
        mockOperationSightingQuery.findOneLatestByFormationNumberAndBeforeSightingTime.mockResolvedValue(
            latestSighting,
        );
        mockDaily.resolve.mockResolvedValue(dailyOf('cal-1', '2026-03-13'));
        mockOperationSightingLatestCacheQuery.findManyLatestGroupByFormationByOperationNumbersAndSightingTimeRange.mockResolvedValue(
            [
                {
                    id: 'cache-1',
                    operationNumber: '63',
                    formationNumber: '8001',
                    operationSightingId: 'sighting-1',
                    sightingTime: '2026-05-28T15:00:00.000+09:00',
                },
            ],
        );
        mockOperationQuery.findManyByCalendarIds.mockResolvedValue([]);

        const result = await service.findOneTimeCrossSectionByFormationNumber({
            formationNumber: '8001',
            searchTime: '2026-05-30T15:00:00+09:00',
        });

        expect(result.latestSighting).toBe(latestSighting);
        expect(result.expectedSighting).toBeNull();
    });
});

describe('OperationSightingV3TimeCrossSectionService - 時刻断面をまとめて返す', () => {
    let service: OperationSightingV3TimeCrossSectionService;
    const searchTime = '2026-05-30T15:00:00+09:00';

    beforeEach(async () => {
        vi.clearAllMocks();
        service = await buildService();
        mockDaily.resolve.mockResolvedValue(dailyOf('cal-1', '2026-03-13'));
    });

    it('運用番号: 最新目撃は 1 回でまとめて引き、1 件ずつの口は使わず、休車の 100 は省く', async () => {
        // 65 は前日の目撃 → 群のキャッシュから 8001 を前進投影（1 件ずつの口のテストと同じ場面）
        mockOperationSightingQuery.findManyLatestByOperationNumbersAndBeforeSightingTime.mockResolvedValue(
            new Map([
                [
                    '65',
                    {
                        id: 'sighting-1',
                        operation: { operationNumber: '65' },
                        formation: { formationNumber: '7001' },
                        sightingTime: '2026-05-29T15:00:00.000+09:00',
                    },
                ],
            ]),
        );
        mockOperationSightingLatestCacheQuery.findManyByFormationNumbers.mockResolvedValue(
            new Map(),
        );
        mockOperationSightingLatestCacheQuery.findManyLatestGroupByFormationByOperationNumbersAndSightingTimeRange.mockResolvedValue(
            [
                {
                    id: 'cache-1',
                    operationNumber: '63',
                    formationNumber: '8001',
                    operationSightingId: 'sighting-2',
                    sightingTime: '2026-05-28T15:00:00.000+09:00',
                },
            ],
        );
        mockFormationQuery.findManyBySpecificPeriod.mockResolvedValue([
            { id: 'f-1', formationNumber: '8001' },
        ]);

        const result =
            await service.findManyTimeCrossSectionsByOperationNumbers({
                operationNumbers: ['65', '100', '61'],
                searchTime,
            });

        expect(Object.keys(result).sort()).toEqual(['61', '65']);
        expect(result['65'].expectedSighting?.formation?.formationNumber).toBe(
            '8001',
        );
        expect(result['61']).toEqual({
            latestSighting: null,
            expectedSighting: null,
        });
        expect(
            mockOperationSightingQuery.findManyLatestByOperationNumbersAndBeforeSightingTime,
        ).toHaveBeenCalledTimes(1);
        expect(
            mockOperationSightingQuery
                .findManyLatestByOperationNumbersAndBeforeSightingTime.mock
                .calls[0][0].operationNumbers,
        ).toEqual(['65', '61']);
        expect(
            mockOperationSightingQuery.findOneLatestByOperationNumberAndBeforeSightingTime,
        ).not.toHaveBeenCalled();
        expect(mockDaily.resolve).toHaveBeenCalledTimes(1);
    });

    it('fields があれば各断面を削り、キー（運用番号）は今と同じ', async () => {
        mockOperationSightingQuery.findManyLatestByOperationNumbersAndBeforeSightingTime.mockResolvedValue(
            new Map([
                [
                    '65',
                    {
                        id: 'sighting-1',
                        operation: { operationNumber: '65' },
                        formation: { formationNumber: '7001' },
                        sightingTime: '2026-05-29T15:00:00.000+09:00',
                    },
                ],
            ]),
        );
        mockOperationSightingLatestCacheQuery.findManyByFormationNumbers.mockResolvedValue(
            new Map(),
        );
        mockOperationSightingLatestCacheQuery.findManyLatestGroupByFormationByOperationNumbersAndSightingTimeRange.mockResolvedValue(
            [
                {
                    id: 'cache-1',
                    operationNumber: '63',
                    formationNumber: '8001',
                    operationSightingId: 'sighting-2',
                    sightingTime: '2026-05-28T15:00:00.000+09:00',
                },
            ],
        );
        mockFormationQuery.findManyBySpecificPeriod.mockResolvedValue([
            { id: 'f-1', formationNumber: '8001' },
        ]);

        const result =
            (await service.findManyTimeCrossSectionsByOperationNumbers({
                operationNumbers: ['65', '100', '61'],
                searchTime,
                fields: { formation: 'formationNumber' },
            })) as Record<string, Record<string, unknown>>;

        expect(Object.keys(result).sort()).toEqual(['61', '65']);
        expect(result['65'].expectedSighting).toMatchObject({
            formation: { id: 'f-1', formationNumber: '8001' },
        });
        // 断面が無いもの（null）は省く
        expect(result['61']).toEqual({});
    });

    it('include は問い合わせる前に 400', async () => {
        await expect(
            service.findManyTimeCrossSectionsByOperationNumbers({
                operationNumbers: ['65'],
                searchTime,
                include: 'latestSighting',
            }),
        ).rejects.toThrow(BadRequestException);
        expect(
            mockOperationSightingQuery.findManyLatestByOperationNumbersAndBeforeSightingTime,
        ).not.toHaveBeenCalled();
    });

    it('運用番号: 同じ群の番号が並んでも群のキャッシュ・編成一覧は 1 回だけ引く', async () => {
        const sighting = (operationNumber: string) => ({
            id: `s-${operationNumber}`,
            operation: { operationNumber },
            formation: { formationNumber: '7001' },
            sightingTime: '2026-05-29T15:00:00.000+09:00',
        });
        mockOperationSightingQuery.findManyLatestByOperationNumbersAndBeforeSightingTime.mockResolvedValue(
            new Map([
                ['63', sighting('63')],
                ['65', sighting('65')],
            ]),
        );
        mockOperationSightingLatestCacheQuery.findManyByFormationNumbers.mockResolvedValue(
            new Map(),
        );
        mockOperationSightingLatestCacheQuery.findManyLatestGroupByFormationByOperationNumbersAndSightingTimeRange.mockResolvedValue(
            [
                {
                    id: 'c',
                    operationNumber: '63',
                    formationNumber: '8001',
                    operationSightingId: 's',
                    sightingTime: '2026-05-28T15:00:00.000+09:00',
                },
            ],
        );
        mockFormationQuery.findManyBySpecificPeriod.mockResolvedValue([
            { id: 'f-1', formationNumber: '8001' },
        ]);

        await service.findManyTimeCrossSectionsByOperationNumbers({
            operationNumbers: ['63', '65'],
            searchTime,
        });

        expect(
            mockOperationSightingLatestCacheQuery.findManyLatestGroupByFormationByOperationNumbersAndSightingTimeRange,
        ).toHaveBeenCalledTimes(1);
        expect(
            mockFormationQuery.findManyBySpecificPeriod,
        ).toHaveBeenCalledTimes(1);
    });

    it('運用番号: 当日の目撃の追い出し判定は、まとめて引いた編成のキャッシュを使う', async () => {
        mockOperationSightingQuery.findManyLatestByOperationNumbersAndBeforeSightingTime.mockResolvedValue(
            new Map([
                [
                    '61',
                    {
                        id: 's',
                        operation: { operationNumber: '61' },
                        formation: { formationNumber: '10701' },
                        sightingTime: '2026-05-30T10:00:00.000+09:00',
                    },
                ],
            ]),
        );
        mockOperationSightingLatestCacheQuery.findManyByFormationNumbers.mockResolvedValue(
            new Map([
                ['10701', { operationNumber: '62', formationNumber: '10701' }],
            ]),
        );

        const result =
            await service.findManyTimeCrossSectionsByOperationNumbers({
                operationNumbers: ['61'],
                searchTime,
            });

        expect(
            mockOperationSightingLatestCacheQuery.findManyByFormationNumbers,
        ).toHaveBeenCalledWith({ formationNumbers: ['10701'] });
        expect(
            mockOperationSightingLatestCacheQuery.findOneByFormationNumber,
        ).not.toHaveBeenCalled();
        expect(result['61'].expectedSighting).toBeNull();
    });

    it('編成番号: 最新目撃をまとめて引き、追い出し判定に要る運用側の最新目撃もまとめて引く', async () => {
        mockOperationSightingQuery.findManyLatestByFormationNumbersAndBeforeSightingTime.mockResolvedValue(
            new Map([
                [
                    '10701',
                    {
                        id: 's1',
                        operation: { operationNumber: '61' },
                        formation: { formationNumber: '10701' },
                        sightingTime: '2026-05-30T10:00:00.000+09:00',
                    },
                ],
            ]),
        );
        mockOperationSightingQuery.findManyLatestByOperationNumbersAndBeforeSightingTime.mockResolvedValue(
            new Map([
                [
                    '61',
                    {
                        id: 's1',
                        operation: { operationNumber: '61' },
                        formation: { formationNumber: '10701' },
                        sightingTime: '2026-05-30T10:00:00.000+09:00',
                    },
                ],
            ]),
        );

        const result =
            await service.findManyTimeCrossSectionsByFormationNumbers({
                formationNumbers: ['10701', '10702'],
                searchTime,
            });

        expect(
            mockOperationSightingQuery
                .findManyLatestByOperationNumbersAndBeforeSightingTime.mock
                .calls[0][0].operationNumbers,
        ).toEqual(['61']);
        expect(
            mockOperationSightingQuery.findOneLatestByOperationNumberAndBeforeSightingTime,
        ).not.toHaveBeenCalled();
        expect(
            result['10701'].expectedSighting?.operation?.operationNumber,
        ).toBe('61');
        expect(result['10702']).toEqual({
            latestSighting: null,
            expectedSighting: null,
        });
    });

    it('時刻を指定しなければ全件で同じ瞬間を使う', async () => {
        mockOperationSightingQuery.findManyLatestByFormationNumbersAndBeforeSightingTime.mockResolvedValue(
            new Map(),
        );
        mockOperationSightingQuery.findManyLatestByOperationNumbersAndBeforeSightingTime.mockResolvedValue(
            new Map(),
        );

        await service.findManyTimeCrossSectionsByFormationNumbers({
            formationNumbers: ['10701', '10702'],
        });

        const [formationCall] =
            mockOperationSightingQuery
                .findManyLatestByFormationNumbersAndBeforeSightingTime.mock
                .calls[0];
        const [operationCall] =
            mockOperationSightingQuery
                .findManyLatestByOperationNumbersAndBeforeSightingTime.mock
                .calls[0];
        expect(formationCall.sightingTime.valueOf()).toBe(
            operationCall.sightingTime.valueOf(),
        );
    });
});

describe('OperationSightingV3TimeCrossSectionService - 目撃の引き継ぎ', () => {
    let service: OperationSightingV3TimeCrossSectionService;
    const t = (hhmm: string) => {
        const [h, m] = hhmm.split(':').map(Number);
        return h * 3600 + m * 60;
    };
    const seg = (
        p: Partial<ItinerarySegment> &
            Pick<ItinerarySegment, 'id' | 'operationNumber'>,
    ): ItinerarySegment => ({
        tripId: p.id,
        tripBlockId: `b-${p.id}`,
        operationId: `op-${p.operationNumber}`,
        startStationId: 'X',
        endStationId: 'Y',
        startSeconds: 0,
        endSeconds: 0,
        nextTripOperationListId: null,
        ...p,
    });
    const ebina = [
        seg({
            id: 'k11',
            operationNumber: '11K',
            startSeconds: t('06:00'),
            endSeconds: t('08:22'),
            nextTripOperationListId: 'k12',
        }),
        seg({
            id: 'k12',
            operationNumber: '12K',
            startSeconds: t('08:30'),
            endSeconds: t('20:00'),
        }),
    ];
    const sighting11K = {
        id: 's1',
        operationSightingId: 's1',
        operationId: 'op-11K',
        sightingTime: dayjs('2026-10-12T07:00:00+09:00').toDate(),
        operation: { operationId: 'op-11K', operationNumber: '11K' },
        formation: { formationId: 'f-10701', formationNumber: '10701' },
    };
    const searchTime = '2026-10-12T09:00:00+09:00';

    beforeEach(async () => {
        vi.clearAllMocks();
        service = await buildService();
        mockDaily.resolve.mockResolvedValue(dailyOf('cal-1', '2026-03-13'));
        mockItinerarySegmentReader.findManyByCalendarIds.mockResolvedValue(
            ebina,
        );
        mockOperationSightingQuery.findManyBySightingTimeRange.mockResolvedValue(
            [sighting11K],
        );
        mockOperationSightingQuery.findOneLatestByOperationNumberAndBeforeSightingTime.mockResolvedValue(
            null,
        );
        mockOperationQuery.findManyByCalendarIds.mockResolvedValue([
            { operationId: 'op-11K', operationNumber: '11K' },
            { operationId: 'op-12K', operationNumber: '12K' },
        ]);
    });

    it('12K の断面に 11K の目撃を出し、元の運番を添える', async () => {
        const result = await service.findOneTimeCrossSectionByOperationNumber({
            operationNumber: '12K',
            searchTime,
        });
        expect(result.expectedSighting?.formation?.formationNumber).toBe(
            '10701',
        );
        expect(result.sightedAsOperation).toEqual({
            operationId: 'op-11K',
            operationNumber: '11K',
        });
    });

    it('推測のとき latestSighting はその運番自身の最後の目撃（11K の目撃ではない。太字・時刻の色の判定に使う）', async () => {
        const own12K = {
            id: 's0',
            operationSightingId: 's0',
            operationId: 'op-12K',
            sightingTime: dayjs('2026-10-11T10:00:00+09:00').toDate(),
            operation: { operationId: 'op-12K', operationNumber: '12K' },
            formation: { formationId: 'f-10702', formationNumber: '10702' },
        };
        mockOperationSightingQuery.findOneLatestByOperationNumberAndBeforeSightingTime.mockResolvedValue(
            own12K,
        );
        const result = await service.findOneTimeCrossSectionByOperationNumber({
            operationNumber: '12K',
            searchTime,
        });
        expect(result.latestSighting?.id).toBe('s0');
        expect(result.expectedSighting?.formation?.formationNumber).toBe(
            '10701',
        );
        expect(result.sightedAsOperation).toEqual({
            operationId: 'op-11K',
            operationNumber: '11K',
        });
    });

    it('推測した運番に自身の目撃が無ければ latestSighting は null', async () => {
        const result = await service.findOneTimeCrossSectionByOperationNumber({
            operationNumber: '12K',
            searchTime,
        });
        expect(result.latestSighting).toBeNull();
        expect(result.expectedSighting?.formation?.formationNumber).toBe(
            '10701',
        );
    });

    it('直接の目撃のときは latestSighting がその目撃', async () => {
        mockOperationSightingQuery.findOneLatestByOperationNumberAndBeforeSightingTime.mockResolvedValue(
            sighting11K,
        );
        const result = await service.findOneTimeCrossSectionByOperationNumber({
            operationNumber: '11K',
            searchTime: '2026-10-12T07:30:00+09:00',
        });
        expect(result.latestSighting?.id).toBe('s1');
        expect(result.sightedAsOperation).toBeNull();
    });

    it('まとめて返す口でも、行程表と今日の目撃は 1 回ずつしか引かない', async () => {
        mockOperationSightingQuery.findManyLatestByOperationNumbersAndBeforeSightingTime.mockResolvedValue(
            new Map(),
        );
        mockOperationSightingLatestCacheQuery.findManyByFormationNumbers.mockResolvedValue(
            new Map(),
        );
        await service.findManyTimeCrossSectionsByOperationNumbers({
            operationNumbers: ['11K', '12K', '02K'],
            searchTime,
        });
        expect(
            mockItinerarySegmentReader.findManyByCalendarIds,
        ).toHaveBeenCalledTimes(1);
        expect(
            mockOperationSightingQuery.findManyBySightingTimeRange,
        ).toHaveBeenCalledTimes(1);
    });
});

describe('OperationSightingV3TimeCrossSectionService - 目撃の引き継ぎで出さない場合', () => {
    let service: OperationSightingV3TimeCrossSectionService;
    const t = (hhmm: string) => {
        const [h, m] = hhmm.split(':').map(Number);
        return h * 3600 + m * 60;
    };
    const seg = (
        p: Partial<ItinerarySegment> &
            Pick<ItinerarySegment, 'id' | 'operationNumber'>,
    ): ItinerarySegment => ({
        tripId: p.id,
        tripBlockId: `b-${p.id}`,
        operationId: `op-${p.operationNumber}`,
        startStationId: 'X',
        endStationId: 'Y',
        startSeconds: 0,
        endSeconds: 0,
        nextTripOperationListId: null,
        ...p,
    });
    const ebinaSegs = [
        seg({
            id: 'k11',
            operationNumber: '11K',
            startSeconds: t('06:00'),
            endSeconds: t('08:22'),
            nextTripOperationListId: 'k12',
        }),
        seg({
            id: 'k12',
            operationNumber: '12K',
            startSeconds: t('08:30'),
            endSeconds: t('20:00'),
        }),
    ];
    const akabaneSegs = [
        seg({
            id: 'P02',
            operationNumber: '02K',
            startSeconds: t('06:00'),
            endSeconds: t('07:00'),
        }),
        seg({
            id: 'B02',
            tripBlockId: 'bB',
            operationNumber: '02K',
            endStationId: 'ak',
            startSeconds: t('18:10'),
            endSeconds: t('18:32'),
        }),
        seg({
            id: 'B18',
            tripBlockId: 'bB',
            operationNumber: '18K',
            startStationId: 'ak',
            startSeconds: t('18:32'),
            endSeconds: t('19:40'),
        }),
        seg({
            id: 'A18',
            tripBlockId: 'bA',
            operationNumber: '18K',
            endStationId: 'ak',
            startSeconds: t('17:00'),
            endSeconds: t('18:32'),
        }),
        seg({
            id: 'A02',
            tripBlockId: 'bA',
            operationNumber: '02K',
            startStationId: 'ak',
            startSeconds: t('18:32'),
            endSeconds: t('18:50'),
        }),
    ];
    const sighting = (
        id: string,
        operationNumber: string,
        formationNumber: string,
        hhmm: string,
    ) => ({
        id,
        operationSightingId: id,
        operationId: `op-${operationNumber}`,
        sightingTime: dayjs(`2026-10-12T${hhmm}:00+09:00`).toDate(),
        operation: { operationId: `op-${operationNumber}`, operationNumber },
        formation: { formationId: `f-${formationNumber}`, formationNumber },
    });
    const setup = (
        segs: ItinerarySegment[],
        sightings: ReturnType<typeof sighting>[],
    ) => {
        mockItinerarySegmentReader.findManyByCalendarIds.mockResolvedValue(
            segs,
        );
        mockOperationSightingQuery.findManyBySightingTimeRange.mockResolvedValue(
            sightings,
        );
    };

    beforeEach(async () => {
        vi.clearAllMocks();
        service = await buildService();
        mockDaily.resolve.mockResolvedValue(dailyOf('cal-1', '2026-03-13'));
        mockOperationSightingQuery.findOneLatestByOperationNumberAndBeforeSightingTime.mockResolvedValue(
            null,
        );
        mockOperationSightingQuery.findOneLatestByFormationNumberAndBeforeSightingTime.mockResolvedValue(
            null,
        );
        mockOperationQuery.findManyByCalendarIds.mockResolvedValue(
            ['11K', '12K', '02K', '18K', '21K'].map((n) => ({
                operationId: `op-${n}`,
                operationNumber: n,
            })),
        );
    });

    it('朝の 02K の目撃は、18:32 以降の 02K（別の車両）には出さない', async () => {
        const s = sighting('s1', '02K', '10701', '06:30');
        setup(akabaneSegs, [s]);
        mockOperationSightingQuery.findOneLatestByOperationNumberAndBeforeSightingTime.mockResolvedValue(
            s,
        );
        const result = await service.findOneTimeCrossSectionByOperationNumber({
            operationNumber: '02K',
            searchTime: '2026-10-12T18:40:00+09:00',
        });
        expect(result.expectedSighting).toBeNull();
        expect(result.sightedAsOperation).toBeNull();
    });

    it('編成があとで別の行程表で目撃されていれば、12K の断面には出さない', async () => {
        setup(
            [
                ...ebinaSegs,
                seg({
                    id: 'u21',
                    operationNumber: '21K',
                    startSeconds: t('06:00'),
                    endSeconds: t('20:00'),
                }),
            ],
            [
                sighting('s2', '21K', '10701', '08:00'),
                sighting('s1', '11K', '10701', '07:00'),
            ],
        );
        const result = await service.findOneTimeCrossSectionByOperationNumber({
            operationNumber: '12K',
            searchTime: '2026-10-12T09:00:00+09:00',
        });
        expect(result.expectedSighting).toBeNull();
    });

    it('同じ行程表でほかの編成があとから目撃されていれば、編成側は出さない', async () => {
        setup(ebinaSegs, [
            sighting('s2', '12K', '10702', '09:00'),
            sighting('s1', '11K', '10701', '07:00'),
        ]);
        const result = await service.findOneTimeCrossSectionByFormationNumber({
            formationNumber: '10701',
            searchTime: '2026-10-12T09:30:00+09:00',
        });
        expect(result.expectedSighting).toBeNull();
    });

    it('編成番号をまとめて返す口でも、行程表と今日の目撃は 1 回ずつしか引かない', async () => {
        setup(ebinaSegs, [sighting('s1', '11K', '10701', '07:00')]);
        mockOperationSightingQuery.findManyLatestByFormationNumbersAndBeforeSightingTime.mockResolvedValue(
            new Map(),
        );
        mockOperationSightingQuery.findManyLatestByOperationNumbersAndBeforeSightingTime.mockResolvedValue(
            new Map(),
        );
        const result =
            await service.findManyTimeCrossSectionsByFormationNumbers({
                formationNumbers: ['10701', '10702', '10703'],
                searchTime: '2026-10-12T09:00:00+09:00',
            });
        expect(
            result['10701'].expectedSighting?.operation?.operationNumber,
        ).toBe('12K');
        expect(
            mockItinerarySegmentReader.findManyByCalendarIds,
        ).toHaveBeenCalledTimes(1);
        expect(
            mockOperationSightingQuery.findManyBySightingTimeRange,
        ).toHaveBeenCalledTimes(1);
    });

    it('今日の区間が無い運用は、今の同日判定の答えを返す', async () => {
        const s = sighting('s1', '65', '8001', '10:00');
        setup([], [s]);
        mockOperationSightingQuery.findOneLatestByOperationNumberAndBeforeSightingTime.mockResolvedValue(
            s,
        );
        mockOperationSightingLatestCacheQuery.findOneByFormationNumber.mockResolvedValue(
            { operationNumber: '65', formationNumber: '8001' },
        );
        const result = await service.findOneTimeCrossSectionByOperationNumber({
            operationNumber: '65',
            searchTime: '2026-10-12T15:00:00+09:00',
        });
        expect(result.expectedSighting?.formation?.formationNumber).toBe(
            '8001',
        );
        expect(result.sightedAsOperation ?? null).toBeNull();
    });

    it('運用一覧に対象の運番が無ければ expectedSighting は null（元の運番は添えたまま）', async () => {
        setup(ebinaSegs, [sighting('s1', '11K', '10701', '07:00')]);
        mockOperationQuery.findManyByCalendarIds.mockResolvedValue([
            { operationId: 'op-11K', operationNumber: '11K' },
        ]);
        const result = await service.findOneTimeCrossSectionByOperationNumber({
            operationNumber: '12K',
            searchTime: '2026-10-12T09:00:00+09:00',
        });
        expect(result.latestSighting).toBeNull();
        expect(result.expectedSighting).toBeNull();
        expect(result.sightedAsOperation).toEqual({
            operationId: 'op-11K',
            operationNumber: '11K',
        });
    });

    it('行程に今日の目撃があって割り当てが無い運用は不明にし、その運番の最新が前日でも順送りへ行かない', async () => {
        setup(
            [...ebinaSegs, ...akabaneSegs],
            [
                sighting('s2', '02K', '10702', '06:30'),
                sighting('s1', '11K', '10702', '06:10'),
            ],
        );
        mockOperationSightingQuery.findOneLatestByOperationNumberAndBeforeSightingTime.mockResolvedValue(
            {
                ...sighting('y', '12K', '10703', '20:00'),
                sightingTime: dayjs('2026-10-11T20:00:00+09:00').toDate(),
            },
        );
        const result = await service.findOneTimeCrossSectionByOperationNumber({
            operationNumber: '12K',
            searchTime: '2026-10-12T09:00:00+09:00',
        });
        expect(result.expectedSighting).toBeNull();
        expect(
            mockOperationSightingLatestCacheQuery.findManyLatestGroupByFormationByOperationNumbersAndSightingTimeRange,
        ).not.toHaveBeenCalled();
    });

    it('行程に今日の目撃が無く、その運番の最新が前日なら順送りの経路へ行く', async () => {
        setup(
            [...ebinaSegs, ...akabaneSegs],
            [sighting('s2', '02K', '10702', '06:30')],
        );
        mockOperationSightingQuery.findOneLatestByOperationNumberAndBeforeSightingTime.mockResolvedValue(
            {
                ...sighting('y', '12K', '10703', '20:00'),
                sightingTime: dayjs('2026-10-11T20:00:00+09:00').toDate(),
            },
        );
        mockOperationSightingLatestCacheQuery.findManyLatestGroupByFormationByOperationNumbersAndSightingTimeRange.mockResolvedValue(
            [],
        );
        await service.findOneTimeCrossSectionByOperationNumber({
            operationNumber: '12K',
            searchTime: '2026-10-12T09:00:00+09:00',
        });
        expect(
            mockOperationSightingLatestCacheQuery.findManyLatestGroupByFormationByOperationNumbersAndSightingTimeRange,
        ).toHaveBeenCalled();
    });
});

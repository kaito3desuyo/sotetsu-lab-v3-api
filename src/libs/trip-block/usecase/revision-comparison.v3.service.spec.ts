import { Test } from '@nestjs/testing';
import { UseCaseError } from '../../../core/classes/custom-error.js';
import { RevisionScopeReader } from '../../calendar/usecase/revision-scope.reader.js';
import { RevisionDismissedTripQuery } from '../../calendar/infrastructure/queries/revision-dismissed-trip.query.js';
import { RevisionTripQuery } from '../infrastructure/queries/revision-trip.query.js';
import { TripSummaryQuery } from '../infrastructure/queries/trip-summary.query.js';
import type { RevisionTrip } from '../domain/revision-comparison.js';
import type { TripSummaryDto } from './dtos/trip-summary.dto.js';
import { RevisionComparisonV3Service } from './revision-comparison.v3.service.js';

const NEW_CAL = 'new-cal';
const OLD_CAL = 'old-cal';

const trip = (
    tripId: string,
    over: Partial<RevisionTrip> = {},
): RevisionTrip => ({
    tripId,
    tripNumber: tripId,
    tripDirection: 0,
    tripBlockId: `block-${tripId}`,
    firstStationId: 's1',
    firstDays: 1,
    firstTime: '05:00:00',
    contentKey: `key-${tripId}`,
    ...over,
});

const summary = (
    tripId: string,
    over: Partial<TripSummaryDto> = {},
): TripSummaryDto => ({
    tripId,
    tripNumber: tripId,
    tripBlockId: `block-${tripId}`,
    calendarId: null,
    tripDirection: 0,
    tripClassId: 'c',
    tripClassName: '各停',
    tripClassColor: '#000000',
    firstStationId: 's1',
    firstDays: 1,
    firstTime: '05:00:00',
    lastStationId: 's2',
    lastDays: 1,
    lastTime: '06:00:00',
    groupSize: 1,
    operationIds: [],
    stationDays: null,
    stationTime: null,
    ...over,
});

describe('RevisionComparisonV3Service', () => {
    const scopeReader = { read: vi.fn() };
    const revisionTripQuery = { findMany: vi.fn() };
    const dismissedQuery = { findTripIds: vi.fn() };
    const tripSummaryQuery = { findManyByCalendarIds: vi.fn() };
    let service: RevisionComparisonV3Service;

    // 前: P1(下り)・P2(上り)が同じグループで P1 のほうが早い。P3 は上りの別グループ
    const previousTrips = [
        trip('P1', {
            tripBlockId: 'B1',
            tripDirection: 1,
            firstTime: '05:00:00',
        }),
        trip('P2', {
            tripBlockId: 'B1',
            tripDirection: 0,
            firstTime: '06:00:00',
        }),
        trip('P3', {
            tripBlockId: 'B3',
            tripDirection: 0,
            firstTime: '07:00:00',
        }),
    ];
    // 新: P1・P3 と同じ番号・向きの N1・N3（N3 は内容が違う）と、相手の無い上りの A0・下りの A1
    const currentTrips = [
        trip('N1', {
            tripNumber: 'P1',
            tripDirection: 1,
            contentKey: 'key-P1',
        }),
        trip('N3', { tripNumber: 'P3', tripDirection: 0, contentKey: 'other' }),
        trip('A0', { tripDirection: 0, firstTime: '08:00:00' }),
        trip('A1', { tripDirection: 1, firstTime: '09:00:00' }),
    ];
    const allSummaries = [
        summary('P1', { tripDirection: 1, calendarId: OLD_CAL }),
        summary('P2', { calendarId: OLD_CAL }),
        summary('P3', { calendarId: OLD_CAL }),
        summary('N1', {
            tripNumber: 'P1',
            tripDirection: 1,
            calendarId: NEW_CAL,
        }),
        summary('N3', { tripNumber: 'P3', calendarId: NEW_CAL }),
        summary('A0', { calendarId: NEW_CAL }),
        summary('A1', { tripDirection: 1, calendarId: NEW_CAL }),
    ];
    const without = (...ids: string[]) =>
        allSummaries.filter((s) => !ids.includes(s.tripId));

    const setup = (opts: {
        previous?: RevisionTrip[];
        current?: RevisionTrip[];
        summaries?: TripSummaryDto[];
    }) => {
        revisionTripQuery.findMany.mockImplementation(
            async ({ calendarIds }: { calendarIds: string[] }) =>
                calendarIds[0] === OLD_CAL
                    ? (opts.previous ?? previousTrips)
                    : (opts.current ?? currentTrips),
        );
        tripSummaryQuery.findManyByCalendarIds.mockResolvedValue(
            opts.summaries ?? allSummaries,
        );
    };

    beforeEach(async () => {
        vi.resetAllMocks();
        scopeReader.read.mockResolvedValue({
            calendarIds: [NEW_CAL],
            previous: {
                calendarId: OLD_CAL,
                startDate: '2025-03-01',
                calendarIds: [OLD_CAL],
            },
        });
        dismissedQuery.findTripIds.mockResolvedValue([]);
        const moduleRef = await Test.createTestingModule({
            providers: [
                RevisionComparisonV3Service,
                { provide: RevisionScopeReader, useValue: scopeReader },
                { provide: RevisionTripQuery, useValue: revisionTripQuery },
                {
                    provide: RevisionDismissedTripQuery,
                    useValue: dismissedQuery,
                },
                { provide: TripSummaryQuery, useValue: tripSummaryQuery },
            ],
        }).compile();
        service = moduleRef.get(RevisionComparisonV3Service);
    });

    it('前のダイヤが無ければ空の応答を返し、列車を読まない', async () => {
        scopeReader.read.mockResolvedValue({
            calendarIds: [NEW_CAL],
            previous: null,
        });
        const result = await service.find({
            calendarId: NEW_CAL,
            tripDirection: 0,
        });
        expect(result).toEqual({
            calendarId: NEW_CAL,
            previousCalendar: null,
            groups: [],
            addedTrips: [],
        });
        expect(revisionTripQuery.findMany).not.toHaveBeenCalled();
        expect(dismissedQuery.findTripIds).not.toHaveBeenCalled();
        expect(tripSummaryQuery.findManyByCalendarIds).not.toHaveBeenCalled();
    });

    it('比べられないダイヤの UseCaseError はそのまま投げる', async () => {
        scopeReader.read.mockRejectedValue(new UseCaseError('x', {}));
        await expect(
            service.find({ calendarId: NEW_CAL, tripDirection: 0 }),
        ).rejects.toBeInstanceOf(UseCaseError);
    });

    it('向きを渡さずに両方の向きの列車を読み、前のダイヤの情報を返す', async () => {
        setup({});
        const result = await service.find({
            calendarId: NEW_CAL,
            tripDirection: 0,
        });
        expect(result.calendarId).toBe(NEW_CAL);
        expect(result.previousCalendar).toEqual({
            calendarId: OLD_CAL,
            startDate: '2025-03-01',
        });
        expect(revisionTripQuery.findMany).toHaveBeenCalledWith({
            calendarIds: [OLD_CAL],
        });
        expect(revisionTripQuery.findMany).toHaveBeenCalledWith({
            calendarIds: [NEW_CAL],
        });
        expect(dismissedQuery.findTripIds).toHaveBeenCalledWith(NEW_CAL);
        expect(tripSummaryQuery.findManyByCalendarIds).toHaveBeenCalledTimes(1);
        const arg = tripSummaryQuery.findManyByCalendarIds.mock.calls[0][0];
        expect(arg).not.toHaveProperty('tripDirection');
        expect(arg.calendarIds).toEqual(
            expect.arrayContaining([OLD_CAL, NEW_CAL]),
        );
    });

    it('向きの混ざるグループは始発の早い列車の向きでだけ返り、列車は 2 本とも入る', async () => {
        setup({});
        const down = await service.find({
            calendarId: NEW_CAL,
            tripDirection: 1,
        });
        const up = await service.find({
            calendarId: NEW_CAL,
            tripDirection: 0,
        });
        // B1 は始発の早い P1（向き 1）の向き
        expect(down.groups.map((g) => g.tripBlockId)).toEqual(['B1']);
        expect(down.groups[0].trips.map((t) => t.previous.tripId)).toEqual([
            'P1',
            'P2',
        ]);
        expect(up.groups.map((g) => g.tripBlockId)).toEqual(['B3']);
    });

    it('addedTrips は列車自身の向きで絞る', async () => {
        setup({});
        const up = await service.find({
            calendarId: NEW_CAL,
            tripDirection: 0,
        });
        const down = await service.find({
            calendarId: NEW_CAL,
            tripDirection: 1,
        });
        expect(up.addedTrips.map((t) => t.tripId)).toEqual(['A0']);
        expect(down.addedTrips.map((t) => t.tripId)).toEqual(['A1']);
    });

    it('previous と current に tripId で引いた TripSummaryDto を入れる', async () => {
        setup({});
        const result = await service.find({
            calendarId: NEW_CAL,
            tripDirection: 0,
        });
        const pairing = result.groups[0].trips[0];
        expect(pairing.previous).toBe(allSummaries[2]);
        expect(pairing.current).toBe(allSummaries[4]);
        expect(pairing.isSame).toBe(false);
        expect(pairing.dismissed).toBe(false);
        expect(result.groups[0].status).toBe('changed');
        expect(result.addedTrips[0]).toBe(allSummaries[5]);
    });

    describe('summary が欠けたとき', () => {
        it('新しい列車の summary が無ければ addedTrips から外す', async () => {
            setup({ summaries: without('A0') });
            const result = await service.find({
                calendarId: NEW_CAL,
                tripDirection: 0,
            });
            expect(result.addedTrips).toEqual([]);
        });

        it('前の列車の summary が無ければその組を外す', async () => {
            setup({ summaries: without('P2') });
            const result = await service.find({
                calendarId: NEW_CAL,
                tripDirection: 1,
            });
            expect(
                result.groups[0].trips.map((t) => t.previous.tripId),
            ).toEqual(['P1']);
        });

        it('組が空になったグループは外す', async () => {
            setup({ summaries: without('P3') });
            const result = await service.find({
                calendarId: NEW_CAL,
                tripDirection: 0,
            });
            expect(result.groups).toEqual([]);
        });

        it('相手の summary が無ければ current を null、isSame を null にする', async () => {
            setup({ summaries: without('N1') });
            const result = await service.find({
                calendarId: NEW_CAL,
                tripDirection: 1,
            });
            const p1 = result.groups[0].trips[0];
            expect(p1.previous.tripId).toBe('P1');
            expect(p1.current).toBeNull();
            expect(p1.isSame).toBeNull();
        });
    });
});

import { ConflictException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { UseCaseError } from '../../../core/classes/custom-error.js';
import { CdnInvalidation } from '../../../core/modules/cdn-invalidation/cdn-invalidation.js';
import { SharedCache } from '../../../core/modules/shared-cache/shared-cache.js';
import { SocketSignal } from '../../../core/modules/socket-signal/socket-signal.js';
import { OperationQuery } from '../../operation/infrastructure/queries/operation.query.js';
import type { TripDetailsDto } from '../../trip/usecase/dtos/trip-details.dto.js';
import type { TripBlocks } from '../domain/trip-block.domain.js';
import { TripBlockCommand } from '../infrastructure/commands/trip-block.command.js';
import { TripBlockQuery } from '../infrastructure/queries/trip-block.query.js';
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
    const tripBlockQuery = { findOneTripBlockByTripBlockId: vi.fn() };
    const tripBlockCommand = { bulkCreate: vi.fn() };
    const operationQuery = { findCalendarIdByOperationIds: vi.fn() };
    const cdnInvalidation = { invalidate: vi.fn() };
    const sharedCache = {
        invalidateAfterWrite: vi.fn(),
        forgetWrite: vi.fn(),
    };
    const socketSignal = { send: vi.fn() };
    // 呼ばれた順（トランザクションの開始・SQL・コミット・失効）を見る
    const events: string[] = [];
    const manager = { query: vi.fn() };
    const dataSource = { transaction: vi.fn() };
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
        events.length = 0;
        manager.query.mockImplementation(async (sql: string) => {
            events.push(`sql:${sql}`);
        });
        dataSource.transaction.mockImplementation(
            async (work: (m: typeof manager) => Promise<unknown>) => {
                events.push('begin');
                const result = await work(manager);
                events.push('commit');
                return result;
            },
        );
        cdnInvalidation.invalidate.mockImplementation(async () => {
            events.push('cdn');
            return true;
        });
        sharedCache.invalidateAfterWrite.mockImplementation(async () => {
            events.push('sharedCache');
            return new Map();
        });
        socketSignal.send.mockImplementation(async () => {
            events.push('socket');
        });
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
                { provide: TripBlockQuery, useValue: tripBlockQuery },
                { provide: TripBlockCommand, useValue: tripBlockCommand },
                { provide: OperationQuery, useValue: operationQuery },
                { provide: CdnInvalidation, useValue: cdnInvalidation },
                { provide: SharedCache, useValue: sharedCache },
                { provide: SocketSignal, useValue: socketSignal },
                { provide: DataSource, useValue: dataSource },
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

    describe('copy', () => {
        const OLD_CHILD = 'old-child';
        const OTHER_CAL = 'other-cal';
        const scope = {
            calendarIds: [NEW_CAL],
            previous: {
                calendarId: OLD_CAL,
                startDate: '2025-03-01',
                calendarIds: [OLD_CAL, OLD_CHILD],
            },
        };

        const detail = (
            id: string,
            calendarId: string | null,
            over: Partial<TripDetailsDto> = {},
        ): TripDetailsDto =>
            ({
                id,
                serviceId: 'service',
                tripNumber: id,
                tripClassId: 'class',
                tripName: null,
                tripDirection: 0,
                tripBlockId: 'B1',
                depotIn: false,
                depotOut: false,
                calendarId,
                createdAt: new Date(),
                updatedAt: new Date(),
                // 停車順でない並びで返る
                times: [
                    {
                        id: `${id}-t2`,
                        tripId: id,
                        stationId: 'st-2',
                        stopId: null,
                        stopSequence: 2,
                        pickupType: 0,
                        dropoffType: 0,
                        arrivalDays: 1,
                        arrivalTime: '06:00:00',
                        departureDays: null,
                        departureTime: null,
                    },
                    {
                        id: `${id}-t1`,
                        tripId: id,
                        stationId: 'st-1',
                        stopId: null,
                        stopSequence: 1,
                        pickupType: 0,
                        dropoffType: 0,
                        arrivalDays: null,
                        arrivalTime: null,
                        departureDays: 1,
                        departureTime: '05:00:00',
                    },
                ],
                tripOperationLists: [
                    {
                        id: `${id}-l`,
                        tripId: id,
                        operationId: 'old-op',
                        startTimeId: `${id}-t1`,
                        endTimeId: `${id}-t2`,
                        startStationId: 'st-1',
                        endStationId: 'st-2',
                        nextTripOperationListId: 'old-next',
                    },
                ],
                ...over,
            }) as unknown as TripDetailsDto;

        const group = (trips: TripDetailsDto[]) => ({
            id: 'B1',
            trips,
        });

        const params = (
            trips: { tripId: string; operationId?: string | null }[] = [
                { tripId: 'P1', operationId: null },
            ],
        ) => ({
            tripBlockId: 'B1',
            dto: { calendarId: NEW_CAL, trips: trips as any },
        });

        const operationRows = (
            rows: { operationId: string; calendarId: string }[],
        ) =>
            operationQuery.findCalendarIdByOperationIds.mockResolvedValue(
                rows.map((r) => ({ ...r, tripCalendarId: null })),
            );

        const expectNothingWritten = () => {
            expect(tripBlockCommand.bulkCreate).not.toHaveBeenCalled();
            expect(cdnInvalidation.invalidate).not.toHaveBeenCalled();
            expect(sharedCache.invalidateAfterWrite).not.toHaveBeenCalled();
            expect(socketSignal.send).not.toHaveBeenCalled();
        };

        const copiedTrips = () => {
            const domains = tripBlockCommand.bulkCreate.mock
                .calls[0][0] as TripBlocks;
            const blocks = domains.getItems();
            expect(blocks).toHaveLength(1);
            return blocks[0].getTripItems();
        };

        beforeEach(() => {
            scopeReader.read.mockImplementation(async () => {
                events.push('scope');
                return scope;
            });
            tripBlockQuery.findOneTripBlockByTripBlockId.mockResolvedValue(
                group([detail('P1', OLD_CAL), detail('P2', OLD_CHILD)]),
            );
            operationQuery.findCalendarIdByOperationIds.mockImplementation(
                async ({ operationIds }: { operationIds: string[] }) =>
                    operationIds.map((operationId) => ({
                        operationId,
                        calendarId: NEW_CAL,
                        tripCalendarId: null,
                    })),
            );
            setup({ current: [] });
            tripBlockCommand.bulkCreate.mockResolvedValue([
                { id: 'new-block', trips: [] },
            ]);
        });

        it('最初に advisory lock の SQL を流し、読み取りも書き込みも同じ manager で行う', async () => {
            await service.copy(
                params([
                    { tripId: 'P1', operationId: 'op-1' },
                    { tripId: 'P2', operationId: null },
                ]),
            );

            expect(events[0]).toBe('begin');
            expect(events[1]).toMatch(/pg_advisory_xact_lock/);
            expect(events[2]).toBe('scope');

            expect(scopeReader.read).toHaveBeenCalledWith(NEW_CAL, manager);
            expect(
                tripBlockQuery.findOneTripBlockByTripBlockId,
            ).toHaveBeenCalledWith('B1', manager);
            expect(
                operationQuery.findCalendarIdByOperationIds,
            ).toHaveBeenCalledWith({ operationIds: ['op-1'] }, manager);
            expect(revisionTripQuery.findMany).toHaveBeenCalledTimes(2);
            for (const call of revisionTripQuery.findMany.mock.calls) {
                expect(call[1]).toBe(manager);
            }
            expect(dismissedQuery.findTripIds).toHaveBeenCalledWith(
                NEW_CAL,
                manager,
            );
            expect(tripBlockCommand.bulkCreate).toHaveBeenCalledTimes(1);
            expect(tripBlockCommand.bulkCreate.mock.calls[0][1]).toBe(manager);
        });

        it('コミットのあとに、そのダイヤの CDN と共有キャッシュを捨て、socket に送る', async () => {
            const result = await service.copy(params());

            expect(cdnInvalidation.invalidate).toHaveBeenCalledWith({
                tags: ['calendar:new-cal'],
            });
            expect(sharedCache.invalidateAfterWrite).toHaveBeenCalledWith({
                tags: ['calendar:new-cal'],
                now: expect.any(Number),
            });
            expect(socketSignal.send).toHaveBeenCalledWith({
                type: 'timetable',
            });
            const commit = events.indexOf('commit');
            expect(commit).toBeGreaterThan(-1);
            for (const name of ['cdn', 'sharedCache', 'socket']) {
                expect(events.indexOf(name)).toBeGreaterThan(commit);
            }
            expect(result).toEqual({ id: 'new-block', trips: [] });
        });

        it('続けて写している間は、CDN を捨てず共有キャッシュだけを捨てる', async () => {
            sharedCache.invalidateAfterWrite.mockResolvedValue(
                new Map([['calendar:new-cal', Date.now() - 1000]]),
            );
            await service.copy(params());

            expect(sharedCache.invalidateAfterWrite).toHaveBeenCalledTimes(1);
            expect(cdnInvalidation.invalidate).not.toHaveBeenCalled();
        });

        it('グループの一部だけを指定すると、その列車だけを 1 つの新しいグループに入れる', async () => {
            await service.copy(params([{ tripId: 'P2', operationId: null }]));
            const trips = copiedTrips();
            expect(trips.map((t) => t.props.tripNumber)).toEqual(['P2']);
            expect(trips[0].props.calendarId).toBe(NEW_CAL);
        });

        it('指定した列車をグループの並びで 1 つのグループに入れる', async () => {
            await service.copy(
                params([
                    { tripId: 'P2', operationId: null },
                    { tripId: 'P1', operationId: null },
                ]),
            );
            expect(copiedTrips().map((t) => t.props.tripNumber)).toEqual([
                'P1',
                'P2',
            ]);
        });

        it('運用の指定は列車ごとに、「次の運用」なしの 1 区間として付く', async () => {
            await service.copy(
                params([
                    { tripId: 'P1', operationId: 'op-1' },
                    { tripId: 'P2', operationId: null },
                ]),
            );
            const [p1, p2] = copiedTrips();
            const lists = p1.props.tripOperationLists.getItems();
            expect(lists).toHaveLength(1);
            expect(lists[0].props).toMatchObject({
                operationId: 'op-1',
                startStationId: 'st-1',
                endStationId: 'st-2',
                nextTripOperationListId: null,
            });
            expect(p2.props.tripOperationLists.getItems()).toEqual([]);
        });

        it('operationId が null なら運用を引かない', async () => {
            await service.copy(params());
            expect(
                operationQuery.findCalendarIdByOperationIds,
            ).not.toHaveBeenCalled();
        });

        it('同じ運用を 2 本に付けても id は 1 つで引く', async () => {
            await service.copy(
                params([
                    { tripId: 'P1', operationId: 'op-1' },
                    { tripId: 'P2', operationId: 'op-1' },
                ]),
            );
            expect(
                operationQuery.findCalendarIdByOperationIds,
            ).toHaveBeenCalledWith({ operationIds: ['op-1'] }, manager);
        });

        it('運用の行が同じ運用で何行あっても、calendarId が合えば通る', async () => {
            operationRows([
                { operationId: 'op-1', calendarId: NEW_CAL },
                { operationId: 'op-1', calendarId: NEW_CAL },
            ]);
            await service.copy(params([{ tripId: 'P1', operationId: 'op-1' }]));
            expect(tripBlockCommand.bulkCreate).toHaveBeenCalledTimes(1);
        });

        it('グループに範囲外の列車が混ざっていても、範囲内の列車だけを指定すれば写せる', async () => {
            tripBlockQuery.findOneTripBlockByTripBlockId.mockResolvedValue(
                group([detail('P1', OLD_CAL), detail('X', OTHER_CAL)]),
            );
            await service.copy(params());
            expect(copiedTrips().map((t) => t.props.tripNumber)).toEqual([
                'P1',
            ]);
        });

        describe('422（UseCaseError）', () => {
            const cases: [string, () => void, ReturnType<typeof params>?][] = [
                [
                    '前のダイヤが無い',
                    () =>
                        scopeReader.read.mockResolvedValue({
                            calendarIds: [NEW_CAL],
                            previous: null,
                        }),
                ],
                [
                    '比べられないダイヤ',
                    () =>
                        scopeReader.read.mockRejectedValue(
                            new UseCaseError('x', {}),
                        ),
                ],
                [
                    'グループが無い',
                    () =>
                        tripBlockQuery.findOneTripBlockByTripBlockId.mockResolvedValue(
                            null,
                        ),
                ],
                [
                    'グループの列車が前のダイヤの範囲に無い',
                    () =>
                        tripBlockQuery.findOneTripBlockByTripBlockId.mockResolvedValue(
                            group([
                                detail('P1', OTHER_CAL),
                                detail('P2', null),
                            ]),
                        ),
                ],
                [
                    'trips にグループに無い列車がある',
                    () => {},
                    params([
                        { tripId: 'P1', operationId: null },
                        { tripId: 'ZZ', operationId: null },
                    ]),
                ],
                [
                    '指定した列車が前のダイヤの範囲に無い',
                    () =>
                        tripBlockQuery.findOneTripBlockByTripBlockId.mockResolvedValue(
                            group([
                                detail('P1', OLD_CAL),
                                detail('X', OTHER_CAL),
                            ]),
                        ),
                    params([
                        { tripId: 'P1', operationId: null },
                        { tripId: 'X', operationId: null },
                    ]),
                ],
                [
                    '運用の id が無い',
                    () => operationRows([]),
                    params([{ tripId: 'P1', operationId: 'op-1' }]),
                ],
                [
                    '運用が別のダイヤのもの',
                    () =>
                        operationRows([
                            { operationId: 'op-1', calendarId: OTHER_CAL },
                        ]),
                    params([{ tripId: 'P1', operationId: 'op-1' }]),
                ],
                [
                    '運用が運休日つきの子のダイヤのもの',
                    () =>
                        operationRows([
                            { operationId: 'op-1', calendarId: 'new-child' },
                        ]),
                    params([{ tripId: 'P1', operationId: 'op-1' }]),
                ],
                [
                    '運用の 1 行が別のダイヤ',
                    () =>
                        operationRows([
                            { operationId: 'op-1', calendarId: NEW_CAL },
                            { operationId: 'op-1', calendarId: OTHER_CAL },
                        ]),
                    params([{ tripId: 'P1', operationId: 'op-1' }]),
                ],
                [
                    '2 つの運用の片方が別のダイヤ',
                    () =>
                        operationRows([
                            { operationId: 'op-1', calendarId: NEW_CAL },
                            { operationId: 'op-2', calendarId: OTHER_CAL },
                        ]),
                    params([
                        { tripId: 'P1', operationId: 'op-1' },
                        { tripId: 'P2', operationId: 'op-2' },
                    ]),
                ],
            ];

            it.each(cases)('%s', async (_name, arrange, input) => {
                arrange();
                await expect(
                    service.copy(input ?? params()),
                ).rejects.toBeInstanceOf(UseCaseError);
                expectNothingWritten();
            });

            it('相手がある列車でも、422 の条件が先に当たって 409 にならない', async () => {
                setup({
                    current: [
                        trip('N1', {
                            tripNumber: 'P1',
                            tripDirection: 1,
                            contentKey: 'key-P1',
                        }),
                    ],
                });
                operationRows([{ operationId: 'op-1', calendarId: OTHER_CAL }]);
                const result = service.copy(
                    params([{ tripId: 'P1', operationId: 'op-1' }]),
                );
                await expect(result).rejects.toBeInstanceOf(UseCaseError);
                await expect(result).rejects.not.toBeInstanceOf(
                    ConflictException,
                );
                expectNothingWritten();
            });
        });

        describe('409（ConflictException）', () => {
            const counterpart = trip('N1', {
                tripNumber: 'P1',
                tripDirection: 1,
                contentKey: 'other-key',
            });

            it('指定した列車に相手があれば 409 で、何も書かない', async () => {
                setup({ current: [counterpart] });
                await expect(service.copy(params())).rejects.toThrowError(
                    new ConflictException(
                        'ほかの人が入力したか、対象外にした列車があります。読み込み直してください',
                    ),
                );
                expectNothingWritten();
            });

            it('指定した列車に対象外の印があれば 409', async () => {
                dismissedQuery.findTripIds.mockResolvedValue(['P1']);
                await expect(service.copy(params())).rejects.toBeInstanceOf(
                    ConflictException,
                );
                expectNothingWritten();
            });

            it('指定した列車の 1 本にでも相手があれば 409', async () => {
                setup({
                    current: [
                        trip('N2', { tripNumber: 'P2', tripDirection: 0 }),
                    ],
                });
                await expect(
                    service.copy(
                        params([
                            { tripId: 'P1', operationId: null },
                            { tripId: 'P2', operationId: null },
                        ]),
                    ),
                ).rejects.toBeInstanceOf(ConflictException);
                expectNothingWritten();
            });

            it('指定していない列車の相手や印は妨げない', async () => {
                setup({
                    current: [
                        trip('N2', { tripNumber: 'P2', tripDirection: 0 }),
                    ],
                });
                dismissedQuery.findTripIds.mockResolvedValue(['P3']);
                await service.copy(params());
                expect(tripBlockCommand.bulkCreate).toHaveBeenCalledTimes(1);
            });

            it('前後とも、指定した列車の番号だけで引く', async () => {
                await service.copy(
                    params([
                        { tripId: 'P1', operationId: null },
                        { tripId: 'P2', operationId: null },
                    ]),
                );
                const calls = revisionTripQuery.findMany.mock.calls;
                expect(calls).toHaveLength(2);
                expect(calls.map((c) => c[0].calendarIds)).toEqual([
                    [OLD_CAL, OLD_CHILD],
                    [NEW_CAL],
                ]);
                for (const call of calls) {
                    expect(call[0].tripNumbers).toEqual(['P1', 'P2']);
                }
            });

            it('同じ番号の別の列車が相手になっているなら、こちらは写せる（GET と同じ組）', async () => {
                // P1b（別のグループ）が内容の同じ N1 と組になり、P1 は相手なしのまま
                revisionTripQuery.findMany.mockImplementation(
                    async ({ calendarIds }: { calendarIds: string[] }) =>
                        calendarIds[0] === OLD_CAL
                            ? [
                                  trip('P1', {
                                      tripNumber: 'P1',
                                      tripDirection: 1,
                                      tripBlockId: 'B1',
                                      contentKey: 'key-P1',
                                  }),
                                  trip('P1b', {
                                      tripNumber: 'P1',
                                      tripDirection: 1,
                                      tripBlockId: 'B9',
                                      contentKey: 'key-N1',
                                  }),
                              ]
                            : [
                                  trip('N1', {
                                      tripNumber: 'P1',
                                      tripDirection: 1,
                                      contentKey: 'key-N1',
                                  }),
                              ],
                );
                await service.copy(params());
                expect(tripBlockCommand.bulkCreate).toHaveBeenCalledTimes(1);
            });

            it('同じ番号の別の列車が相手を持っていくなら、こちらを写すと 409 になる', async () => {
                revisionTripQuery.findMany.mockImplementation(
                    async ({ calendarIds }: { calendarIds: string[] }) =>
                        calendarIds[0] === OLD_CAL
                            ? [
                                  trip('P1', {
                                      tripNumber: 'P1',
                                      tripDirection: 1,
                                      contentKey: 'key-N1',
                                  }),
                              ]
                            : [
                                  trip('N1', {
                                      tripNumber: 'P1',
                                      tripDirection: 1,
                                      contentKey: 'key-N1',
                                  }),
                              ],
                );
                await expect(service.copy(params())).rejects.toBeInstanceOf(
                    ConflictException,
                );
                expectNothingWritten();
            });
        });

        it('書き込みが失敗したら、失効も socket も送らない', async () => {
            tripBlockCommand.bulkCreate.mockRejectedValue(new Error('db'));
            await expect(service.copy(params())).rejects.toThrowError('db');
            expect(cdnInvalidation.invalidate).not.toHaveBeenCalled();
            expect(sharedCache.invalidateAfterWrite).not.toHaveBeenCalled();
            expect(socketSignal.send).not.toHaveBeenCalled();
            expect(events).not.toContain('commit');
        });
    });
});

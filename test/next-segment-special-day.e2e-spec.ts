import { DataSource, EntityManager } from 'typeorm';
import { DataSourceConfig } from '../src/core/configs/database.config.js';
import { CalendarCancellationSourceModel } from '../src/libs/calendar/infrastructure/models/calendar-cancellation-source.model.js';
import { CalendarDateModel } from '../src/libs/calendar/infrastructure/models/calendar-date.model.js';
import { CalendarParentModel } from '../src/libs/calendar/infrastructure/models/calendar-parent.model.js';
import { CalendarSpecialSettingModel } from '../src/libs/calendar/infrastructure/models/calendar-special-setting.model.js';
import { CalendarModel } from '../src/libs/calendar/infrastructure/models/calendar.model.js';
import { CalendarQuery } from '../src/libs/calendar/infrastructure/queries/calendar.query.js';
import { SpecialDayReader } from '../src/libs/calendar/usecase/special-day.reader.js';
import { OperationModel } from '../src/libs/operation/infrastructure/models/operation.model.js';
import { ItinerarySegmentQuery } from '../src/libs/operation/infrastructure/queries/itinerary-segment.query.js';
import { OperationQuery } from '../src/libs/operation/infrastructure/queries/operation.query.js';
import { ItinerarySegmentReader } from '../src/libs/operation/usecase/itinerary-segment.reader.js';
import { OperationV3Service } from '../src/libs/operation/usecase/operation.v3.service.js';
import { TripOperationListModel } from '../src/libs/trip/infrastructure/models/trip-operation-list.model.js';
import { TripBlockCommand } from '../src/libs/trip-block/infrastructure/commands/trip-block.command.js';
import { TripBlockModel } from '../src/libs/trip-block/infrastructure/models/trip-block.model.js';
import { TripBlockQuery } from '../src/libs/trip-block/infrastructure/queries/trip-block.query.js';
import { TripBlockV3Service } from '../src/libs/trip-block/usecase/trip-block.v3.service.js';
import { fakeCdnInvalidation, fakeSharedCache } from './fake-caches.js';

type Row = Record<string, string>;

// 手元の DB だけで動かす。書き込みはすべてロールバックするトランザクションの中
describe('臨時の列車の「次の運用」 (e2e・手元の DB)', () => {
    const dataSource = new DataSource({ ...DataSourceConfig, logging: false });

    beforeAll(async () => {
        await dataSource.initialize();
    });

    afterAll(async () => {
        await dataSource.destroy();
    });

    async function inRollback(work: (m: EntityManager) => Promise<void>) {
        const runner = dataSource.createQueryRunner();
        await runner.connect();
        await runner.startTransaction();
        try {
            await work(runner.manager);
        } finally {
            await runner.rollbackTransaction();
            await runner.release();
        }
    }

    function build(manager: EntityManager) {
        const calendarQuery = new CalendarQuery(
            manager.getRepository(CalendarModel),
            manager.getRepository(CalendarDateModel),
            manager.getRepository(CalendarParentModel),
            manager.getRepository(CalendarSpecialSettingModel),
            manager.getRepository(CalendarCancellationSourceModel),
        );
        const segmentQuery = new ItinerarySegmentQuery(
            manager.getRepository(TripOperationListModel),
        );
        const operationQuery = new OperationQuery(
            manager.getRepository(OperationModel),
        );
        const tripBlocks = new TripBlockV3Service(
            new TripBlockCommand(manager.getRepository(TripBlockModel)),
            new TripBlockQuery(manager.getRepository(TripBlockModel)),
            segmentQuery,
            { send: async () => undefined } as never,
            fakeCdnInvalidation(),
            fakeSharedCache(),
            calendarQuery,
            operationQuery,
            {} as never,
            {
                transaction: async (cb: (m: EntityManager) => unknown) =>
                    cb(manager),
            } as unknown as DataSource,
        );
        const operations = new OperationV3Service(
            operationQuery,
            new ItinerarySegmentReader(segmentQuery, {
                getOrLoad: ({ load }: { load: () => Promise<unknown> }) =>
                    load(),
            } as never),
            {} as never,
            {} as never,
            new SpecialDayReader(calendarQuery),
            {} as never,
        );
        return { tripBlocks, operations };
    }

    /** 親の列車を写して、臨時ダイヤの列車を 1 本作る */
    async function copyBlock(
        service: TripBlockV3Service,
        source: Awaited<
            ReturnType<TripBlockQuery['findOneTripBlockByTripBlockId']>
        >,
        calendarId: string,
        operationId: string,
    ) {
        const [created] = await service.createManyTripBlocks([
            {
                trips: source!.trips!.map((t) => ({
                    ...t,
                    id: undefined,
                    tripBlockId: undefined,
                    calendarId,
                    times: t.times!.map((x) => ({
                        ...x,
                        id: undefined,
                        tripId: undefined,
                    })),
                    tripOperationLists: t.tripOperationLists!.map((o) => ({
                        operationId,
                        startStationId: o.startStationId,
                        endStationId: o.endStationId,
                        nextTripOperationListId: null,
                    })),
                })),
            },
        ] as never);
        return created;
    }

    async function prepare(manager: EntityManager) {
        const deps = build(manager);
        const [parent]: Row[] = await manager.query(
            `SELECT c.id, c.service_id FROM calendars c
             WHERE c.calendar_name = '土休日ダイヤ' AND c.end_date IS NULL
             ORDER BY c.start_date DESC LIMIT 1`,
        );
        const newSpecial = async (name: string, operationNumber: string) => {
            const [{ id }]: Row[] = await manager.query(
                `INSERT INTO calendars (service_id, calendar_name, sunday, monday, tuesday, wednesday, thursday, friday, saturday, start_date)
                 VALUES ($1, $2, false, false, false, false, false, false, false, '2027-03-01') RETURNING id`,
                [parent.service_id, name],
            );
            await manager.query(
                `INSERT INTO calendar_special_settings (calendar_id, operation_mode) VALUES ($1, 'append')`,
                [id],
            );
            await manager.query(
                `INSERT INTO calendar_parents (calendar_id, parent_calendar_id) VALUES ($1, $2)`,
                [id, parent.id],
            );
            const [operation]: Row[] = await manager.query(
                `INSERT INTO operations (calendar_id, operation_number) VALUES ($1, $2) RETURNING id`,
                [id, operationNumber],
            );
            return { id, operationId: operation.id };
        };
        // 行と戻りの 1 列車ずつ。1 本目の着駅から、そのあとに 2 本目が出る
        const [pair]: Row[] = await manager.query(
            `SELECT a.trip_id AS a_trip, ta.trip_block_id AS a_block, a.operation_id AS a_operation,
                    tb.trip_block_id AS b_block
             FROM trip_operation_lists a
             JOIN trips ta ON ta.id = a.trip_id AND ta.calendar_id = $1
             JOIN operations oa ON oa.id = a.operation_id AND oa.calendar_id = $1
             JOIN times ea ON ea.id = a.end_time_id AND ea.arrival_days = 1
             JOIN trip_operation_lists b ON b.start_station_id = a.end_station_id
             JOIN trips tb ON tb.id = b.trip_id AND tb.calendar_id = $1 AND tb.trip_block_id <> ta.trip_block_id
             JOIN times sb ON sb.id = b.start_time_id AND sb.departure_days = 1 AND sb.departure_time > ea.arrival_time
             WHERE (SELECT count(*) FROM trips x WHERE x.trip_block_id = ta.trip_block_id) = 1
               AND (SELECT count(*) FROM trip_operation_lists x WHERE x.trip_id = ta.id) = 1
               AND (SELECT count(*) FROM trips x WHERE x.trip_block_id = tb.trip_block_id) = 1
               AND (SELECT count(*) FROM trip_operation_lists x WHERE x.trip_id = tb.id) = 1
             ORDER BY sb.departure_time - ea.arrival_time, a.id LIMIT 1`,
            [parent.id],
        );
        const query = new TripBlockQuery(manager.getRepository(TripBlockModel));
        const sourceA = await query.findOneTripBlockByTripBlockId(
            pair.a_block,
            manager,
        );
        const sourceB = await query.findOneTripBlockByTripBlockId(
            pair.b_block,
            manager,
        );
        const s1 = await newSpecial('TEST 臨時 1', '12K(2)');
        const link = async (blockId: string, nextId: string | null) => {
            const block = await query.findOneTripBlockByTripBlockId(
                blockId,
                manager,
            );
            return deps.tripBlocks.replaceOneTripBlock({
                id: blockId,
                dto: {
                    id: blockId,
                    trips: block!.trips!.map((t) => ({
                        ...t,
                        tripOperationLists: t.tripOperationLists!.map((o) => ({
                            ...o,
                            nextTripOperationListId: nextId,
                        })),
                    })),
                } as never,
            });
        };
        const nextOf = async (id: string) => {
            const [row]: Row[] = await manager.query(
                'SELECT next_trip_operation_list_id AS next FROM trip_operation_lists WHERE id = $1',
                [id],
            );
            return row.next;
        };
        return {
            ...deps,
            parent,
            pair,
            sourceA,
            sourceB,
            newSpecial,
            s1,
            link,
            nextOf,
        };
    }

    const listIdOf = async (manager: EntityManager, blockId: string) => {
        const [row]: Row[] = await manager.query(
            `SELECT o.id FROM trip_operation_lists o JOIN trips t ON t.id = o.trip_id WHERE t.trip_block_id = $1`,
            [blockId],
        );
        return row.id;
    };

    it('親の運用に載せた臨時の列車から、臨時ダイヤの運用の列車へつなぐと、行程にもつながって出る', async () => {
        await inRollback(async (manager) => {
            const c = await prepare(manager);
            const a = await copyBlock(
                c.tripBlocks,
                c.sourceA,
                c.s1.id,
                c.pair.a_operation,
            );
            const b = await copyBlock(
                c.tripBlocks,
                c.sourceB,
                c.s1.id,
                c.s1.operationId,
            );
            const aList = await listIdOf(manager, a.id);
            const bList = await listIdOf(manager, b.id);

            // 画面の候補に出るものは、保存もできる
            const [{ station, after }]: Row[] = await manager.query(
                `SELECT o.end_station_id AS station, extract(epoch FROM t.arrival_time)::int AS after
                 FROM trip_operation_lists o JOIN times t ON t.id = o.end_time_id WHERE o.id = $1`,
                [aList],
            );
            const near = await c.operations.findManyNextSegmentCandidates({
                calendarId: c.parent.id,
                stationId: station,
                afterSeconds: Number(after),
                asSpecial: c.s1.id,
            });
            expect(near).toContainEqual(
                expect.objectContaining({
                    tripOperationListId: bList,
                    isTaken: false,
                }),
            );

            await c.link(a.id, bList);
            expect(await c.nextOf(aList)).toBe(bList);

            const links = await c.operations.findManyItineraryLinks({
                calendarId: c.parent.id,
                asSpecial: c.s1.id,
            });
            expect(links).toContainEqual(
                expect.objectContaining({
                    tripOperationListId: aList,
                    next: expect.objectContaining({
                        tripOperationListId: bList,
                        operationNumber: '12K(2)',
                    }),
                }),
            );
        });
    });

    it('ほかの臨時ダイヤの運用が指している親の列車は、500 でなく 422 で断る', async () => {
        await inRollback(async (manager) => {
            const c = await prepare(manager);
            const s2 = await c.newSpecial('TEST 臨時 2', '91K');
            const parentList = await listIdOf(manager, c.pair.b_block);
            const first = await copyBlock(
                c.tripBlocks,
                c.sourceA,
                c.s1.id,
                c.s1.operationId,
            );
            const second = await copyBlock(
                c.tripBlocks,
                c.sourceA,
                s2.id,
                s2.operationId,
            );
            await c.link(first.id, parentList);
            await expect(c.link(second.id, parentList)).rejects.toThrow(
                'この区間はすでに別の区間の次の運用になっています',
            );
        });
    });
});

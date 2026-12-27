import { DataSource } from 'typeorm';
import { fakeCdnInvalidation, fakeSharedCache } from './fake-caches.js';
import { DataSourceConfig } from '../src/core/configs/database.config.js';
import { RegularCalendar } from '../src/libs/calendar/domain/calendar.domain.js';
import { CalendarDateModel } from '../src/libs/calendar/infrastructure/models/calendar-date.model.js';
import { CalendarModel } from '../src/libs/calendar/infrastructure/models/calendar.model.js';
import { CalendarParentModel } from '../src/libs/calendar/infrastructure/models/calendar-parent.model.js';
import { CalendarCancellationSourceModel } from '../src/libs/calendar/infrastructure/models/calendar-cancellation-source.model.js';
import { CalendarSpecialSettingModel } from '../src/libs/calendar/infrastructure/models/calendar-special-setting.model.js';
import { CalendarQuery } from '../src/libs/calendar/infrastructure/queries/calendar.query.js';
import { SpecialTimetableQuery } from '../src/libs/calendar/infrastructure/queries/special-timetable.query.js';
import { CalendarRepository } from '../src/libs/calendar/infrastructure/repositories/calendar.repository.js';
import { DailyTimetableReader } from '../src/libs/calendar/usecase/daily-timetable.reader.js';
import { SpecialDayReader } from '../src/libs/calendar/usecase/special-day.reader.js';
import { SpecialTimetableV3Service } from '../src/libs/calendar/usecase/special-timetable.v3.service.js';
import { TimetableSnapshotLoader } from '../src/libs/calendar/usecase/timetable-snapshot.loader.js';
import { CdnInvalidation } from '../src/core/modules/cdn-invalidation/cdn-invalidation.js';
import { SharedCache } from '../src/core/modules/shared-cache/shared-cache.js';
import { SocketSignal } from '../src/core/modules/socket-signal/socket-signal.js';
import { TripBlockCommand } from '../src/libs/trip-block/infrastructure/commands/trip-block.command.js';
import { TripBlockModel } from '../src/libs/trip-block/infrastructure/models/trip-block.model.js';
import { TripBlockQuery } from '../src/libs/trip-block/infrastructure/queries/trip-block.query.js';
import { TripSummaryQuery } from '../src/libs/trip-block/infrastructure/queries/trip-summary.query.js';
import { TripBlockV3Service } from '../src/libs/trip-block/usecase/trip-block.v3.service.js';
import { OperationModel } from '../src/libs/operation/infrastructure/models/operation.model.js';
import { OperationQuery } from '../src/libs/operation/infrastructure/queries/operation.query.js';
import { ItinerarySegmentQuery } from '../src/libs/operation/infrastructure/queries/itinerary-segment.query.js';
import { ItinerarySegmentReader } from '../src/libs/operation/usecase/itinerary-segment.reader.js';
import { OperationCurrentPositionReader } from '../src/libs/operation/usecase/operation-current-position.reader.js';
import { DaySegmentFilter } from '../src/libs/operation/usecase/day-segment.filter.js';
import { OperationV3Service } from '../src/libs/operation/usecase/operation.v3.service.js';
import { OperationCommand } from '../src/libs/operation/infrastructure/commands/operation.command.js';
import { TripCalendarCommand } from '../src/libs/trip/infrastructure/commands/trip-calendar.command.js';

// 手元の DB だけで動かす。書き込みはすべてロールバックするトランザクションの中
describe('列車の取得: 運休日つきの束ねと複数ダイヤ (e2e・手元の DB)', () => {
    const dataSource = new DataSource({ ...DataSourceConfig, logging: false });
    const repository = new CalendarRepository();
    const tripCommand = new TripCalendarCommand();
    const loader = new TimetableSnapshotLoader(repository, tripCommand);

    beforeAll(async () => {
        await dataSource.initialize();
    });

    afterAll(async () => {
        await dataSource.destroy();
    });

    async function count(table: string): Promise<number> {
        const rows: { n: string }[] = await dataSource.query(
            `SELECT count(*) AS n FROM ${table}`,
        );
        return Number(rows[0].n);
    }

    const tables = [
        'calendars',
        'calendar_dates',
        'calendar_parents',
        'calendar_special_settings',
        'calendar_cancellation_sources',
    ];
    const countAll = async () =>
        Object.fromEntries(
            await Promise.all(
                tables.map(async (t) => [t, await count(t)] as const),
            ),
        );

    it('calendarId=<定期> は運休日つきへ移した列車も返し、calendarIds に日の組を渡すと移した列車だけ外れる', async () => {
        const before = await countAll();
        const tripsBefore: { id: string; calendar_id: string }[] =
            await dataSource.query('SELECT id, calendar_id FROM trips');

        const queryRunner = dataSource.createQueryRunner();
        await queryRunner.connect();
        await queryRunner.startTransaction();
        try {
            const { manager } = queryRunner;
            const specialService = new SpecialTimetableV3Service(
                {
                    transaction: async (cb: (m: typeof manager) => unknown) =>
                        cb(manager),
                } as unknown as DataSource,
                repository,
                loader,
                tripCommand,
                new SpecialTimetableQuery(manager.getRepository(CalendarModel)),
                fakeCdnInvalidation(),
                fakeSharedCache(),
                { send: async () => undefined } as never,
                new OperationCommand(),
            );
            // 書き込みと同じトランザクションの manager で読む
            const calendarQuery = new CalendarQuery(
                manager.getRepository(CalendarModel),
                manager.getRepository(CalendarDateModel),
                manager.getRepository(CalendarParentModel),
                manager.getRepository(CalendarSpecialSettingModel),
                manager.getRepository(CalendarCancellationSourceModel),
            );
            const reader = new DailyTimetableReader(calendarQuery);
            // 列車の取得は使わない依存を呼ばないので、空の stub を型だけ付けて渡す
            const unused = <T extends object>(): T => ({}) as T;
            const passThroughCache = {
                getOrLoad: async <V>({ load }: { load: () => Promise<V> }) =>
                    load(),
            } as unknown as SharedCache;
            const tripBlockService = new TripBlockV3Service(
                unused<TripBlockCommand>(),
                new TripBlockQuery(manager.getRepository(TripBlockModel)),
                unused<ItinerarySegmentQuery>(),
                unused<SocketSignal>(),
                unused<CdnInvalidation>(),
                passThroughCache,
                calendarQuery,
                unused<OperationQuery>(),
                unused<TripSummaryQuery>(),
                unused<DataSource>(),
            );

            // 定期 R と、R の列車が 2 本以上ある block を引く
            const picked: {
                calendar_id: string;
                trip_block_id: string;
            }[] = await queryRunner.query(
                `SELECT t.calendar_id, t.trip_block_id
                 FROM trips t JOIN calendars c ON c.id = t.calendar_id
                 WHERE c.end_date IS NULL
                   AND c.start_date <= '2027-03-01'
                   AND NOT EXISTS (SELECT 1 FROM calendar_parents p WHERE p.calendar_id = c.id)
                   AND NOT EXISTS (SELECT 1 FROM calendar_special_settings s WHERE s.calendar_id = c.id)
                 GROUP BY t.calendar_id, t.trip_block_id
                 HAVING count(*) >= 2
                 ORDER BY t.calendar_id, t.trip_block_id LIMIT 1`,
            );
            expect(picked).toHaveLength(1);
            const regularId = picked[0].calendar_id;
            const blockId = picked[0].trip_block_id;
            const regular = await repository.findById(manager, regularId);
            if (!(regular instanceof RegularCalendar)) {
                throw new Error('定期でない');
            }
            const blockTrips: { id: string }[] = await queryRunner.query(
                'SELECT id FROM trips WHERE trip_block_id = $1 AND calendar_id = $2 ORDER BY id',
                [blockId, regularId],
            );
            const [movedId, ...otherIds] = blockTrips.map((t) => t.id);
            expect(otherIds.length).toBeGreaterThan(0);
            const tripDirection: { trip_direction: number }[] =
                await queryRunner.query(
                    'SELECT trip_direction FROM trips WHERE id = $1',
                    [movedId],
                );
            const direction = tripDirection[0].trip_direction;

            // R が有効な日を 1 日だけ運転日にした replace の臨時を作る
            const day = Array.from(
                { length: 14 },
                (_, i) => `2027-03-${String(i + 1).padStart(2, '0')}`,
            ).find((d) => regular.isActiveOn(d));
            if (!day) throw new Error('R が有効な日が無い');
            const special = await specialService.create({
                calendarName: 'TEST 臨時 daily-reads',
                parentCalendarIds: [regularId],
                operationMode: 'replace',
                operatingDates: [day],
            });
            await specialService.setReplacedTrips(special.id, [movedId]);
            const cancellable: { calendar_id: string }[] =
                await queryRunner.query(
                    'SELECT calendar_id FROM trips WHERE id = $1',
                    [movedId],
                );
            const cancellableId = cancellable[0].calendar_id;
            expect(cancellableId).not.toBe(regularId);

            const tripIdsOf = (
                result: { id?: unknown; trips?: unknown }[],
            ): string[] =>
                result
                    .filter((b) => b.id === blockId)
                    .flatMap((b) =>
                        ((b.trips ?? []) as { id: string }[]).map((t) => t.id),
                    );

            // calendarId=<定期>: 運休日つきへ移した 1 本も、同じ block のほかの列車も返る
            const byRegular = await tripBlockService.findManyByFilter({
                calendarId: regularId,
                tripDirection: direction,
            });
            const regularTripIds = tripIdsOf(byRegular);
            expect(regularTripIds).toContain(movedId);
            for (const id of otherIds) {
                expect(regularTripIds).toContain(id);
            }

            // その日の組を calendarIds に渡す: 移した 1 本は外れ、ほかの列車は返る
            const daily = await reader.resolve(day);
            expect(daily).not.toBeNull();
            expect(daily!.tripCalendarIds).toContain(regularId);
            expect(daily!.tripCalendarIds).toContain(special.id);
            expect(daily!.tripCalendarIds).not.toContain(cancellableId);
            const byDay = await tripBlockService.findManyByFilter({
                calendarIds: daily!.tripCalendarIds,
                tripDirection: direction,
            });
            const dayTripIds = tripIdsOf(byDay);
            expect(dayTripIds).not.toContain(movedId);
            for (const id of otherIds) {
                expect(dayTripIds).toContain(id);
            }

            // operations/active: 臨時の運転日は臨時の運用だけを返し、親の運用は返さない
            const operationRepository = manager.getRepository(OperationModel);
            const parentOperation = await operationRepository.save(
                operationRepository.create({
                    calendarId: regularId,
                    operationNumber: 'TEST-PARENT',
                }),
            );
            const specialOperation = await operationRepository.save(
                operationRepository.create({
                    calendarId: special.id,
                    operationNumber: 'TEST-SPECIAL',
                }),
            );
            const operationService = new OperationV3Service(
                new OperationQuery(operationRepository),
                unused<ItinerarySegmentReader>(),
                unused<OperationCurrentPositionReader>(),
                reader,
                unused<SpecialDayReader>(),
                unused<DaySegmentFilter>(),
            );
            const active = (await operationService.findManyActive({
                date: day,
            })) as { id: string }[];
            const activeIds = active.map((o) => o.id);
            expect(activeIds).toContain(specialOperation.id);
            expect(activeIds).not.toContain(parentOperation.id);
        } finally {
            await queryRunner.rollbackTransaction();
            await queryRunner.release();
        }

        expect(await countAll()).toEqual(before);
        // このテストが作った運用だけを見る（他の書き込みに左右されない）
        expect(
            await dataSource.query(
                "SELECT id FROM operations WHERE operation_number LIKE 'TEST-%'",
            ),
        ).toEqual([]);
        const tripsAfter: { id: string; calendar_id: string }[] =
            await dataSource.query('SELECT id, calendar_id FROM trips');
        expect(tripsAfter).toHaveLength(tripsBefore.length);
        expect(
            tripsAfter.filter(
                (t) =>
                    tripsBefore.find((b) => b.id === t.id)?.calendar_id !==
                    t.calendar_id,
            ),
        ).toEqual([]);
    }, 30_000);
});

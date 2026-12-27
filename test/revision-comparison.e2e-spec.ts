import { ConflictException } from '@nestjs/common';
import { DataSource, EntityManager, QueryRunner } from 'typeorm';
import { fakeCdnInvalidation, fakeSharedCache } from './fake-caches.js';
import { DataSourceConfig } from '../src/core/configs/database.config.js';
import { CalendarCancellationSourceModel } from '../src/libs/calendar/infrastructure/models/calendar-cancellation-source.model.js';
import { CalendarDateModel } from '../src/libs/calendar/infrastructure/models/calendar-date.model.js';
import { CalendarParentModel } from '../src/libs/calendar/infrastructure/models/calendar-parent.model.js';
import { CalendarSpecialSettingModel } from '../src/libs/calendar/infrastructure/models/calendar-special-setting.model.js';
import { CalendarModel } from '../src/libs/calendar/infrastructure/models/calendar.model.js';
import { CalendarQuery } from '../src/libs/calendar/infrastructure/queries/calendar.query.js';
import { RevisionDismissedTripCommand } from '../src/libs/calendar/infrastructure/command/revision-dismissed-trip.command.js';
import { RevisionDismissedTripQuery } from '../src/libs/calendar/infrastructure/queries/revision-dismissed-trip.query.js';
import { RevisionDismissedTripModel } from '../src/libs/calendar/infrastructure/models/revision-dismissed-trip.model.js';
import { RevisionTripQuery } from '../src/libs/trip-block/infrastructure/queries/revision-trip.query.js';
import { TripModel } from '../src/libs/trip/infrastructure/models/trip.model.js';
import { UseCaseError } from '../src/core/classes/custom-error.js';
import { CalendarDateCommand } from '../src/libs/calendar/infrastructure/command/calendar-date.command.js';
import { CalendarRepository } from '../src/libs/calendar/infrastructure/repositories/calendar.repository.js';
import { RegularTimetableV3Service } from '../src/libs/calendar/usecase/regular-timetable.v3.service.js';
import { RevisionDismissedTripsV3Service } from '../src/libs/calendar/usecase/revision-dismissed-trips.v3.service.js';
import { RevisionScopeReader } from '../src/libs/calendar/usecase/revision-scope.reader.js';
import { TimetableCommitEffects } from '../src/libs/calendar/usecase/timetable-commit-effects.js';
import { TimetableSnapshotLoader } from '../src/libs/calendar/usecase/timetable-snapshot.loader.js';
import { OperationCommand } from '../src/libs/operation/infrastructure/commands/operation.command.js';
import { OperationModel } from '../src/libs/operation/infrastructure/models/operation.model.js';
import { OperationQuery } from '../src/libs/operation/infrastructure/queries/operation.query.js';
import { TripCalendarCommand } from '../src/libs/trip/infrastructure/commands/trip-calendar.command.js';
import { TripBlockModel } from '../src/libs/trip-block/infrastructure/models/trip-block.model.js';
import { TripBlockCommand } from '../src/libs/trip-block/infrastructure/commands/trip-block.command.js';
import { TripBlockQuery } from '../src/libs/trip-block/infrastructure/queries/trip-block.query.js';
import { TripSummaryQuery } from '../src/libs/trip-block/infrastructure/queries/trip-summary.query.js';
import type { RevisionTrip } from '../src/libs/trip-block/domain/revision-comparison.js';
import { RevisionComparisonV3Service } from '../src/libs/trip-block/usecase/revision-comparison.v3.service.js';

// 手元の DB だけで動かす。書き込みはすべてロールバックするトランザクションの中
describe('改正の前後の列車の読み取り (e2e・手元の DB)', () => {
    const dataSource = new DataSource({ ...DataSourceConfig, logging: false });

    beforeAll(async () => {
        await dataSource.initialize();
    });

    afterAll(async () => {
        await dataSource.destroy();
    });

    async function inRollback(
        run: (ctx: {
            runner: QueryRunner;
            manager: EntityManager;
            query: RevisionTripQuery;
            calendarId: string;
            sourceId: string;
            /** 元の列車を複製して、新しい列車の id を返す。times も写す */
            duplicate: (
                withTimes?: boolean,
                reverse?: boolean,
            ) => Promise<string>;
            keyOf: (tripId: string) => Promise<string>;
            /** 2 番目の times 行（途中の駅）を書き換える */
            updateMiddle: (tripId: string, set: string) => Promise<void>;
        }) => Promise<void>,
    ): Promise<void> {
        const runner = dataSource.createQueryRunner();
        await runner.connect();
        await runner.startTransaction();
        try {
            const manager = runner.manager;
            const query = new RevisionTripQuery(
                manager.getRepository(TripModel),
            );
            const [{ id: calendarId }] = (await runner.query(
                `SELECT id FROM calendars c
                 WHERE c.calendar_name = '平日ダイヤ' AND c.end_date IS NULL
                   AND NOT EXISTS (SELECT 1 FROM calendar_parents p WHERE p.calendar_id = c.id)
                   AND NOT EXISTS (SELECT 1 FROM calendar_special_settings s WHERE s.calendar_id = c.id)
                 ORDER BY c.start_date DESC LIMIT 1`,
            )) as { id: string }[];
            const [{ id: sourceId }] = (await runner.query(
                `SELECT t.id FROM trips t
                 JOIN times tm ON tm.trip_id = t.id
                 WHERE t.calendar_id = $1
                 GROUP BY t.id HAVING count(*) >= 3
                 ORDER BY t.id LIMIT 1`,
                [calendarId],
            )) as { id: string }[];

            const duplicate = async (withTimes = true, reverse = false) => {
                const [{ id }] = (await runner.query(
                    `INSERT INTO trips (id, service_id, trip_number, trip_class_id, trip_name,
                        trip_direction, trip_block_id, depot_in, depot_out, calendar_id)
                     SELECT gen_random_uuid(), service_id, trip_number, trip_class_id, trip_name,
                        trip_direction, trip_block_id, depot_in, depot_out, calendar_id
                     FROM trips WHERE id = $1 RETURNING id`,
                    [sourceId],
                )) as { id: string }[];
                if (withTimes) {
                    await runner.query(
                        `INSERT INTO times (id, trip_id, station_id, stop_id, stop_sequence,
                            pickup_type, dropoff_type, arrival_days, arrival_time,
                            departure_days, departure_time)
                         SELECT gen_random_uuid(), $2, station_id, stop_id, stop_sequence,
                            pickup_type, dropoff_type, arrival_days, arrival_time,
                            departure_days, departure_time
                         FROM times WHERE trip_id = $1
                         ORDER BY stop_sequence ${reverse ? 'DESC' : 'ASC'}`,
                        [sourceId, id],
                    );
                }
                return id;
            };
            const keyOf = async (tripId: string) => {
                const trips = await query.findMany(
                    { calendarIds: [calendarId] },
                    manager,
                );
                const found = trips.find((t) => t.tripId === tripId);
                if (!found) throw new Error('列車が読めなかった');
                return found.contentKey;
            };
            const updateMiddle = async (tripId: string, set: string) => {
                await runner.query(
                    `UPDATE times SET ${set} WHERE id = (
                        SELECT id FROM times WHERE trip_id = $1
                        ORDER BY stop_sequence OFFSET 1 LIMIT 1)`,
                    [tripId],
                );
            };
            await run({
                runner,
                manager,
                query,
                calendarId,
                sourceId,
                duplicate,
                keyOf,
                updateMiddle,
            });
        } finally {
            await runner.rollbackTransaction();
            await runner.release();
        }
    }

    it('複製は元と contentKey が同じ', async () => {
        await inRollback(async ({ duplicate, keyOf, sourceId }) => {
            const copy = await duplicate();
            expect(await keyOf(copy)).toBe(await keyOf(sourceId));
        });
    });

    it('1 か所だけ変えると contentKey が変わる', async () => {
        const mutations: [string, (c: string) => string][] = [
            [
                '種別',
                () =>
                    `UPDATE trips SET trip_class_id = (SELECT id FROM trip_classes
                        WHERE id <> trips.trip_class_id LIMIT 1) WHERE id = $1`,
            ],
            [
                'depot_in',
                () => 'UPDATE trips SET depot_in = NOT depot_in WHERE id = $1',
            ],
            [
                'depot_out',
                () =>
                    'UPDATE trips SET depot_out = NOT depot_out WHERE id = $1',
            ],
        ];
        const timeMutations: [string, string][] = [
            [
                'stop_id',
                `stop_id = (SELECT id FROM stops WHERE id IS DISTINCT FROM times.stop_id LIMIT 1)`,
            ],
            ['pickup_type', 'pickup_type = pickup_type + 1'],
            ['dropoff_type', 'dropoff_type = dropoff_type + 1'],
            ['arrival_days', 'arrival_days = COALESCE(arrival_days, 0) + 1'],
            [
                'arrival_time',
                `arrival_time = CASE WHEN arrival_time IS NULL THEN time '12:00:00'
                    ELSE arrival_time + interval '1 minute' END`,
            ],
            [
                'departure_days',
                'departure_days = COALESCE(departure_days, 0) + 1',
            ],
            [
                'departure_time',
                `departure_time = CASE WHEN departure_time IS NULL THEN time '12:00:00'
                    ELSE departure_time + interval '1 minute' END`,
            ],
            [
                '駅',
                `station_id = (SELECT id FROM stations WHERE id <> times.station_id LIMIT 1)`,
            ],
        ];
        await inRollback(
            async ({ runner, duplicate, keyOf, sourceId, updateMiddle }) => {
                const original = await keyOf(sourceId);
                for (const [label, sql] of mutations) {
                    const copy = await duplicate();
                    await runner.query(sql(label), [copy]);
                    expect(await keyOf(copy), label).not.toBe(original);
                }
                for (const [label, set] of timeMutations) {
                    const copy = await duplicate();
                    await updateMiddle(copy, set);
                    expect(await keyOf(copy), label).not.toBe(original);
                }
            },
        );
    });

    it('到着だけの行と出発だけの行は contentKey が違う', async () => {
        await inRollback(async ({ duplicate, keyOf, updateMiddle }) => {
            const arrivalOnly = await duplicate();
            await updateMiddle(
                arrivalOnly,
                `arrival_days = 1, arrival_time = '12:00:00', departure_days = NULL, departure_time = NULL`,
            );
            const departureOnly = await duplicate();
            await updateMiddle(
                departureOnly,
                `departure_days = 1, departure_time = '12:00:00', arrival_days = NULL, arrival_time = NULL`,
            );
            expect(await keyOf(arrivalOnly)).not.toBe(
                await keyOf(departureOnly),
            );
        });
    });

    it('stop_sequence を +10 しても contentKey は同じ', async () => {
        await inRollback(async ({ runner, duplicate, keyOf, sourceId }) => {
            const copy = await duplicate();
            await runner.query(
                'UPDATE times SET stop_sequence = stop_sequence + 10 WHERE trip_id = $1',
                [copy],
            );
            expect(await keyOf(copy)).toBe(await keyOf(sourceId));
        });
    });

    it('firstTime は出発があれば出発、無ければ到着', async () => {
        await inRollback(
            async ({ runner, manager, query, calendarId, duplicate }) => {
                const copy = await duplicate();
                const setFirst = (set: string) =>
                    runner.query(
                        `UPDATE times SET ${set} WHERE id = (
                        SELECT id FROM times WHERE trip_id = $1
                        ORDER BY stop_sequence LIMIT 1)`,
                        [copy],
                    );
                const read = async () =>
                    (
                        await query.findMany(
                            { calendarIds: [calendarId] },
                            manager,
                        )
                    ).find((t) => t.tripId === copy)!;

                await setFirst(
                    `arrival_days = 1, arrival_time = '04:00:00', departure_days = 2, departure_time = '05:00:00'`,
                );
                expect(await read()).toMatchObject({
                    firstDays: 2,
                    firstTime: '05:00:00',
                });

                await setFirst(`departure_days = NULL, departure_time = NULL`);
                expect(await read()).toMatchObject({
                    firstDays: 1,
                    firstTime: '04:00:00',
                });
            },
        );
    });

    it('times の無い列車は始発を null にして返す', async () => {
        await inRollback(async ({ manager, query, calendarId, duplicate }) => {
            const copy = await duplicate(false);
            const found = (
                await query.findMany({ calendarIds: [calendarId] }, manager)
            ).find((t) => t.tripId === copy);
            expect(found).toMatchObject({
                firstStationId: null,
                firstDays: null,
                firstTime: null,
            });
        });
    });

    it('tripNumbers を渡すとその番号だけ返し、空なら SQL を流さず空', async () => {
        await inRollback(
            async ({ manager, query, calendarId, sourceId, duplicate }) => {
                const copy = await duplicate();
                const [{ tripNumber }] = (
                    await query.findMany({ calendarIds: [calendarId] }, manager)
                ).filter((t) => t.tripId === sourceId);
                const result = await query.findMany(
                    { calendarIds: [calendarId], tripNumbers: [tripNumber] },
                    manager,
                );
                expect(result.length).toBeGreaterThanOrEqual(2);
                expect(result.every((t) => t.tripNumber === tripNumber)).toBe(
                    true,
                );
                expect(result.map((t) => t.tripId)).toEqual(
                    expect.arrayContaining([sourceId, copy]),
                );
                // 同じ読み取りは同じ並び
                expect(
                    await query.findMany(
                        {
                            calendarIds: [calendarId],
                            tripNumbers: [tripNumber],
                        },
                        manager,
                    ),
                ).toEqual(result);

                const noSql = {
                    getRepository: () => {
                        throw new Error('SQL を流してはいけない');
                    },
                } as unknown as EntityManager;
                expect(
                    await query.findMany(
                        { calendarIds: [calendarId], tripNumbers: [] },
                        noSql,
                    ),
                ).toEqual([]);
            },
        );
    });

    it('駅の並びだけが違う列車は contentKey が違う', async () => {
        await inRollback(async ({ runner, duplicate, keyOf, sourceId }) => {
            const copy = await duplicate();
            // 先頭 2 行の stop_sequence を入れ替える（一意制約を避けて仮の値を経由する）
            const [a, b] = (await runner.query(
                `SELECT id, stop_sequence FROM times WHERE trip_id = $1
                 ORDER BY stop_sequence LIMIT 2`,
                [copy],
            )) as { id: string; stop_sequence: number }[];
            await runner.query(
                'UPDATE times SET stop_sequence = -1 WHERE id = $1',
                [a.id],
            );
            await runner.query(
                'UPDATE times SET stop_sequence = $2 WHERE id = $1',
                [b.id, a.stop_sequence],
            );
            await runner.query(
                'UPDATE times SET stop_sequence = $2 WHERE id = $1',
                [a.id, b.stop_sequence],
            );
            expect(await keyOf(copy)).not.toBe(await keyOf(sourceId));
        });
    });

    it('times を逆の順で入れても、stop_sequence が同じなら key も始発も同じ', async () => {
        await inRollback(
            async ({ manager, query, calendarId, duplicate, sourceId }) => {
                const copy = await duplicate(true, true);
                const trips = await query.findMany(
                    { calendarIds: [calendarId] },
                    manager,
                );
                const pick = (id: string) => {
                    const { contentKey, firstStationId, firstDays, firstTime } =
                        trips.find((t) => t.tripId === id)!;
                    return { contentKey, firstStationId, firstDays, firstTime };
                };
                expect(pick(copy)).toEqual(pick(sourceId));
            },
        );
    });

    it('対象外の印を読む', async () => {
        await inRollback(async ({ manager, calendarId, sourceId }) => {
            const dismissed = new RevisionDismissedTripQuery(
                manager.getRepository(RevisionDismissedTripModel),
            );
            expect(await dismissed.findTripIds(calendarId, manager)).toEqual(
                [],
            );
            await manager.query(
                'INSERT INTO revision_dismissed_trips (calendar_id, trip_id) VALUES ($1, $2)',
                [calendarId, sourceId],
            );
            expect(await dismissed.findTripIds(calendarId, manager)).toEqual([
                sourceId,
            ]);
        });
    });

    it('対象外の印を足す・戻す: 二重の追加は何もせず、無い印の取り消しは成功し、ほかのダイヤの印は残る', async () => {
        await inRollback(async ({ runner, manager, calendarId, sourceId }) => {
            const query = new RevisionDismissedTripQuery(
                manager.getRepository(RevisionDismissedTripModel),
            );
            const command = new RevisionDismissedTripCommand();
            const [{ id: otherCalendarId }] = (await runner.query(
                'SELECT id FROM calendars WHERE id <> $1 LIMIT 1',
                [calendarId],
            )) as { id: string }[];
            const count = async (id: string) =>
                (await query.findTripIds(id, manager)).length;

            await command.add(manager, calendarId, [sourceId]);
            await command.add(manager, calendarId, [sourceId]);
            expect(await query.findTripIds(calendarId, manager)).toEqual([
                sourceId,
            ]);
            await command.add(manager, calendarId, []);

            await command.add(manager, otherCalendarId, [sourceId]);
            await command.remove(manager, calendarId, [sourceId]);
            expect(await count(calendarId)).toBe(0);
            expect(await query.findTripIds(otherCalendarId, manager)).toEqual([
                sourceId,
            ]);

            // 無い印の取り消しと、空の取り消しは成功する
            await command.remove(manager, calendarId, [sourceId]);
            await command.remove(manager, calendarId, []);
            expect(await count(otherCalendarId)).toBe(1);
        });
    });

    it('findTripIdsInCalendars は渡した id のうち、そのダイヤの列車だけを返す', async () => {
        await inRollback(async ({ runner, manager, calendarId, sourceId }) => {
            const query = new RevisionDismissedTripQuery(
                manager.getRepository(RevisionDismissedTripModel),
            );
            const [{ id: otherTripId }] = (await runner.query(
                'SELECT id FROM trips WHERE calendar_id <> $1 LIMIT 1',
                [calendarId],
            )) as { id: string }[];
            const missing = '99999999-9999-4999-8999-999999999999';
            const found = await query.findTripIdsInCalendars(
                {
                    tripIds: [sourceId, otherTripId, missing],
                    calendarIds: [calendarId],
                },
                manager,
            );
            expect(found).toEqual([sourceId]);
            expect(
                await query.findTripIdsInCalendars(
                    { tripIds: [], calendarIds: [calendarId] },
                    manager,
                ),
            ).toEqual([]);
            expect(
                await query.findTripIdsInCalendars(
                    { tripIds: [sourceId], calendarIds: [] },
                    manager,
                ),
            ).toEqual([]);
        });
    });

    it('今の平日の定期（2026-03-14）と運休日つきの子を読む件数と時間', async () => {
        await inRollback(async ({ runner, manager, query }) => {
            const [{ id }] = (await runner.query(
                `SELECT id FROM calendars c
                 WHERE c.calendar_name = '平日ダイヤ' AND c.start_date = '2026-03-14'
                   AND NOT EXISTS (SELECT 1 FROM calendar_parents p WHERE p.calendar_id = c.id)
                   AND NOT EXISTS (SELECT 1 FROM calendar_special_settings s WHERE s.calendar_id = c.id)
                 LIMIT 1`,
            )) as { id: string }[];
            const calendarQuery = new CalendarQuery(
                manager.getRepository(CalendarModel),
                manager.getRepository(CalendarDateModel),
                manager.getRepository(CalendarParentModel),
                manager.getRepository(CalendarSpecialSettingModel),
                manager.getRepository(CalendarCancellationSourceModel),
            );
            const children = await calendarQuery.findChildCalendarIds(
                { parentCalendarId: id, kinds: ['cancellable'] },
                manager,
            );
            const started = Date.now();
            const trips = await query.findMany(
                { calendarIds: [id, ...children] },
                manager,
            );
            console.log(
                `findMany: ${trips.length} 行・${Date.now() - started} ms・子 ${children.length}`,
            );
            expect(trips.length).toBeGreaterThan(0);
            expect(new Set(trips.map((t) => t.tripId)).size).toBe(trips.length);
        });
    });
});

// 改正 2027-03-13 を作り、service を組んで流す。書き込みはすべてロールバックするトランザクションの中。
// 手元の写しの今の組は 2026-03-14 始まりで、今日が 2027-03-13 より前であることが前提
describe('前のダイヤとの照合を通しで流す (e2e・手元の DB)', () => {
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

    const tables = [
        'trips',
        'times',
        'trip_blocks',
        'calendars',
        'revision_dismissed_trips',
    ];
    async function counts(runner?: QueryRunner) {
        const result: Record<string, number> = {};
        for (const table of tables) {
            const rows = (await (runner ?? dataSource).query(
                `SELECT count(*) AS n FROM ${table}`,
            )) as { n: string }[];
            result[table] = Number(rows[0].n);
        }
        return result;
    }

    interface Ctx {
        runner: QueryRunner;
        service: RevisionComparisonV3Service;
        dismissed: RevisionDismissedTripsV3Service;
        previousId: string;
        calendarId: string;
        previousTrips: RevisionTrip[];
        /** 前のダイヤの列車の数え方（番号と向きごと） */
        numberCount: Map<string, number>;
        blocks: Map<string, RevisionTrip[]>;
        statusOf: (
            tripBlockId: string,
            tripDirection: number,
        ) => Promise<string | undefined>;
        countTripsOf: (calendarId: string) => Promise<number>;
    }

    /** 今の平日の組から改正 2027-03-13 を作り、その中で run を流す。最後にロールバックする */
    async function inRevision(run: (ctx: Ctx) => Promise<void>): Promise<void> {
        const before = await counts();
        const runner = dataSource.createQueryRunner();
        await runner.connect();
        await runner.startTransaction();
        try {
            const { manager } = runner;
            const cdn = fakeCdnInvalidation();
            const shared = fakeSharedCache();
            const socket = { send: async () => undefined } as never;
            const txDataSource = {
                // 外側のロールバックするトランザクションに乗る
                transaction: async (cb: (m: typeof manager) => unknown) =>
                    cb(manager),
            } as unknown as DataSource;
            const regular = new RegularTimetableV3Service(
                txDataSource,
                repository,
                loader,
                tripCommand,
                new OperationCommand(),
                new CalendarDateCommand(),
                new TimetableCommitEffects(cdn, shared, socket),
            );
            const calendarQuery = new CalendarQuery(
                manager.getRepository(CalendarModel),
                manager.getRepository(CalendarDateModel),
                manager.getRepository(CalendarParentModel),
                manager.getRepository(CalendarSpecialSettingModel),
                manager.getRepository(CalendarCancellationSourceModel),
            );
            const scopeReader = new RevisionScopeReader(calendarQuery);
            const tripQuery = new RevisionTripQuery(
                manager.getRepository(TripModel),
            );
            const dismissedQuery = new RevisionDismissedTripQuery(
                manager.getRepository(RevisionDismissedTripModel),
            );
            const service = new RevisionComparisonV3Service(
                scopeReader,
                tripQuery,
                dismissedQuery,
                new TripSummaryQuery(manager.getRepository(TripModel)),
                new TripBlockQuery(manager.getRepository(TripBlockModel)),
                new TripBlockCommand(manager.getRepository(TripBlockModel)),
                new OperationQuery(manager.getRepository(OperationModel)),
                cdn,
                shared,
                socket,
                txDataSource,
            );
            const dismissed = new RevisionDismissedTripsV3Service(
                txDataSource,
                scopeReader,
                dismissedQuery,
                new RevisionDismissedTripCommand(),
            );

            const result = await regular.createRevision({
                startDate: '2027-03-13',
                copyOperations: true,
                copyHolidays: true,
            });
            const wk = result.created.find((c) => c.dayPattern === 'weekday')!;
            const calendarId = wk.calendarId;
            const scope = await scopeReader.read(calendarId, manager);
            const previousTrips = await tripQuery.findMany(
                { calendarIds: scope.previous!.calendarIds },
                manager,
            );
            const numberCount = new Map<string, number>();
            const blocks = new Map<string, RevisionTrip[]>();
            for (const t of previousTrips) {
                const key = `${t.tripNumber}/${t.tripDirection}`;
                numberCount.set(key, (numberCount.get(key) ?? 0) + 1);
                const list = blocks.get(t.tripBlockId) ?? [];
                list.push(t);
                blocks.set(t.tripBlockId, list);
            }
            await run({
                runner,
                service,
                dismissed,
                previousId: scope.previous!.calendarId,
                calendarId,
                previousTrips,
                numberCount,
                blocks,
                statusOf: async (tripBlockId, tripDirection) =>
                    (
                        await service.find({ calendarId, tripDirection })
                    ).groups.find((g) => g.tripBlockId === tripBlockId)?.status,
                countTripsOf: async (id) =>
                    Number(
                        (
                            (await runner.query(
                                'SELECT count(*) AS n FROM trips WHERE calendar_id = $1',
                                [id],
                            )) as { n: string }[]
                        )[0].n,
                    ),
            });
        } finally {
            await runner.rollbackTransaction();
            await runner.release();
        }
        expect(await counts()).toEqual(before);
    }

    const keyOf = (t: RevisionTrip) => `${t.tripNumber}/${t.tripDirection}`;
    const startOf = (t: RevisionTrip) =>
        t.firstDays === null || t.firstTime === null
            ? null
            : `${String(t.firstDays).padStart(2, '0')} ${t.firstTime}`;

    /** 番号が重ならない 1 本だけのグループを、始発の時刻のあるものから id の順に n 個選ぶ */
    function pickSingletons(ctx: Ctx, n: number): RevisionTrip[] {
        const picked = [...ctx.blocks.values()]
            .filter(
                (b) =>
                    b.length === 1 &&
                    ctx.numberCount.get(keyOf(b[0])) === 1 &&
                    startOf(b[0]) !== null,
            )
            .map((b) => b[0])
            .sort((a, b) => a.tripBlockId.localeCompare(b.tripBlockId))
            .slice(0, n);
        if (picked.length < n) throw new Error('1 本のグループが足りない');
        return picked;
    }

    /** 番号が重ならない、2 本以上のグループ */
    function pickMulti(ctx: Ctx): RevisionTrip[] {
        const found = [...ctx.blocks.values()]
            .filter(
                (b) =>
                    b.length >= 2 &&
                    b.every((t) => ctx.numberCount.get(keyOf(t)) === 1),
            )
            .sort((a, b) =>
                a[0].tripBlockId.localeCompare(b[0].tripBlockId),
            )[0];
        if (!found) throw new Error('2 本以上のグループが無い');
        return found;
    }

    const copyOf = (trips: RevisionTrip[], calendarId: string) => ({
        calendarId,
        trips: trips.map((t) => ({ tripId: t.tripId, operationId: null })),
    });

    it('最初は全グループが remaining で、1 グループを写すと same・二重に写すと 409', async () => {
        await inRevision(async (ctx) => {
            const { service, calendarId, previousId } = ctx;
            const total = new Set<string>();
            for (const direction of [0, 1]) {
                const result = await service.find({
                    calendarId,
                    tripDirection: direction,
                });
                expect(result.previousCalendar?.calendarId).toBe(previousId);
                expect(result.addedTrips).toEqual([]);
                expect(result.groups.length).toBeGreaterThan(0);
                for (const g of result.groups) {
                    expect(g.status).toBe('remaining');
                    total.add(g.tripBlockId);
                }
            }
            expect(total.size).toBe(ctx.blocks.size);

            const [single] = pickSingletons(ctx, 1);
            const before = await ctx.countTripsOf(calendarId);
            const created = await service.copy({
                tripBlockId: single.tripBlockId,
                dto: copyOf([single], calendarId),
            });
            expect(created.trips).toHaveLength(1);
            expect(await ctx.countTripsOf(calendarId)).toBe(before + 1);
            expect(
                await ctx.statusOf(single.tripBlockId, single.tripDirection),
            ).toBe('same');

            // 写した列車は、前と同じ contentKey
            const copied = (
                await new RevisionTripQuery(
                    ctx.runner.manager.getRepository(TripModel),
                ).findMany({ calendarIds: [calendarId] }, ctx.runner.manager)
            ).find((t) => t.tripId === created.trips![0].id)!;
            expect(copied.contentKey).toBe(single.contentKey);

            await expect(
                service.copy({
                    tripBlockId: single.tripBlockId,
                    dto: copyOf([single], calendarId),
                }),
            ).rejects.toBeInstanceOf(ConflictException);
            expect(await ctx.countTripsOf(calendarId)).toBe(before + 1);
        });
    }, 180_000);

    it('写したグループの列車は、元と項目ごとに同じで、id だけが新しい', async () => {
        await inRevision(async (ctx) => {
            const { service, runner, calendarId, previousId } = ctx;
            const group = pickMulti(ctx);
            const created = await service.copy({
                tripBlockId: group[0].tripBlockId,
                dto: copyOf(group, calendarId),
            });
            expect(created.trips).toHaveLength(group.length);
            expect(created.id).not.toBe(group[0].tripBlockId);
            expect(
                await ctx.statusOf(
                    group[0].tripBlockId,
                    group[0].tripDirection,
                ),
            ).toBe('same');

            const tripRows = async (ids: string[]) =>
                (await runner.query(
                    `SELECT id, service_id, trip_number, trip_class_id, trip_name,
                        trip_direction, depot_in, depot_out, calendar_id, trip_block_id
                     FROM trips WHERE id = ANY($1) ORDER BY trip_number, trip_direction`,
                    [ids],
                )) as Record<string, unknown>[];
            const timeRows = async (tripId: string) =>
                (await runner.query(
                    `SELECT id, station_id, stop_id, stop_sequence, pickup_type,
                        dropoff_type, arrival_days, arrival_time::text AS arrival_time,
                        departure_days, departure_time::text AS departure_time
                     FROM times WHERE trip_id = $1 ORDER BY stop_sequence`,
                    [tripId],
                )) as Record<string, unknown>[];

            const originals = await tripRows(group.map((t) => t.tripId));
            const copies = await tripRows(created.trips!.map((t) => t.id));
            expect(copies).toHaveLength(originals.length);
            const strip = (row: Record<string, unknown>) => {
                const {
                    id: _id,
                    calendar_id: _calendar,
                    trip_block_id: _block,
                    ...rest
                } = row;
                return rest;
            };
            for (const [i, original] of originals.entries()) {
                const copy = copies[i];
                expect(strip(copy)).toEqual(strip(original));
                expect(original.calendar_id).toBe(previousId);
                expect(copy.calendar_id).toBe(calendarId);
                expect(copy.id).not.toBe(original.id);
                expect(copy.trip_block_id).toBe(created.id);
                expect(original.trip_block_id).toBe(group[0].tripBlockId);

                const originalTimes = await timeRows(original.id as string);
                const copyTimes = await timeRows(copy.id as string);
                expect(originalTimes.length).toBeGreaterThanOrEqual(2);
                const stripTime = ({
                    id: _id,
                    ...rest
                }: Record<string, unknown>) => rest;
                expect(copyTimes.map(stripTime)).toEqual(
                    originalTimes.map(stripTime),
                );
                const originalIds = new Set(originalTimes.map((r) => r.id));
                expect(copyTimes.every((r) => !originalIds.has(r.id))).toBe(
                    true,
                );
            }
        });
    }, 180_000);

    it('同じ番号の 2 本が別々のグループにあるとき、遅いほうだけ写すと遅いほうが same・早いほうが remaining', async () => {
        await inRevision(async (ctx) => {
            const { service, calendarId } = ctx;
            const byKey = new Map<string, RevisionTrip[]>();
            for (const t of ctx.previousTrips) {
                const list = byKey.get(keyOf(t)) ?? [];
                list.push(t);
                byKey.set(keyOf(t), list);
            }
            // 2 本だけ・別々の 1 本のグループ・内容が違い・始発の時刻が違う組を、手元の DB から 1 組引く
            const pair = [...byKey.values()]
                .filter(
                    (list) =>
                        list.length === 2 &&
                        list[0].tripBlockId !== list[1].tripBlockId &&
                        ctx.blocks.get(list[0].tripBlockId)!.length === 1 &&
                        ctx.blocks.get(list[1].tripBlockId)!.length === 1 &&
                        list[0].contentKey !== list[1].contentKey &&
                        startOf(list[0]) !== null &&
                        startOf(list[1]) !== null &&
                        startOf(list[0]) !== startOf(list[1]),
                )
                .sort((a, b) => a[0].tripId.localeCompare(b[0].tripId))[0];
            if (!pair) throw new Error('条件に合う組が手元の DB に無い');
            const [early, late] = [...pair].sort((a, b) =>
                startOf(a)!.localeCompare(startOf(b)!),
            );
            const direction = early.tripDirection;
            console.log(
                `番号 ${early.tripNumber}・向き ${direction}: 早 ${startOf(early)}・遅 ${startOf(late)}`,
            );

            await service.copy({
                tripBlockId: late.tripBlockId,
                dto: copyOf([late], calendarId),
            });
            expect(await ctx.statusOf(late.tripBlockId, direction)).toBe(
                'same',
            );
            expect(await ctx.statusOf(early.tripBlockId, direction)).toBe(
                'remaining',
            );

            // 続けて早いほうを写すと、両方 same
            await service.copy({
                tripBlockId: early.tripBlockId,
                dto: copyOf([early], calendarId),
            });
            expect(await ctx.statusOf(late.tripBlockId, direction)).toBe(
                'same',
            );
            expect(await ctx.statusOf(early.tripBlockId, direction)).toBe(
                'same',
            );

            // 遅いほうをもう一度写すと 409 で、増えない
            const count = await ctx.countTripsOf(calendarId);
            await expect(
                service.copy({
                    tripBlockId: late.tripBlockId,
                    dto: copyOf([late], calendarId),
                }),
            ).rejects.toBeInstanceOf(ConflictException);
            expect(await ctx.countTripsOf(calendarId)).toBe(count);
        });
    }, 180_000);

    it('対象外にすると dismissed・同じ印の追加は成功・戻すと remaining・同じ id を add と remove に入れると印は残る', async () => {
        await inRevision(async (ctx) => {
            const { service, dismissed, calendarId } = ctx;
            const [a, b] = pickSingletons(ctx, 2);
            const marks = async () =>
                (
                    (await ctx.runner.query(
                        'SELECT trip_id FROM revision_dismissed_trips WHERE calendar_id = $1 ORDER BY trip_id',
                        [calendarId],
                    )) as { trip_id: string }[]
                ).map((r) => r.trip_id);

            await dismissed.update(calendarId, { add: [a.tripId], remove: [] });
            expect(await ctx.statusOf(a.tripBlockId, a.tripDirection)).toBe(
                'dismissed',
            );
            expect(await marks()).toEqual([a.tripId]);

            // 同じ印をもう一度足しても成功
            await dismissed.update(calendarId, { add: [a.tripId], remove: [] });
            expect(await marks()).toEqual([a.tripId]);
            expect(await ctx.statusOf(a.tripBlockId, a.tripDirection)).toBe(
                'dismissed',
            );

            // 同じ id が add と remove にあれば、印は残る（印がある状態でも、無い状態でも）
            await dismissed.update(calendarId, {
                add: [a.tripId],
                remove: [a.tripId],
            });
            expect(await marks()).toEqual([a.tripId]);
            await dismissed.update(calendarId, {
                add: [b.tripId],
                remove: [b.tripId],
            });
            expect(await marks()).toEqual([a.tripId, b.tripId].sort());
            expect(await ctx.statusOf(b.tripBlockId, b.tripDirection)).toBe(
                'dismissed',
            );

            // 戻すと remaining
            await dismissed.update(calendarId, {
                add: [],
                remove: [a.tripId, b.tripId],
            });
            expect(await marks()).toEqual([]);
            expect(await ctx.statusOf(a.tripBlockId, a.tripDirection)).toBe(
                'remaining',
            );

            // 対象外にした列車を写そうとすると 409
            await dismissed.update(calendarId, { add: [a.tripId], remove: [] });
            await expect(
                service.copy({
                    tripBlockId: a.tripBlockId,
                    dto: copyOf([a], calendarId),
                }),
            ).rejects.toBeInstanceOf(ConflictException);

            // 前のダイヤに無い列車は 422（UseCaseError）で、何も書かない
            const other = (await ctx.runner.query(
                'SELECT id FROM trips WHERE calendar_id <> $1 LIMIT 1',
                [ctx.previousId],
            )) as { id: string }[];
            await expect(
                dismissed.update(calendarId, {
                    add: [other[0].id],
                    remove: [],
                }),
            ).rejects.toBeInstanceOf(UseCaseError);
            expect(await marks()).toEqual([a.tripId]);
        });
    }, 180_000);

    it('運休日つきの子のグループも照合に含まれ、写すと新しい定期のダイヤに入る', async () => {
        await inRevision(async (ctx) => {
            const { service, runner, calendarId, previousId } = ctx;
            // 手元の DB には、平日の定期の下に運休日つきのダイヤが無いので、この中で作る
            const [{ id: childId }] = (await runner.query(
                `INSERT INTO calendars (id, service_id, calendar_name, sunday, monday, tuesday,
                    wednesday, thursday, friday, saturday, start_date, end_date)
                 SELECT gen_random_uuid(), service_id, '平日ダイヤ（試験用の運休日つき）', sunday, monday,
                    tuesday, wednesday, thursday, friday, saturday, start_date, end_date
                 FROM calendars WHERE id = $1 RETURNING id`,
                [previousId],
            )) as { id: string }[];
            await runner.query(
                `INSERT INTO calendar_parents (id, calendar_id, parent_calendar_id)
                 VALUES (gen_random_uuid(), $1, $2)`,
                [childId, previousId],
            );
            const [single] = pickSingletons(ctx, 1);
            // グループを子へ移す。子にしか無いので、含まれていれば子の列車が照合に出る
            await runner.query(
                'UPDATE trips SET calendar_id = $1 WHERE trip_block_id = $2',
                [childId, single.tripBlockId],
            );

            const found = await service.find({
                calendarId,
                tripDirection: single.tripDirection,
            });
            const group = found.groups.find(
                (g) => g.tripBlockId === single.tripBlockId,
            );
            expect(found.previousCalendar?.calendarId).toBe(previousId);
            expect(group?.status).toBe('remaining');
            expect(group?.trips.map((t) => t.previous.tripId)).toEqual([
                single.tripId,
            ]);

            const created = await service.copy({
                tripBlockId: single.tripBlockId,
                dto: copyOf([single], calendarId),
            });
            // 写し先は子でなく、新しい定期のダイヤ
            expect(created.trips![0].calendarId).toBe(calendarId);
            expect(await ctx.countTripsOf(calendarId)).toBe(1);
            expect(await ctx.countTripsOf(childId)).toBe(1);
            expect(
                await ctx.statusOf(single.tripBlockId, single.tripDirection),
            ).toBe('same');

            // 二重に写すと 409
            await expect(
                service.copy({
                    tripBlockId: single.tripBlockId,
                    dto: copyOf([single], calendarId),
                }),
            ).rejects.toBeInstanceOf(ConflictException);
            expect(await ctx.countTripsOf(calendarId)).toBe(1);
        });
    }, 180_000);
});

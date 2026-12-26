import { DataSource, EntityManager, QueryRunner } from 'typeorm';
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

import { ConflictException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { DataSourceConfig } from '../src/core/configs/database.config.js';
import { CalendarCancellationSourceModel } from '../src/libs/calendar/infrastructure/models/calendar-cancellation-source.model.js';
import { CalendarDateModel } from '../src/libs/calendar/infrastructure/models/calendar-date.model.js';
import { CalendarParentModel } from '../src/libs/calendar/infrastructure/models/calendar-parent.model.js';
import { CalendarSpecialSettingModel } from '../src/libs/calendar/infrastructure/models/calendar-special-setting.model.js';
import { CalendarModel } from '../src/libs/calendar/infrastructure/models/calendar.model.js';
import { RevisionDismissedTripModel } from '../src/libs/calendar/infrastructure/models/revision-dismissed-trip.model.js';
import { CalendarQuery } from '../src/libs/calendar/infrastructure/queries/calendar.query.js';
import { RevisionDismissedTripQuery } from '../src/libs/calendar/infrastructure/queries/revision-dismissed-trip.query.js';
import { RevisionScopeReader } from '../src/libs/calendar/usecase/revision-scope.reader.js';
import { OperationModel } from '../src/libs/operation/infrastructure/models/operation.model.js';
import { OperationQuery } from '../src/libs/operation/infrastructure/queries/operation.query.js';
import { TripModel } from '../src/libs/trip/infrastructure/models/trip.model.js';
import { TripBlockCommand } from '../src/libs/trip-block/infrastructure/commands/trip-block.command.js';
import { TripBlockModel } from '../src/libs/trip-block/infrastructure/models/trip-block.model.js';
import { RevisionTripQuery } from '../src/libs/trip-block/infrastructure/queries/revision-trip.query.js';
import { TripBlockQuery } from '../src/libs/trip-block/infrastructure/queries/trip-block.query.js';
import { TripSummaryQuery } from '../src/libs/trip-block/infrastructure/queries/trip-summary.query.js';
import { RevisionComparisonV3Service } from '../src/libs/trip-block/usecase/revision-comparison.v3.service.js';

// 2 つの接続で同時に写す。実際にコミットするので、手元の DB（localhost / 127.0.0.1）でしか動かさない。
// 作るのは名前が REVCMP-TEST のダイヤと、番号が REVCMP-T の列車だけで、終わりに必ず消す。
// ダイヤの日付は 1900 年。実際のダイヤは 2015 年以降なので、どの実ダイヤの「今の組」にも
// 「前の組」にもならない（いちばん古い実ダイヤの前の組だけは、試験の間 REVCMP-TEST の新しい側になる）。
// 終了日も入れてあるので、end_date IS NULL で今の組を探す処理にも入らない
describe('前のダイヤへの写しの競り合い (e2e・手元の DB・コミットあり)', () => {
    const url = new URL(process.env.DATABASE_URL ?? 'postgres://invalid');
    const dsA = new DataSource({ ...DataSourceConfig, logging: false });
    const dsB = new DataSource({ ...DataSourceConfig, logging: false });
    const rounds = 3;
    const tables = [
        'trips',
        'times',
        'trip_blocks',
        'calendars',
        'revision_dismissed_trips',
    ];

    async function counts() {
        const result: Record<string, number> = {};
        for (const table of tables) {
            const rows = (await dsA.query(
                `SELECT count(*) AS n FROM ${table}`,
            )) as { n: string }[];
            result[table] = Number(rows[0].n);
        }
        return result;
    }

    /** この試験が作ったものだけを消す（コピーが作った列車・グループも、番号で拾う） */
    async function cleanup() {
        await dsA.transaction(async (m) => {
            const calendars = (
                (await m.query(
                    "SELECT id FROM calendars WHERE calendar_name LIKE 'REVCMP-TEST%'",
                )) as { id: string }[]
            ).map((r) => r.id);
            const trips = (
                (await m.query(
                    "SELECT id, trip_block_id FROM trips WHERE calendar_id = ANY($1) OR trip_number LIKE 'REVCMP-T%'",
                    [calendars],
                )) as { id: string; trip_block_id: string }[]
            ).map((r) => r);
            const tripIds = trips.map((t) => t.id);
            const blockIds = [...new Set(trips.map((t) => t.trip_block_id))];
            await m.query(
                'DELETE FROM revision_dismissed_trips WHERE calendar_id = ANY($1) OR trip_id = ANY($2)',
                [calendars, tripIds],
            );
            await m.query('DELETE FROM times WHERE trip_id = ANY($1)', [
                tripIds,
            ]);
            await m.query('DELETE FROM trips WHERE id = ANY($1)', [tripIds]);
            await m.query('DELETE FROM trip_blocks WHERE id = ANY($1)', [
                blockIds,
            ]);
            await m.query('DELETE FROM calendars WHERE id = ANY($1)', [
                calendars,
            ]);
        });
    }

    function build(dataSource: DataSource) {
        const noop = { invalidate: async () => undefined } as never;
        const calendarQuery = new CalendarQuery(
            dataSource.getRepository(CalendarModel),
            dataSource.getRepository(CalendarDateModel),
            dataSource.getRepository(CalendarParentModel),
            dataSource.getRepository(CalendarSpecialSettingModel),
            dataSource.getRepository(CalendarCancellationSourceModel),
        );
        return new RevisionComparisonV3Service(
            new RevisionScopeReader(calendarQuery),
            new RevisionTripQuery(dataSource.getRepository(TripModel)),
            new RevisionDismissedTripQuery(
                dataSource.getRepository(RevisionDismissedTripModel),
            ),
            new TripSummaryQuery(dataSource.getRepository(TripModel)),
            new TripBlockQuery(dataSource.getRepository(TripBlockModel)),
            new TripBlockCommand(dataSource.getRepository(TripBlockModel)),
            new OperationQuery(dataSource.getRepository(OperationModel)),
            noop,
            noop,
            { send: async () => undefined } as never,
            dataSource,
        );
    }

    beforeAll(async () => {
        // 書き込む前に接続先を確かめる。手元でなければ何も書かずに落とす
        if (!['localhost', '127.0.0.1'].includes(url.hostname)) {
            throw new Error(
                `手元の DB でないので流さない（host: ${url.hostname}）`,
            );
        }
        await dsA.initialize();
        await dsB.initialize();
    });

    afterAll(async () => {
        if (dsA.isInitialized) await dsA.destroy();
        if (dsB.isInitialized) await dsB.destroy();
    });

    it('同じグループを 2 つの接続で同時に写すと、成功 1・409 が 1 で、新しいグループは 1 つだけ', async () => {
        await cleanup();
        const before = await counts();
        try {
            const calendarSql = (name: string, date: string) =>
                dsA.query(
                    `INSERT INTO calendars (id, service_id, calendar_name, sunday, monday, tuesday,
                        wednesday, thursday, friday, saturday, start_date, end_date)
                     SELECT gen_random_uuid(), service_id, $1, sunday, monday, tuesday,
                        wednesday, thursday, friday, saturday, $2::date, $2::date
                     FROM calendars
                     WHERE calendar_name = '平日ダイヤ' AND end_date IS NULL
                     ORDER BY start_date DESC LIMIT 1 RETURNING id, service_id`,
                    [name, date],
                ) as Promise<{ id: string; service_id: string }[]>;
            const [previous] = await calendarSql(
                'REVCMP-TEST 前の平日',
                '1900-01-01',
            );
            const [current] = await calendarSql(
                'REVCMP-TEST 新しい平日',
                '1900-01-02',
            );

            // 時刻の元にする実際の列車（駅・種別を借りる）
            const [source] = (await dsA.query(
                `SELECT t.id, t.trip_class_id FROM trips t
                 JOIN times tm ON tm.trip_id = t.id
                 GROUP BY t.id HAVING count(*) >= 3
                 ORDER BY t.id LIMIT 1`,
            )) as { id: string; trip_class_id: string }[];

            const groups: { blockId: string; tripId: string }[] = [];
            for (let i = 1; i <= rounds; i++) {
                const [{ id: blockId }] = (await dsA.query(
                    'INSERT INTO trip_blocks (id) VALUES (gen_random_uuid()) RETURNING id',
                )) as { id: string }[];
                const [{ id: tripId }] = (await dsA.query(
                    `INSERT INTO trips (id, service_id, trip_number, trip_class_id, trip_name,
                        trip_direction, trip_block_id, depot_in, depot_out, calendar_id)
                     VALUES (gen_random_uuid(), $1, $2, $3, 'REVCMP-TEST', 0, $4, false, false, $5)
                     RETURNING id`,
                    [
                        previous.service_id,
                        `REVCMP-T${i}`,
                        source.trip_class_id,
                        blockId,
                        previous.id,
                    ],
                )) as { id: string }[];
                await dsA.query(
                    `INSERT INTO times (id, trip_id, station_id, stop_id, stop_sequence,
                        pickup_type, dropoff_type, arrival_days, arrival_time,
                        departure_days, departure_time)
                     SELECT gen_random_uuid(), $2, station_id, stop_id, stop_sequence,
                        pickup_type, dropoff_type, arrival_days, arrival_time,
                        departure_days, departure_time
                     FROM times WHERE trip_id = $1`,
                    [source.id, tripId],
                );
                groups.push({ blockId, tripId });
            }

            const serviceA = build(dsA);
            const serviceB = build(dsB);

            for (const [i, group] of groups.entries()) {
                const dto = {
                    calendarId: current.id,
                    trips: [{ tripId: group.tripId, operationId: null }],
                };
                // 順を入れ替えて、どちらの接続が先でも同じになることを見る
                const [first, second] =
                    i % 2 === 0 ? [serviceA, serviceB] : [serviceB, serviceA];
                const results = await Promise.allSettled([
                    first.copy({ tripBlockId: group.blockId, dto }),
                    second.copy({ tripBlockId: group.blockId, dto }),
                ]);
                const fulfilled = results.filter(
                    (r) => r.status === 'fulfilled',
                );
                const rejected = results.filter((r) => r.status === 'rejected');
                expect(fulfilled, `round ${i + 1}`).toHaveLength(1);
                expect(rejected, `round ${i + 1}`).toHaveLength(1);
                expect(
                    (rejected[0] as PromiseRejectedResult).reason,
                ).toBeInstanceOf(ConflictException);

                const copied = (await dsA.query(
                    'SELECT id, trip_block_id FROM trips WHERE calendar_id = $1 AND trip_number = $2',
                    [current.id, `REVCMP-T${i + 1}`],
                )) as { id: string; trip_block_id: string }[];
                expect(copied, `round ${i + 1}`).toHaveLength(1);
                expect(copied[0].trip_block_id).not.toBe(group.blockId);
            }

            // 新しいグループは、ちょうど rounds 個で、それぞれ times も写っている
            const blocks = (await dsA.query(
                `SELECT t.trip_block_id, count(DISTINCT t.id) AS trips, count(tm.id) AS times
                 FROM trips t LEFT JOIN times tm ON tm.trip_id = t.id
                 WHERE t.calendar_id = $1 GROUP BY t.trip_block_id`,
                [current.id],
            )) as { trips: string; times: string }[];
            expect(blocks).toHaveLength(rounds);
            expect(blocks.every((b) => Number(b.trips) === 1)).toBe(true);
            expect(blocks.every((b) => Number(b.times) >= 3)).toBe(true);

            // 写し終えたあとの照合は、どちらの接続から読んでも same
            for (const service of [serviceA, serviceB]) {
                const result = await service.find({
                    calendarId: current.id,
                    tripDirection: 0,
                });
                expect(result.previousCalendar?.calendarId).toBe(previous.id);
                expect(result.groups.map((g) => g.status)).toEqual(
                    Array(rounds).fill('same'),
                );
            }
        } finally {
            await cleanup();
        }
        expect(await counts()).toEqual(before);
    }, 120_000);
});

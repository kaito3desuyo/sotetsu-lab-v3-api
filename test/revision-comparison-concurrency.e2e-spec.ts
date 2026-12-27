import { ConflictException } from '@nestjs/common';
import { DataSource, QueryRunner } from 'typeorm';
import { fakeCdnInvalidation, fakeSharedCache } from './fake-caches.js';
import { DataSourceConfig } from '../src/core/configs/database.config.js';
import { CalendarCancellationSourceModel } from '../src/libs/calendar/infrastructure/models/calendar-cancellation-source.model.js';
import { CalendarDateModel } from '../src/libs/calendar/infrastructure/models/calendar-date.model.js';
import { CalendarParentModel } from '../src/libs/calendar/infrastructure/models/calendar-parent.model.js';
import { CalendarSpecialSettingModel } from '../src/libs/calendar/infrastructure/models/calendar-special-setting.model.js';
import { CalendarModel } from '../src/libs/calendar/infrastructure/models/calendar.model.js';
import { RevisionDismissedTripModel } from '../src/libs/calendar/infrastructure/models/revision-dismissed-trip.model.js';
import { CalendarQuery } from '../src/libs/calendar/infrastructure/queries/calendar.query.js';
import { RevisionDismissedTripQuery } from '../src/libs/calendar/infrastructure/queries/revision-dismissed-trip.query.js';
import { lockTimetableWrites } from '../src/libs/calendar/usecase/timetable-write-lock.js';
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
// 終了日も入れてあるので、end_date IS NULL で今の組を探す処理にも入らない。
// 2 つの写しが本当に重なることを、3 本目の接続でロックを握って確かめる。握ったまま 2 つの写しを始め、
// どちらも待っている（pg_locks に granted = false で出る）のを見てから離す。順に流しても同じ結果になるのを避けるため
describe('前のダイヤへの写しの競り合い (e2e・手元の DB・コミットあり)', () => {
    const url = new URL(process.env.DATABASE_URL ?? 'postgres://invalid');
    const dsA = new DataSource({ ...DataSourceConfig, logging: false });
    const dsB = new DataSource({ ...DataSourceConfig, logging: false });
    // ロックを握る役。写しの 2 本とは別の接続
    const dsC = new DataSource({ ...DataSourceConfig, logging: false });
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
        const cdn = fakeCdnInvalidation();
        const shared = fakeSharedCache();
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
            cdn,
            shared,
            { send: async () => undefined } as never,
            dataSource,
        );
    }

    // node-postgres は ?host=・?hostaddr= で接続先を上書きできるので、付いていれば手元と判定できない
    function assertLocal() {
        const forbidden = ['host', 'hostaddr'].filter((k) =>
            url.searchParams.has(k),
        );
        if (forbidden.length > 0) {
            throw new Error(
                `接続先を上書きするパラメータ（${forbidden.join('・')}）があるので流さない`,
            );
        }
        if (!['localhost', '127.0.0.1'].includes(url.hostname)) {
            throw new Error(
                `手元の DB でないので流さない（host: ${url.hostname}）`,
            );
        }
    }

    beforeAll(async () => {
        // 書き込む前に接続先を確かめる。手元でなければ何も書かずに落とす
        assertLocal();
        await dsA.initialize();
        await dsB.initialize();
        await dsC.initialize();
    });

    afterAll(async () => {
        for (const ds of [dsA, dsB, dsC]) {
            if (ds.isInitialized) await ds.destroy();
        }
    });

    // lockTimetableWrites が取る advisory lock（bigint の鍵は classid=上位 32 ビット・objid=下位 32 ビット）
    const lockMatches = `l.locktype = 'advisory' AND l.objsubid = 1
        AND l.classid = ((hashtext('timetable-write')::bigint >> 32) & 4294967295)::bigint::oid
        AND l.objid = (hashtext('timetable-write')::bigint & 4294967295)::bigint::oid`;

    /** 2 つの写しの接続が、どちらもこのロックを待つ（granted = false）まで見張る。握っているのが holder なのも確かめる */
    async function waitUntilBothWait(
        holder: QueryRunner,
        copyPids: number[],
        timeoutMs = 10_000,
    ) {
        const [{ pid: holderPid }] = (await holder.query(
            'SELECT pg_backend_pid() AS pid',
        )) as { pid: number }[];
        const started = Date.now();
        for (;;) {
            const rows = (await holder.query(
                `SELECT l.pid, l.granted FROM pg_locks l
                 WHERE ${lockMatches} AND l.pid = ANY($1::int[])`,
                [[...copyPids, holderPid]],
            )) as { pid: number; granted: boolean }[];
            const waiting = rows.filter(
                (r) => !r.granted && copyPids.includes(r.pid),
            );
            if (waiting.length === copyPids.length) {
                expect(rows.some((r) => r.pid === holderPid && r.granted)).toBe(
                    true,
                );
                return;
            }
            if (Date.now() - started > timeoutMs) {
                throw new Error(
                    `${timeoutMs}ms 待っても、2 つの写しがロックを待つ形にならなかった（待っている接続 ${waiting.length}/${copyPids.length}・見えたロック ${JSON.stringify(rows)}）`,
                );
            }
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
    }

    it('同じグループを 2 つの接続で同時に写すと、成功 1・409 が 1 で、新しいグループは 1 つだけ', async () => {
        await cleanup();
        const before = await counts();
        try {
            // 作るものは 1 つのトランザクションで入れる。途中で落ちても、孤児のグループが残らない
            const { previous, current, groups } = await dsA.transaction(
                async (m) => {
                    const calendarSql = (name: string, date: string) =>
                        m.query(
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
                    const [source] = (await m.query(
                        `SELECT t.id, t.trip_class_id FROM trips t
                         JOIN times tm ON tm.trip_id = t.id
                         GROUP BY t.id HAVING count(*) >= 3
                         ORDER BY t.id LIMIT 1`,
                    )) as { id: string; trip_class_id: string }[];

                    const groups: { blockId: string; tripId: string }[] = [];
                    for (let i = 1; i <= rounds; i++) {
                        const [{ id: blockId }] = (await m.query(
                            'INSERT INTO trip_blocks (id) VALUES (gen_random_uuid()) RETURNING id',
                        )) as { id: string }[];
                        const [{ id: tripId }] = (await m.query(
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
                        await m.query(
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
                    return { previous, current, groups };
                },
            );

            const serviceA = build(dsA);
            const serviceB = build(dsB);
            const backendPid = async (ds: DataSource) =>
                (
                    (await ds.query('SELECT pg_backend_pid() AS pid')) as {
                        pid: number;
                    }[]
                )[0].pid;
            const pidA = await backendPid(dsA);
            const pidB = await backendPid(dsB);
            expect(new Set([pidA, pidB]).size).toBe(2);

            for (const [i, group] of groups.entries()) {
                const dto = {
                    calendarId: current.id,
                    trips: [{ tripId: group.tripId, operationId: null }],
                };
                // 順を入れ替えて、どちらの接続が先でも同じになることを見る
                const [first, second] =
                    i % 2 === 0 ? [serviceA, serviceB] : [serviceB, serviceA];
                // 3 本目の接続でロックを握ったまま 2 つの写しを始め、どちらも待つのを見てから離す
                const holder = dsC.createQueryRunner();
                await holder.connect();
                await holder.startTransaction();
                let pending:
                    Promise<PromiseSettledResult<unknown>[]> | undefined;
                let results: PromiseSettledResult<unknown>[] = [];
                try {
                    await lockTimetableWrites(holder.manager);
                    pending = Promise.allSettled([
                        first.copy({ tripBlockId: group.blockId, dto }),
                        second.copy({ tripBlockId: group.blockId, dto }),
                    ]);
                    await waitUntilBothWait(holder, [pidA, pidB]);
                } finally {
                    // 落ちたときも先にロックを離し、写しが終わってから後始末へ進む
                    await holder.rollbackTransaction();
                    await holder.release();
                    if (pending) results = await pending;
                }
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

import { DataSource, EntityManager, QueryRunner } from 'typeorm';
import { DataSourceConfig } from '../src/core/configs/database.config.js';
import { RegularCalendar } from '../src/libs/calendar/domain/calendar.domain.js';
import { TimetablePolicy } from '../src/libs/calendar/domain/timetable-policy.domain.js';
import { CalendarDateCommand } from '../src/libs/calendar/infrastructure/command/calendar-date.command.js';
import { CalendarModel } from '../src/libs/calendar/infrastructure/models/calendar.model.js';
import { SpecialTimetableQuery } from '../src/libs/calendar/infrastructure/queries/special-timetable.query.js';
import { CalendarRepository } from '../src/libs/calendar/infrastructure/repositories/calendar.repository.js';
import { CalendarDatesV3Service } from '../src/libs/calendar/usecase/calendar-dates.v3.service.js';
import { SpecialTimetableV3Service } from '../src/libs/calendar/usecase/special-timetable.v3.service.js';
import { TimetableCommitEffects } from '../src/libs/calendar/usecase/timetable-commit-effects.js';
import { TimetableOperationsV3Service } from '../src/libs/calendar/usecase/timetable-operations.v3.service.js';
import { TimetableSnapshotLoader } from '../src/libs/calendar/usecase/timetable-snapshot.loader.js';
import { OperationCommand } from '../src/libs/operation/infrastructure/commands/operation.command.js';
import { TripCalendarCommand } from '../src/libs/trip/infrastructure/commands/trip-calendar.command.js';

// 手元の DB だけで動かす。書き込みはすべてロールバックするトランザクションの中
/** 2027-03-01 から数えて、親が有効な日を n 日分返す */
function activeDates(parent: RegularCalendar, n: number): string[] {
    const found: string[] = [];
    for (let i = 0; found.length < n && i < 120; i += 1) {
        const d = new Date(Date.UTC(2027, 2, 1 + i)).toISOString().slice(0, 10);
        if (parent.isActiveOn(d)) found.push(d);
    }
    if (found.length < n) throw new Error('親が有効な日が足りない');
    return found;
}

/** 運用の口。外側のロールバックするトランザクションに乗せる */
function operationsServiceOn(
    manager: EntityManager,
    repository: CalendarRepository,
    loader: TimetableSnapshotLoader,
    tripCommand: TripCalendarCommand,
): TimetableOperationsV3Service {
    return new TimetableOperationsV3Service(
        {
            transaction: async (cb: (m: EntityManager) => unknown) =>
                cb(manager),
        } as unknown as DataSource,
        repository,
        loader,
        tripCommand,
        new OperationCommand(),
        new TimetableCommitEffects(
            { invalidate: async () => undefined } as never,
            { invalidate: async () => undefined } as never,
            { send: async () => undefined } as never,
        ),
    );
}

describe('臨時ダイヤの書き込み (e2e・手元の DB)', () => {
    const dataSource = new DataSource({ ...DataSourceConfig, logging: false });
    const repository = new CalendarRepository();
    const tripCommand = new TripCalendarCommand();
    const loader = new TimetableSnapshotLoader(repository, tripCommand);
    let queryRunner: QueryRunner;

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

    it('作成 → 置き換え → 運転日を外す → 置き換えを空に → 削除（最後にロールバック）', async () => {
        const before = {
            calendars: await count('calendars'),
            dates: await count('calendar_dates'),
            parents: await count('calendar_parents'),
            settings: await count('calendar_special_settings'),
            sources: await count('calendar_cancellation_sources'),
        };
        const tripsBefore: { id: string; calendar_id: string }[] =
            await dataSource.query('SELECT id, calendar_id FROM trips');

        queryRunner = dataSource.createQueryRunner();
        await queryRunner.connect();
        await queryRunner.startTransaction();
        try {
            const { manager } = queryRunner;
            const invalidated: string[][] = [];
            let signals = 0;
            const operations = operationsServiceOn(
                manager,
                repository,
                loader,
                tripCommand,
            );
            const service = new SpecialTimetableV3Service(
                {
                    // 外側のロールバックするトランザクションに乗る
                    transaction: async (cb: (m: typeof manager) => unknown) =>
                        cb(manager),
                } as unknown as DataSource,
                repository,
                loader,
                tripCommand,
                new SpecialTimetableQuery(manager.getRepository(CalendarModel)),
                {
                    invalidate: async ({ tags }: { tags: string[] }) => {
                        invalidated.push(tags);
                    },
                } as never,
                {
                    invalidate: async () => undefined,
                } as never,
                {
                    send: async () => {
                        signals += 1;
                    },
                } as never,
                new OperationCommand(),
            );

            const datesService = new CalendarDatesV3Service(
                {
                    transaction: async (cb: (m: typeof manager) => unknown) =>
                        cb(manager),
                } as unknown as DataSource,
                repository,
                loader,
                tripCommand,
                new CalendarDateCommand(),
                new TimetableCommitEffects(
                    {
                        invalidate: async ({ tags }: { tags: string[] }) => {
                            invalidated.push(tags);
                        },
                    } as never,
                    { invalidate: async () => undefined } as never,
                    {
                        send: async () => {
                            signals += 1;
                        },
                    } as never,
                ),
            );

            const holidayRows: { id: string }[] = await queryRunner.query(
                `SELECT c.id FROM calendars c
                 WHERE c.calendar_name = '土休日ダイヤ' AND c.end_date IS NULL
                   AND NOT EXISTS (SELECT 1 FROM calendar_parents p WHERE p.calendar_id = c.id)
                   AND NOT EXISTS (SELECT 1 FROM calendar_special_settings s WHERE s.calendar_id = c.id)
                   AND NOT EXISTS (SELECT 1 FROM calendar_cancellation_sources x WHERE x.cancellable_calendar_id = c.id)
                 ORDER BY c.start_date DESC LIMIT 1`,
            );
            const holidayId = holidayRows[0].id;
            const holiday = await repository.findById(manager, holidayId);
            if (!(holiday instanceof RegularCalendar)) {
                throw new Error('土休日ダイヤが定期でない');
            }
            const tripRows: { id: string }[] = await queryRunner.query(
                'SELECT id FROM trips WHERE calendar_id = $1 ORDER BY id LIMIT 1',
                [holidayId],
            );
            const tripId = tripRows[0].id;
            const calendarOfTrip = async (): Promise<string> => {
                const rows: { calendar_id: string }[] = await queryRunner.query(
                    'SELECT calendar_id FROM trips WHERE id = $1',
                    [tripId],
                );
                return rows[0].calendar_id;
            };
            const type2Dates = async (
                calendarId: string,
            ): Promise<string[]> => {
                const rows: { d: string }[] = await queryRunner.query(
                    `SELECT date::text AS d FROM calendar_dates
                     WHERE calendar_id = $1 AND exception_type = 2 ORDER BY date`,
                    [calendarId],
                );
                return rows.map((r) => r.d);
            };

            const dates = ['2027-03-20', '2027-03-21', '2027-03-27'];
            const active = (ds: string[]) =>
                ds.filter((d) => holiday.isActiveOn(d));

            // 作成
            const created = await service.create({
                calendarName: 'TEST 臨時',
                parentCalendarIds: [holidayId],
                operationMode: 'append',
                operatingDates: dates,
            });
            expect(created.parentCalendarIds).toEqual([holidayId]);
            expect(created.operatingDates).toEqual(dates);
            expect(created.replacedTripIds).toEqual([]);
            expect(await calendarOfTrip()).toBe(holidayId);
            expect(invalidated).toHaveLength(1);
            expect(signals).toBe(1);

            // 土休日の列車 1 本を置き換える
            const replaced = await service.setReplacedTrips(created.id, [
                tripId,
            ]);
            expect(replaced.replacedTripIds).toEqual([tripId]);
            const cancellableId = await calendarOfTrip();
            expect(cancellableId).not.toBe(holidayId);
            const expected = active(dates);
            expect(expected.length).toBeGreaterThan(0);
            expect(
                (await type2Dates(cancellableId)).filter((d) =>
                    dates.includes(d),
                ),
            ).toEqual(expected);

            // 何も変えない呼び出しは、保存も削除も付け替えも出さない（読み直した値と作り直した値が食い違わない）
            const snapshot = await loader.load(manager, [holidayId], {
                tripIds: [tripId],
                dates,
            });
            expect(snapshot.cancellables.map((c) => c.id.value)).toContain(
                cancellableId,
            );
            const noop = TimetablePolicy.setReplacedTrips(
                snapshot,
                created.id,
                [tripId],
            );
            expect(noop.saved).toEqual([]);
            expect(noop.deleted).toEqual([]);
            expect(noop.tripMoves).toEqual([]);

            // 運転日を 1 日外す
            const removed = '2027-03-27';
            await datesService.replaceDates(created.id, [
                { date: '2027-03-20' },
                { date: '2027-03-21' },
            ]);
            const updated = await service.findOneById(created.id);
            expect(updated.operatingDates).toEqual([
                '2027-03-20',
                '2027-03-21',
            ]);
            expect(await calendarOfTrip()).toBe(cancellableId);
            expect(await type2Dates(cancellableId)).not.toContain(removed);
            expect(
                (await type2Dates(cancellableId)).filter((d) =>
                    dates.includes(d),
                ),
            ).toEqual(active(['2027-03-20', '2027-03-21']));

            // 臨時そのものに列車が属していれば消せない（置き換えた列車は運休日つきに属するので数えない）
            const otherRows: { id: string }[] = await queryRunner.query(
                'SELECT id FROM trips WHERE calendar_id = $1 AND id <> $2 ORDER BY id LIMIT 1',
                [holidayId, tripId],
            );
            await tripCommand.moveTrips(manager, [
                { tripId: otherRows[0].id, calendarId: created.id },
            ]);
            await expect(service.deleteOneById(created.id)).rejects.toThrow(
                /列車が残っている/,
            );
            await tripCommand.moveTrips(manager, [
                { tripId: otherRows[0].id, calendarId: holidayId },
            ]);

            // 置き換えを空にする → 列車が戻り、運休日つきが消える
            const emptied = await service.setReplacedTrips(created.id, []);
            expect(emptied.replacedTripIds).toEqual([]);
            expect(await calendarOfTrip()).toBe(holidayId);
            const gone: { n: string }[] = await queryRunner.query(
                'SELECT count(*) AS n FROM calendars WHERE id = $1',
                [cancellableId],
            );
            expect(Number(gone[0].n)).toBe(0);

            // 運用: 足す → 親と同じ番号・重なる番号は 422 → 消す
            const parentOps: { operation_number: string }[] =
                await queryRunner.query(
                    'SELECT operation_number FROM operations WHERE calendar_id = $1 LIMIT 1',
                    [holidayId],
                );
            const added = await operations.addOperations(created.id, ['91K']);
            expect(added.map((o) => o.operationNumber)).toEqual(['91K']);
            expect(added[0].calendarId).toBe(created.id);
            await expect(
                operations.addOperations(created.id, ['91K']),
            ).rejects.toThrow(/重なって/);
            expect(parentOps.length).toBeGreaterThan(0);
            await expect(
                operations.addOperations(created.id, [
                    parentOps[0].operation_number,
                ]),
            ).rejects.toThrow(/親の定期と同じ/);
            // 親の定期の運用は、この臨時のものではないので 404
            const parentOpRows: { id: string }[] = await queryRunner.query(
                'SELECT id FROM operations WHERE calendar_id = $1 LIMIT 1',
                [holidayId],
            );
            await expect(
                operations.removeOperations(created.id, [parentOpRows[0].id]),
            ).rejects.toThrow(/運用が見つかりません/);
            await operations.removeOperations(created.id, [added[0].id]);
            const left: { n: string }[] = await queryRunner.query(
                'SELECT count(*) AS n FROM operations WHERE calendar_id = $1',
                [created.id],
            );
            expect(Number(left[0].n)).toBe(0);

            // 削除
            await service.deleteOneById(created.id);
            expect(
                await service.findOneById(created.id).catch(() => null),
            ).toBe(null);
            const list = await service.findMany({
                parentCalendarId: holidayId,
            });
            expect(list.map((x) => x.id)).not.toContain(created.id);
        } finally {
            await queryRunner.rollbackTransaction();
            await queryRunner.release();
        }

        expect({
            calendars: await count('calendars'),
            dates: await count('calendar_dates'),
            parents: await count('calendar_parents'),
            settings: await count('calendar_special_settings'),
            sources: await count('calendar_cancellation_sources'),
        }).toEqual(before);
        const tripsAfter: { id: string; calendar_id: string }[] =
            await dataSource.query('SELECT id, calendar_id FROM trips');
        expect(tripsAfter).toHaveLength(tripsBefore.length);
    });

    it('親から運用を写す（replace・最後にロールバック）', async () => {
        const runner = dataSource.createQueryRunner();
        await runner.connect();
        await runner.startTransaction();
        try {
            const { manager } = runner;
            const service = new SpecialTimetableV3Service(
                {
                    transaction: async (cb: (m: typeof manager) => unknown) =>
                        cb(manager),
                } as unknown as DataSource,
                repository,
                loader,
                tripCommand,
                new SpecialTimetableQuery(manager.getRepository(CalendarModel)),
                { invalidate: async () => undefined } as never,
                { invalidate: async () => undefined } as never,
                { send: async () => undefined } as never,
                new OperationCommand(),
            );
            // 運用の割り当てを持つ列車がある定期（親にならない種類の行は除く）
            const parentRows: { cid: string; tid: string }[] =
                await runner.query(
                    `SELECT c.id AS cid, t.id AS tid
                     FROM calendars c
                     JOIN trips t ON t.calendar_id = c.id
                     JOIN trip_operation_lists l ON l.trip_id = t.id
                     JOIN operations o ON o.id = l.operation_id AND o.calendar_id = c.id
                     WHERE c.end_date IS NULL
                       AND NOT EXISTS (SELECT 1 FROM calendar_parents p WHERE p.calendar_id = c.id)
                       AND NOT EXISTS (SELECT 1 FROM calendar_special_settings s WHERE s.calendar_id = c.id)
                       AND NOT EXISTS (SELECT 1 FROM calendar_cancellation_sources x WHERE x.cancellable_calendar_id = c.id)
                     ORDER BY c.start_date DESC, t.id LIMIT 1`,
                );
            const { cid: parentId, tid: replacedTripId } = parentRows[0];
            const snapshotParent = async (): Promise<string> =>
                JSON.stringify(
                    await runner.query(
                        `SELECT o.id AS oid, o.operation_number, l.id, l.trip_id, l.next_trip_operation_list_id
                         FROM operations o
                         LEFT JOIN trip_operation_lists l ON l.operation_id = o.id
                         WHERE o.calendar_id = $1 ORDER BY o.id, l.id`,
                        [parentId],
                    ),
                );
            // 置き換える列車の行を指す親の行を 1 つ作る（ロールバックの中）。
            // 手元のデータに無くても、写した行の next が NULL になる確かめを必ず流すため
            const linkRows: { a: string; b: string }[] = await runner.query(
                `SELECT a.id AS a, b.id AS b
                 FROM trip_operation_lists b
                 JOIN operations o ON o.id = b.operation_id AND o.calendar_id = $1
                 JOIN trip_operation_lists a ON a.operation_id = b.operation_id
                 WHERE b.trip_id = $2 AND a.trip_id <> $2
                   AND a.next_trip_operation_list_id IS NULL
                   AND NOT EXISTS (SELECT 1 FROM trip_operation_lists x
                                   WHERE x.next_trip_operation_list_id = b.id)
                 ORDER BY a.id, b.id LIMIT 1`,
                [parentId, replacedTripId],
            );
            expect(linkRows).toHaveLength(1);
            await runner.query(
                'UPDATE trip_operation_lists SET next_trip_operation_list_id = $1 WHERE id = $2',
                [linkRows[0].b, linkRows[0].a],
            );
            const parentBefore = await snapshotParent();
            const parentOps: { n: string }[] = await runner.query(
                'SELECT count(*) AS n FROM operations WHERE calendar_id = $1',
                [parentId],
            );

            const parent = await repository.findById(manager, parentId);
            if (!(parent instanceof RegularCalendar)) {
                throw new Error('親が定期でない');
            }
            const date = activeDates(parent, 1)[0];
            const created = await service.create({
                calendarName: 'TEST 写す',
                parentCalendarIds: [parentId],
                operationMode: 'replace',
                operatingDates: [date],
            });
            await service.setReplacedTrips(created.id, [replacedTripId]);

            const copied = await service.copyOperationsFromParent(created.id);
            expect(copied).toHaveLength(Number(parentOps[0].n));
            expect(copied.every((o) => o.calendarId === created.id)).toBe(true);

            // 置き換えた列車の割り当ては写っていない
            const moved: { n: string }[] = await runner.query(
                `SELECT count(*) AS n FROM trip_operation_lists l
                 JOIN operations o ON o.id = l.operation_id
                 WHERE o.calendar_id = $1 AND l.trip_id = $2`,
                [created.id, replacedTripId],
            );
            expect(Number(moved[0].n)).toBe(0);

            // 写した行の next は、写した行を指す（親の行を指さない）
            const stray: { n: string }[] = await runner.query(
                `SELECT count(*) AS n FROM trip_operation_lists l
                 JOIN operations o ON o.id = l.operation_id AND o.calendar_id = $1
                 JOIN trip_operation_lists nx ON nx.id = l.next_trip_operation_list_id
                 JOIN operations no ON no.id = nx.operation_id
                 WHERE no.calendar_id <> $1`,
                [created.id],
            );
            expect(Number(stray[0].n)).toBe(0);
            const linked: { n: string }[] = await runner.query(
                `SELECT count(*) AS n FROM trip_operation_lists l
                 JOIN operations o ON o.id = l.operation_id AND o.calendar_id = $1
                 WHERE l.next_trip_operation_list_id IS NOT NULL`,
                [created.id],
            );
            expect(Number(linked[0].n)).toBeGreaterThan(0);

            // 写した行は、親の行の駅・時刻の列をそのまま持つ。
            // 置き換えた列車の行を指していた親の行の写しは、next が NULL
            const pairs: {
                s1: string | null;
                e1: string | null;
                st1: string | null;
                et1: string | null;
                s2: string | null;
                e2: string | null;
                st2: string | null;
                et2: string | null;
                parent_next_trip: string | null;
                next2: string | null;
            }[] = await runner.query(
                `SELECT p.start_station_id AS s1, p.end_station_id AS e1,
                        p.start_time_id AS st1, p.end_time_id AS et1,
                        c.start_station_id AS s2, c.end_station_id AS e2,
                        c.start_time_id AS st2, c.end_time_id AS et2,
                        pn.trip_id AS parent_next_trip, c.next_trip_operation_list_id AS next2
                 FROM trip_operation_lists p
                 JOIN operations po ON po.id = p.operation_id AND po.calendar_id = $1
                 JOIN operations co ON co.calendar_id = $2 AND co.operation_number = po.operation_number
                 JOIN trip_operation_lists c ON c.operation_id = co.id AND c.trip_id = p.trip_id
                 LEFT JOIN trip_operation_lists pn ON pn.id = p.next_trip_operation_list_id`,
                [parentId, created.id],
            );
            expect(pairs.length).toBeGreaterThan(0);
            expect(
                pairs.filter((r) => r.parent_next_trip === replacedTripId)
                    .length,
            ).toBeGreaterThan(0);
            for (const r of pairs) {
                expect([r.s2, r.e2, r.st2, r.et2]).toEqual([
                    r.s1,
                    r.e1,
                    r.st1,
                    r.et1,
                ]);
                if (r.parent_next_trip === replacedTripId) {
                    expect(r.next2).toBeNull();
                }
            }

            // 親の行は変わっていない
            expect(await snapshotParent()).toBe(parentBefore);

            // 2 回目は 422
            await expect(
                service.copyOperationsFromParent(created.id),
            ).rejects.toThrow(/既にある/);
        } finally {
            await runner.rollbackTransaction();
            await runner.release();
        }
    });

    it('親から写す: ほかの臨時が置き換えた列車は写し、自分が置き換えた列車は写さない（最後にロールバック）', async () => {
        const runner = dataSource.createQueryRunner();
        await runner.connect();
        await runner.startTransaction();
        try {
            const { manager } = runner;
            const service = new SpecialTimetableV3Service(
                {
                    transaction: async (cb: (m: typeof manager) => unknown) =>
                        cb(manager),
                } as unknown as DataSource,
                repository,
                loader,
                tripCommand,
                new SpecialTimetableQuery(manager.getRepository(CalendarModel)),
                { invalidate: async () => undefined } as never,
                { invalidate: async () => undefined } as never,
                { send: async () => undefined } as never,
                new OperationCommand(),
            );
            // 運用の割り当てを持つ列車が 2 本以上ある定期
            const parentRows: { cid: string }[] = await runner.query(
                `SELECT c.id AS cid
                 FROM calendars c
                 JOIN trips t ON t.calendar_id = c.id
                 JOIN trip_operation_lists l ON l.trip_id = t.id
                 JOIN operations o ON o.id = l.operation_id AND o.calendar_id = c.id
                 WHERE c.end_date IS NULL
                   AND NOT EXISTS (SELECT 1 FROM calendar_parents p WHERE p.calendar_id = c.id)
                   AND NOT EXISTS (SELECT 1 FROM calendar_special_settings s WHERE s.calendar_id = c.id)
                   AND NOT EXISTS (SELECT 1 FROM calendar_cancellation_sources x WHERE x.cancellable_calendar_id = c.id)
                 GROUP BY c.id, c.start_date
                 HAVING count(DISTINCT t.id) >= 2
                 ORDER BY c.start_date DESC LIMIT 1`,
            );
            const parentId = parentRows[0].cid;
            const tripRows: { tid: string }[] = await runner.query(
                `SELECT DISTINCT t.id AS tid
                 FROM trips t
                 JOIN trip_operation_lists l ON l.trip_id = t.id
                 JOIN operations o ON o.id = l.operation_id AND o.calendar_id = $1
                 WHERE t.calendar_id = $1 ORDER BY t.id LIMIT 2`,
                [parentId],
            );
            const [tripX, tripY] = tripRows.map((r) => r.tid);
            const parent = await repository.findById(manager, parentId);
            if (!(parent instanceof RegularCalendar)) {
                throw new Error('親が定期でない');
            }
            const [dateB, dateR] = activeDates(parent, 2);

            // 別の臨時 B が列車 X を置き換える
            const b = await service.create({
                calendarName: 'TEST 別の臨時',
                parentCalendarIds: [parentId],
                operationMode: 'append',
                operatingDates: [dateB],
            });
            await service.setReplacedTrips(b.id, [tripX]);

            // R は列車 Y を置き換えてから、親の運用を写す
            const r = await service.create({
                calendarName: 'TEST 写す先',
                parentCalendarIds: [parentId],
                operationMode: 'replace',
                operatingDates: [dateR],
            });
            await service.setReplacedTrips(r.id, [tripY]);
            await service.copyOperationsFromParent(r.id);

            const countOf = async (tripId: string): Promise<number> => {
                const rows: { n: string }[] = await runner.query(
                    `SELECT count(*) AS n FROM trip_operation_lists l
                     JOIN operations o ON o.id = l.operation_id
                     WHERE o.calendar_id = $1 AND l.trip_id = $2`,
                    [r.id, tripId],
                );
                return Number(rows[0].n);
            };
            expect(await countOf(tripX)).toBeGreaterThan(0);
            expect(await countOf(tripY)).toBe(0);
        } finally {
            await runner.rollbackTransaction();
            await runner.release();
        }
    });

    it('臨時を消すと、運用と親の列車に写した行もいっしょに消える。目撃のある運用があれば 422（最後にロールバック）', async () => {
        const runner = dataSource.createQueryRunner();
        await runner.connect();
        await runner.startTransaction();
        try {
            const { manager } = runner;
            const invalidated: string[][] = [];
            const operations = operationsServiceOn(
                manager,
                repository,
                loader,
                tripCommand,
            );
            const service = new SpecialTimetableV3Service(
                {
                    transaction: async (cb: (m: typeof manager) => unknown) =>
                        cb(manager),
                } as unknown as DataSource,
                repository,
                loader,
                tripCommand,
                new SpecialTimetableQuery(manager.getRepository(CalendarModel)),
                {
                    invalidate: async ({ tags }: { tags: string[] }) => {
                        invalidated.push(tags);
                    },
                } as never,
                { invalidate: async () => undefined } as never,
                { send: async () => undefined } as never,
                new OperationCommand(),
            );
            const parentRows: { cid: string; tid: string }[] =
                await runner.query(
                    `SELECT c.id AS cid, t.id AS tid
                     FROM calendars c
                     JOIN trips t ON t.calendar_id = c.id
                     JOIN trip_operation_lists l ON l.trip_id = t.id
                     JOIN operations o ON o.id = l.operation_id AND o.calendar_id = c.id
                     WHERE c.end_date IS NULL
                       AND NOT EXISTS (SELECT 1 FROM calendar_parents p WHERE p.calendar_id = c.id)
                       AND NOT EXISTS (SELECT 1 FROM calendar_special_settings s WHERE s.calendar_id = c.id)
                       AND NOT EXISTS (SELECT 1 FROM calendar_cancellation_sources x WHERE x.cancellable_calendar_id = c.id)
                     ORDER BY c.start_date DESC, t.id LIMIT 1`,
                );
            const { cid: parentId, tid: replacedTripId } = parentRows[0];
            const parentSnapshot = async (): Promise<string> =>
                JSON.stringify(
                    await runner.query(
                        `SELECT o.id AS oid, l.id, l.trip_id, l.next_trip_operation_list_id
                         FROM operations o
                         LEFT JOIN trip_operation_lists l ON l.operation_id = o.id
                         WHERE o.calendar_id = $1 ORDER BY o.id, l.id`,
                        [parentId],
                    ),
                );
            const totalLists = async (): Promise<number> => {
                const rows: { n: string }[] = await runner.query(
                    'SELECT count(*) AS n FROM trip_operation_lists',
                );
                return Number(rows[0].n);
            };
            const parent = await repository.findById(manager, parentId);
            if (!(parent instanceof RegularCalendar)) {
                throw new Error('親が定期でない');
            }
            const parentBefore = await parentSnapshot();
            const listsBefore = await totalLists();

            const make = async (name: string) => {
                const created = await service.create({
                    calendarName: name,
                    parentCalendarIds: [parentId],
                    operationMode: 'replace',
                    operatingDates: activeDates(parent, 1),
                });
                await service.setReplacedTrips(created.id, [replacedTripId]);
                await service.copyOperationsFromParent(created.id);
                await operations.addOperations(created.id, ['91K']);
                return created.id;
            };

            // 消せる: 運用も写した行も消え、親の行は元のまま
            const first = await make('TEST 消す');
            expect(await totalLists()).toBeGreaterThan(listsBefore);
            // 親の行が写した行を指している状態を作る（防御の NULL 化が効くことを確かめる）
            const strayRows: { a: string; b: string }[] = await runner.query(
                `SELECT a.id AS a, b.id AS b
                     FROM trip_operation_lists a
                     JOIN operations ao ON ao.id = a.operation_id AND ao.calendar_id = $1
                     CROSS JOIN trip_operation_lists b
                     JOIN operations bo ON bo.id = b.operation_id AND bo.calendar_id = $2
                     WHERE a.next_trip_operation_list_id IS NULL
                       AND NOT EXISTS (SELECT 1 FROM trip_operation_lists x
                                       WHERE x.next_trip_operation_list_id = b.id)
                     ORDER BY a.id, b.id LIMIT 1`,
                [parentId, first],
            );
            expect(strayRows).toHaveLength(1);
            await runner.query(
                'UPDATE trip_operation_lists SET next_trip_operation_list_id = $1 WHERE id = $2',
                [strayRows[0].b, strayRows[0].a],
            );
            // 写した行が載った列車のカレンダー（運休日つき含む）
            const listCalendars: { id: string }[] = await runner.query(
                `SELECT DISTINCT t.calendar_id AS id FROM trip_operation_lists l
                 JOIN trips t ON t.id = l.trip_id
                 JOIN operations o ON o.id = l.operation_id AND o.calendar_id = $1`,
                [first],
            );
            expect(listCalendars.length).toBeGreaterThan(0);
            invalidated.length = 0;
            await service.deleteOneById(first);
            expect(invalidated.flat()).toEqual(
                expect.arrayContaining(
                    listCalendars.map((c) => `calendar:${c.id}`),
                ),
            );
            expect(await totalLists()).toBe(listsBefore);
            const nulled: { next_trip_operation_list_id: string | null }[] =
                await runner.query(
                    'SELECT next_trip_operation_list_id FROM trip_operation_lists WHERE id = $1',
                    [strayRows[0].a],
                );
            expect(nulled[0].next_trip_operation_list_id).toBeNull();
            expect(await parentSnapshot()).toBe(parentBefore);
            const ops: { n: string }[] = await runner.query(
                'SELECT count(*) AS n FROM operations WHERE calendar_id = $1',
                [first],
            );
            expect(Number(ops[0].n)).toBe(0);
            expect(await service.findOneById(first).catch(() => null)).toBe(
                null,
            );

            // 目撃のある運用があれば 422 で、何も消えない
            const second = await make('TEST 目撃あり');
            const listsWithCopy = await totalLists();
            const opRows: { id: string }[] = await runner.query(
                `SELECT id FROM operations WHERE calendar_id = $1 AND operation_number = '91K'`,
                [second],
            );
            const formations: { id: string }[] = await runner.query(
                'SELECT id FROM formations LIMIT 1',
            );
            await runner.query(
                `INSERT INTO operation_sightings (formation_id, operation_id, sighting_time)
                 VALUES ($1, $2, now())`,
                [formations[0].id, opRows[0].id],
            );
            await expect(service.deleteOneById(second)).rejects.toThrow(
                /目撃が残っている/,
            );
            expect(await totalLists()).toBe(listsWithCopy);
            const still: { n: string }[] = await runner.query(
                'SELECT count(*) AS n FROM operations WHERE calendar_id = $1',
                [second],
            );
            expect(Number(still[0].n)).toBeGreaterThan(1);
        } finally {
            await runner.rollbackTransaction();
            await runner.release();
        }
    });
});

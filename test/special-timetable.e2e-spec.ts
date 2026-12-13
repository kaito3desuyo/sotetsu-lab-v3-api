import { DataSource, QueryRunner } from 'typeorm';
import { DataSourceConfig } from '../src/core/configs/database.config.js';
import { RegularCalendar } from '../src/libs/calendar/domain/calendar.domain.js';
import { TimetablePolicy } from '../src/libs/calendar/domain/timetable-policy.domain.js';
import { CalendarModel } from '../src/libs/calendar/infrastructure/models/calendar.model.js';
import { SpecialTimetableQuery } from '../src/libs/calendar/infrastructure/queries/special-timetable.query.js';
import { CalendarRepository } from '../src/libs/calendar/infrastructure/repositories/calendar.repository.js';
import { SpecialTimetableV3Service } from '../src/libs/calendar/usecase/special-timetable.v3.service.js';
import { TimetableSnapshotLoader } from '../src/libs/calendar/usecase/timetable-snapshot.loader.js';
import { OperationCommand } from '../src/libs/operation/infrastructure/commands/operation.command.js';
import { TripCalendarCommand } from '../src/libs/trip/infrastructure/commands/trip-calendar.command.js';

// 手元の DB だけで動かす。書き込みはすべてロールバックするトランザクションの中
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
            const updated = await service.update(created.id, {
                operatingDates: ['2027-03-20', '2027-03-21'],
            });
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
                /列車か運用が残っている/,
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
            const added = await service.addOperations(created.id, ['91K']);
            expect(added.map((o) => o.operationNumber)).toEqual(['91K']);
            expect(added[0].calendarId).toBe(created.id);
            await expect(
                service.addOperations(created.id, ['91K']),
            ).rejects.toThrow(/重なって/);
            if (parentOps.length > 0) {
                await expect(
                    service.addOperations(created.id, [
                        parentOps[0].operation_number,
                    ]),
                ).rejects.toThrow(/親の定期と同じ/);
            }
            await expect(
                service.removeOperation(
                    created.id,
                    parentOps.length > 0
                        ? (
                              await queryRunner.query(
                                  'SELECT id FROM operations WHERE calendar_id = $1 LIMIT 1',
                                  [holidayId],
                              )
                          )[0].id
                        : '00000000-0000-4000-8000-000000000000',
                ),
            ).rejects.toThrow(/運用が見つかりません/);
            await service.removeOperation(created.id, added[0].id);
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
});

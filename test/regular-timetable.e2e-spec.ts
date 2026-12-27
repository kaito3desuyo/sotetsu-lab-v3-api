import { DataSource, QueryRunner } from 'typeorm';
import { fakeCdnInvalidation, fakeSharedCache } from './fake-caches.js';
import { DataSourceConfig } from '../src/core/configs/database.config.js';
import { UseCaseError } from '../src/core/classes/custom-error.js';
import { dayPatternOf } from '../src/libs/calendar/domain/calendar-rule.js';
import { CalendarDateCommand } from '../src/libs/calendar/infrastructure/command/calendar-date.command.js';
import { CalendarDateModel } from '../src/libs/calendar/infrastructure/models/calendar-date.model.js';
import { CalendarParentModel } from '../src/libs/calendar/infrastructure/models/calendar-parent.model.js';
import { CalendarCancellationSourceModel } from '../src/libs/calendar/infrastructure/models/calendar-cancellation-source.model.js';
import { CalendarSpecialSettingModel } from '../src/libs/calendar/infrastructure/models/calendar-special-setting.model.js';
import { CalendarModel } from '../src/libs/calendar/infrastructure/models/calendar.model.js';
import { CalendarQuery } from '../src/libs/calendar/infrastructure/queries/calendar.query.js';
import { SpecialTimetableQuery } from '../src/libs/calendar/infrastructure/queries/special-timetable.query.js';
import { CalendarV3Service } from '../src/libs/calendar/usecase/calendar.v3.service.js';
import { CalendarRepository } from '../src/libs/calendar/infrastructure/repositories/calendar.repository.js';
import { CalendarDatesV3Service } from '../src/libs/calendar/usecase/calendar-dates.v3.service.js';
import { RegularTimetableV3Service } from '../src/libs/calendar/usecase/regular-timetable.v3.service.js';
import { SpecialTimetableV3Service } from '../src/libs/calendar/usecase/special-timetable.v3.service.js';
import { TimetableCommitEffects } from '../src/libs/calendar/usecase/timetable-commit-effects.js';
import { TimetableOperationsV3Service } from '../src/libs/calendar/usecase/timetable-operations.v3.service.js';
import { TimetableSnapshotLoader } from '../src/libs/calendar/usecase/timetable-snapshot.loader.js';
import { OperationModel } from '../src/libs/operation/infrastructure/models/operation.model.js';
import { OperationQuery } from '../src/libs/operation/infrastructure/queries/operation.query.js';
import { OperationCommand } from '../src/libs/operation/infrastructure/commands/operation.command.js';
import { TripCalendarCommand } from '../src/libs/trip/infrastructure/commands/trip-calendar.command.js';

// 手元の DB だけで動かす。書き込みはすべてロールバックするトランザクションの中。
// 手元の写しの今の組は 2026-03-14 始まりで、今日が 2027-03-13 より前であることが前提
describe('定期ダイヤの改正 (e2e・手元の DB)', () => {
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

    async function counts(runner?: QueryRunner) {
        const q = (sql: string) =>
            (runner ?? dataSource).query(sql) as Promise<{ n: string }[]>;
        return {
            calendars: Number(
                (await q('SELECT count(*) AS n FROM calendars'))[0].n,
            ),
            dates: Number(
                (await q('SELECT count(*) AS n FROM calendar_dates'))[0].n,
            ),
            operations: Number(
                (await q('SELECT count(*) AS n FROM operations'))[0].n,
            ),
        };
    }

    /** ロールバックするトランザクションの中で、2 つの service を組んで流す */
    async function inRollback(
        run: (ctx: {
            runner: QueryRunner;
            regular: RegularTimetableV3Service;
            special: SpecialTimetableV3Service;
            dates: CalendarDatesV3Service;
            operations: TimetableOperationsV3Service;
            operationQuery: OperationQuery;
            calendarQuery: CalendarQuery;
            current: { weekdayId: string; holidayId: string };
            signals: () => number;
        }) => Promise<void>,
    ): Promise<void> {
        const before = await counts();
        const runner = dataSource.createQueryRunner();
        await runner.connect();
        await runner.startTransaction();
        try {
            const { manager } = runner;
            let signals = 0;
            const cdn = fakeCdnInvalidation();
            const shared = fakeSharedCache();
            const socket = {
                send: async () => {
                    signals += 1;
                },
            } as never;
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
            const special = new SpecialTimetableV3Service(
                txDataSource,
                repository,
                loader,
                tripCommand,
                new SpecialTimetableQuery(manager.getRepository(CalendarModel)),
                cdn,
                shared,
                socket,
                new OperationCommand(),
            );
            const dates = new CalendarDatesV3Service(
                txDataSource,
                repository,
                loader,
                tripCommand,
                new CalendarDateCommand(),
                new TimetableCommitEffects(cdn, shared, socket),
            );
            const operations = new TimetableOperationsV3Service(
                txDataSource,
                repository,
                loader,
                tripCommand,
                new OperationCommand(),
                new TimetableCommitEffects(cdn, shared, socket),
            );
            const operationQuery = new OperationQuery(
                manager.getRepository(OperationModel),
            );
            const calendarQuery = new CalendarQuery(
                manager.getRepository(CalendarModel),
                manager.getRepository(CalendarDateModel),
                manager.getRepository(CalendarParentModel),
                manager.getRepository(CalendarSpecialSettingModel),
                manager.getRepository(CalendarCancellationSourceModel),
            );
            const pair = async (name: string): Promise<string> => {
                const rows: { id: string }[] = await runner.query(
                    `SELECT c.id FROM calendars c
                     WHERE c.calendar_name = $1 AND c.end_date IS NULL
                       AND NOT EXISTS (SELECT 1 FROM calendar_parents p WHERE p.calendar_id = c.id)
                       AND NOT EXISTS (SELECT 1 FROM calendar_special_settings s WHERE s.calendar_id = c.id)
                       AND NOT EXISTS (SELECT 1 FROM calendar_cancellation_sources x WHERE x.cancellable_calendar_id = c.id)
                     ORDER BY c.start_date DESC LIMIT 1`,
                    [name],
                );
                return rows[0].id;
            };
            await run({
                runner,
                regular,
                special,
                dates,
                operations,
                operationQuery,
                calendarQuery,
                current: {
                    weekdayId: await pair('平日ダイヤ'),
                    holidayId: await pair('土休日ダイヤ'),
                },
                signals: () => signals,
            });
        } finally {
            await runner.rollbackTransaction();
            await runner.release();
        }
        expect(await counts()).toEqual(before);
    }

    async function endDateOf(runner: QueryRunner, id: string) {
        const rows: { e: string | null }[] = await runner.query(
            'SELECT end_date::text AS e FROM calendars WHERE id = $1',
            [id],
        );
        return rows[0].e;
    }

    async function startDateOf(runner: QueryRunner, id: string) {
        const rows: { s: string }[] = await runner.query(
            'SELECT start_date::text AS s FROM calendars WHERE id = $1',
            [id],
        );
        return rows[0].s;
    }

    async function operationCount(runner: QueryRunner, id: string) {
        const rows: { n: string }[] = await runner.query(
            'SELECT count(*) AS n FROM operations WHERE calendar_id = $1',
            [id],
        );
        return Number(rows[0].n);
    }

    it('2027-03-13 の改正を作る（最後にロールバック）', async () => {
        await inRollback(
            async ({ runner, regular, calendarQuery, current, signals }) => {
                const started = Date.now();
                const result = await regular.createRevision({
                    startDate: '2027-03-13',
                    copyOperations: true,
                    copyHolidays: true,
                });
                const elapsed = Date.now() - started;
                // Lambda のタイムアウトは 3 秒。それに収まるかの目安
                console.log(`改正を作るのにかかった時間: ${elapsed}ms`);

                const [wk, hd] = result.created;
                expect(wk.dayPattern).toBe('weekday');
                expect(hd.dayPattern).toBe('holiday');
                expect(wk.operationCount).toBe(105);
                expect(hd.operationCount).toBe(94);
                expect(await operationCount(runner, wk.calendarId)).toBe(105);
                expect(await operationCount(runner, hd.calendarId)).toBe(94);
                expect(result.ended.map((e) => e.calendarId)).toEqual([
                    current.weekdayId,
                    current.holidayId,
                ]);
                expect(await endDateOf(runner, current.weekdayId)).toBe(
                    '2027-03-12',
                );
                expect(await endDateOf(runner, current.holidayId)).toBe(
                    '2027-03-12',
                );

                for (const created of [wk.calendarId, hd.calendarId]) {
                    const old =
                        created === wk.calendarId
                            ? current.weekdayId
                            : current.holidayId;
                    const rows: { date: string; memo: string | null }[] =
                        await runner.query(
                            `SELECT date::text AS date, memo FROM calendar_dates
                             WHERE calendar_id = $1 ORDER BY date`,
                            [created],
                        );
                    expect(rows).toHaveLength(15);
                    const oldRows: { date: string; memo: string | null }[] =
                        await runner.query(
                            `SELECT date::text AS date, memo FROM calendar_dates
                             WHERE calendar_id = $1 AND date >= '2027-03-13' ORDER BY date`,
                            [old],
                        );
                    expect(rows).toEqual(oldRows);
                    expect(rows.some((r) => r.memo !== null)).toBe(true);
                }

                const countsByPattern = async (date: string) => {
                    const active = (
                        await calendarQuery.findManyActiveBySpecificDate({
                            date,
                        })
                    ).filter((a) => a.kind === 'regular');
                    const byPattern: Record<string, string[]> = {};
                    for (const a of active) {
                        const p = dayPatternOf(a);
                        (byPattern[p] ??= []).push(a.id);
                    }
                    return byPattern;
                };
                const before = await countsByPattern('2027-03-12');
                const after = await countsByPattern('2027-03-13');
                for (const ids of [
                    ...Object.values(before),
                    ...Object.values(after),
                ]) {
                    expect(ids.length).toBeLessThanOrEqual(1);
                }
                expect(
                    Object.values(before)
                        .flat()
                        .every((id) =>
                            [current.weekdayId, current.holidayId].includes(id),
                        ),
                ).toBe(true);
                expect(
                    Object.values(after)
                        .flat()
                        .every((id) =>
                            [wk.calendarId, hd.calendarId].includes(id),
                        ),
                ).toBe(true);
                expect(Object.values(before).flat().length).toBeGreaterThan(0);
                expect(Object.values(after).flat().length).toBeGreaterThan(0);
                expect(signals()).toBe(1);
            },
        );
    });

    it('作ってから取り消すと元に戻る（最後にロールバック）', async () => {
        await inRollback(async ({ runner, regular, current, signals }) => {
            const before = await counts(runner);
            await regular.createRevision({
                startDate: '2027-03-13',
                copyOperations: true,
                copyHolidays: true,
            });
            expect(await counts(runner)).not.toEqual(before);

            await regular.cancelRevision('2027-03-13');

            expect(await counts(runner)).toEqual(before);
            expect(await endDateOf(runner, current.weekdayId)).toBeNull();
            expect(await endDateOf(runner, current.holidayId)).toBeNull();
            expect(signals()).toBe(2);
        });
    });

    it('作ってから 2027-03-20 へ動かす（最後にロールバック）', async () => {
        await inRollback(async ({ runner, regular, current }) => {
            const created = await regular.createRevision({
                startDate: '2027-03-13',
                copyOperations: true,
                copyHolidays: true,
            });
            const moved = await regular.moveRevision('2027-03-13', {
                startDate: '2027-03-20',
            });

            expect(await endDateOf(runner, current.weekdayId)).toBe(
                '2027-03-19',
            );
            expect(await endDateOf(runner, current.holidayId)).toBe(
                '2027-03-19',
            );
            for (const c of created.created) {
                expect(await startDateOf(runner, c.calendarId)).toBe(
                    '2027-03-20',
                );
            }
            expect(moved.created.map((c) => c.operationCount)).toEqual([
                105, 94,
            ]);
        });
    });

    it('今の組だけを親にした臨時が 2027-03-15 を走るなら 422 で、何も書かれない', async () => {
        await inRollback(async ({ runner, regular, special, current }) => {
            await special.create({
                calendarName: 'TEST 臨時',
                parentCalendarIds: [current.weekdayId],
                operationMode: 'append',
                operatingDates: ['2027-03-15'],
            });
            const before = await counts(runner);

            await expect(
                regular.createRevision({
                    startDate: '2027-03-13',
                    copyOperations: true,
                    copyHolidays: true,
                }),
            ).rejects.toBeInstanceOf(UseCaseError);

            expect(await counts(runner)).toEqual(before);
            expect(await endDateOf(runner, current.weekdayId)).toBeNull();
            expect(await endDateOf(runner, current.holidayId)).toBeNull();
        });
    });

    it('取り消す組を親にした臨時があれば 422', async () => {
        await inRollback(async ({ runner, regular, special }) => {
            const created = await regular.createRevision({
                startDate: '2027-03-13',
                copyOperations: false,
                copyHolidays: false,
            });
            await special.create({
                calendarName: 'TEST 臨時',
                parentCalendarIds: [created.created[0].calendarId],
                operationMode: 'append',
                operatingDates: ['2027-03-16'],
            });
            const before = await counts(runner);

            await expect(
                regular.cancelRevision('2027-03-13'),
            ).rejects.toBeInstanceOf(UseCaseError);

            expect(await counts(runner)).toEqual(before);
        });
    });

    async function dateRows(runner: QueryRunner, id: string, date: string) {
        return (await runner.query(
            `SELECT exception_type AS "exceptionType", memo FROM calendar_dates
             WHERE calendar_id = $1 AND date = $2`,
            [id, date],
        )) as { exceptionType: number; memo: string | null }[];
    }

    /** 今ある日付と memo に extra を足した一覧で置き換える（PUT は一覧ごと置き換えるため） */
    async function putAdding(
        runner: QueryRunner,
        dates: CalendarDatesV3Service,
        id: string,
        extra: { date: string; memo?: string }[],
    ) {
        const rows = (await runner.query(
            `SELECT to_char(date, 'YYYY-MM-DD') AS date, memo FROM calendar_dates
             WHERE calendar_id = $1`,
            [id],
        )) as { date: string; memo: string | null }[];
        await dates.replaceDates(id, [...rows, ...extra]);
    }

    it('祝日を土休日ダイヤ → 平日ダイヤの順で足し、祝日の一覧で aligned になる（最後にロールバック）', async () => {
        await inRollback(async ({ runner, dates, current }) => {
            const extra = [{ date: '2027-11-24', memo: 'テスト' }];
            await putAdding(runner, dates, current.holidayId, extra);
            await putAdding(runner, dates, current.weekdayId, extra);
            // 祝日の一覧（Task 9）の前なので、calendar_dates を直接読んで確かめる
            expect(
                await dateRows(runner, current.holidayId, '2027-11-24'),
            ).toEqual([{ exceptionType: 1, memo: 'テスト' }]);
            expect(
                await dateRows(runner, current.weekdayId, '2027-11-24'),
            ).toEqual([{ exceptionType: 2, memo: 'テスト' }]);
        });
    });

    it('平日ダイヤを先にすると、両方を親にした臨時の運転日が 422（最後にロールバック）', async () => {
        await inRollback(async ({ runner, dates, special, current }) => {
            // 2027-11-24 は水曜（平日ダイヤだけが有効）
            await special.create({
                calendarName: 'TEST 臨時',
                parentCalendarIds: [current.weekdayId, current.holidayId],
                operationMode: 'append',
                operatingDates: ['2027-11-24'],
            });
            const before = await counts(runner);

            await expect(
                putAdding(runner, dates, current.weekdayId, [
                    { date: '2027-11-24' },
                ]),
            ).rejects.toBeInstanceOf(UseCaseError);
            expect(await counts(runner)).toEqual(before);

            // 土休日ダイヤを先に足せば通る
            await putAdding(runner, dates, current.holidayId, [
                { date: '2027-11-24' },
            ]);
            await putAdding(runner, dates, current.weekdayId, [
                { date: '2027-11-24' },
            ]);
            expect(
                await dateRows(runner, current.weekdayId, '2027-11-24'),
            ).toHaveLength(1);
        });
    });

    it('臨時の運転日を PUT で外すと、結んだ運休日つきの type2 からも外れる（最後にロールバック）', async () => {
        await inRollback(async ({ runner, dates, special, current }) => {
            const trips: { id: string }[] = await runner.query(
                'SELECT id FROM trips WHERE calendar_id = $1 LIMIT 1',
                [current.weekdayId],
            );
            const created = await special.create({
                calendarName: 'TEST 臨時',
                parentCalendarIds: [current.weekdayId],
                operationMode: 'replace',
                operatingDates: ['2027-03-24', '2027-03-25'],
            });
            await special.setReplacedTrips(created.id, [trips[0].id]);
            const cancelRows = async (date: string) =>
                (await runner.query(
                    `SELECT cd.exception_type AS "exceptionType"
                     FROM calendar_dates cd
                     JOIN calendar_cancellation_sources s
                       ON s.cancellable_calendar_id = cd.calendar_id
                     WHERE s.special_calendar_id = $1 AND cd.date = $2`,
                    [created.id, date],
                )) as { exceptionType: number }[];
            expect(await cancelRows('2027-03-25')).toEqual([
                { exceptionType: 2 },
            ]);

            await dates.replaceDates(created.id, [{ date: '2027-03-24' }]);

            expect(await cancelRows('2027-03-25')).toEqual([]);
            expect(await cancelRows('2027-03-24')).toEqual([
                { exceptionType: 2 },
            ]);
        });
    });

    it('定期に運用を足すと GET /v3/operations/calendar/:calendarId の読み取り（OperationQuery）に出て、重なる番号は 422（最後にロールバック）', async () => {
        await inRollback(
            async ({ runner, operations, operationQuery, current }) => {
                const before = await operationCount(runner, current.weekdayId);
                const added = await operations.addOperations(
                    current.weekdayId,
                    ['TEST91', 'TEST92'],
                );
                expect(added.map((o) => o.operationNumber)).toEqual([
                    'TEST91',
                    'TEST92',
                ]);
                const read = await operationQuery.findManyByCalendarId({
                    calendarId: current.weekdayId,
                });
                expect(read).toHaveLength(before + 2);
                expect(read.map((o) => o.operationNumber)).toEqual(
                    expect.arrayContaining(['TEST91', 'TEST92']),
                );
                // 同じダイヤに同じ番号は足せない
                await expect(
                    operations.addOperations(current.weekdayId, ['TEST91']),
                ).rejects.toThrow(/重なって/);
                expect(await operationCount(runner, current.weekdayId)).toBe(
                    before + 2,
                );
                // 足した運用はまとめて消せる
                await operations.removeOperations(
                    current.weekdayId,
                    added.map((o) => o.id),
                );
                expect(await operationCount(runner, current.weekdayId)).toBe(
                    before,
                );
            },
        );
    });

    it('運用を PUT で一覧ごと置き換えると、足す・消すが 1 回で効き、同じ一覧の再送は何も変えない（最後にロールバック）', async () => {
        await inRollback(async ({ runner, operations, current }) => {
            const numbers = async () =>
                (
                    (await runner.query(
                        'SELECT operation_number AS n FROM operations WHERE calendar_id = $1',
                        [current.weekdayId],
                    )) as { n: string }[]
                )
                    .map((r) => r.n)
                    .sort();
            const before = await numbers();
            await operations.replaceOperations(current.weekdayId, [
                ...before,
                'TEST91',
                'TEST92',
            ]);
            expect(await numbers()).toEqual(
                [...before, 'TEST91', 'TEST92'].sort(),
            );
            await operations.replaceOperations(current.weekdayId, [
                ...before,
                'TEST92',
                'TEST93',
            ]);
            expect(await numbers()).toEqual(
                [...before, 'TEST92', 'TEST93'].sort(),
            );
            await operations.replaceOperations(current.weekdayId, [
                ...before,
                'TEST92',
                'TEST93',
            ]);
            expect(await numbers()).toEqual(
                [...before, 'TEST92', 'TEST93'].sort(),
            );
            await operations.replaceOperations(current.weekdayId, before);
            expect(await numbers()).toEqual(before);
        });
    });

    it('目撃のある運用を混ぜてまとめて消すと 422 で、1 つも消えない（最後にロールバック）', async () => {
        const countOf = async (table: string) =>
            Number(
                (
                    (await dataSource.query(
                        `SELECT count(*) AS n FROM ${table}`,
                    )) as { n: string }[]
                )[0].n,
            );
        const sightingsBefore = await countOf('operation_sightings');
        const formationsBefore = await countOf('formations');
        await inRollback(async ({ runner, operations, current }) => {
            const [fresh, sighted] = await operations.addOperations(
                current.weekdayId,
                ['TEST93', 'TEST94'],
            );
            // ロールバックの中で、編成と目撃を 1 行ずつ足す（手元のデータに頼らない）
            const formation: { id: string }[] = await runner.query(
                `INSERT INTO formations (agency_id, vehicle_type, formation_number)
                 SELECT id, 'TEST', 'TEST-1' FROM agencies LIMIT 1
                 RETURNING id`,
            );
            expect(formation).toHaveLength(1);
            await runner.query(
                `INSERT INTO operation_sightings (formation_id, operation_id, sighting_time)
                 VALUES ($1, $2, now())`,
                [formation[0].id, sighted.id],
            );
            const before = await operationCount(runner, current.weekdayId);

            await expect(
                operations.removeOperations(current.weekdayId, [
                    fresh.id,
                    sighted.id,
                ]),
            ).rejects.toThrow(/列車か目撃が残っている/);

            expect(await operationCount(runner, current.weekdayId)).toBe(
                before,
            );
            const still: { n: string }[] = await runner.query(
                'SELECT count(*) AS n FROM operations WHERE id = ANY($1)',
                [[fresh.id, sighted.id]],
            );
            expect(Number(still[0].n)).toBe(2);
        });
        expect(await countOf('operation_sightings')).toBe(sightingsBefore);
        expect(await countOf('formations')).toBe(formationsBefore);
    });

    it('改正を作ると、kind=regular に 2 行増え、祝日の一覧の 2027-03-22 が aligned で weekdayCalendarId が新しい平日の行（最後にロールバック）', async () => {
        await inRollback(async ({ runner, regular, calendarQuery }) => {
            const service = new CalendarV3Service(
                calendarQuery,
                new SpecialTimetableQuery(
                    runner.manager.getRepository(CalendarModel),
                ),
            );
            const before = await service.findManyRegular();
            const result = await regular.createRevision({
                startDate: '2027-03-13',
                copyOperations: true,
                copyHolidays: true,
            });
            const after = await service.findManyRegular();
            expect(after).toHaveLength(before.length + 2);

            const [wk, hd] = result.created;
            const wkRow = after.find((c) => c.id === wk.calendarId);
            const hdRow = after.find((c) => c.id === hd.calendarId);
            expect(wkRow).toMatchObject({
                dayPattern: 'weekday',
                operationCount: 105,
                childCalendarIds: [],
            });
            expect(hdRow).toMatchObject({
                dayPattern: 'holiday',
                operationCount: 94,
            });
            expect(typeof wkRow?.tripCount).toBe('number');
            // 臨時・運休日つきは含まない
            expect(
                after.every((c) =>
                    ['weekday', 'holiday', 'other'].includes(c.dayPattern),
                ),
            ).toBe(true);
            const starts = after.map((c) => c.startDate);
            expect([...starts].sort()).toEqual(starts);

            const holidays = await service.findHolidays({
                from: '2027-03-01',
                to: '2027-03-31',
            });
            const entry = holidays.find((h) => h.date === '2027-03-22');
            expect(entry).toMatchObject({
                status: 'aligned',
                weekdayCalendarId: wk.calendarId,
                holidayCalendarId: hd.calendarId,
            });
        });
    });

    it('平日ダイヤだけに足した日は weekday-only として出る（最後にロールバック）', async () => {
        await inRollback(async ({ runner, calendarQuery, current }) => {
            const service = new CalendarV3Service(
                calendarQuery,
                new SpecialTimetableQuery(
                    runner.manager.getRepository(CalendarModel),
                ),
            );
            await runner.query(
                `INSERT INTO calendar_dates (calendar_id, date, exception_type, memo)
                 VALUES ($1, '2027-02-10', 2, 'e2e')`,
                [current.weekdayId],
            );
            const holidays = await service.findHolidays({
                from: '2027-02-10',
                to: '2027-02-10',
            });
            expect(holidays).toHaveLength(1);
            expect(holidays[0]).toMatchObject({
                date: '2027-02-10',
                status: 'weekday-only',
                weekdayCalendarId: current.weekdayId,
                holidayRow: null,
            });
        });
    });
});

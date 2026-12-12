import { DataSource, QueryRunner } from 'typeorm';
import { DataSourceConfig } from '../src/core/configs/database.config.js';
import {
    CancellableCalendar,
    RegularCalendar,
    SpecialCalendar,
} from '../src/libs/calendar/domain/calendar.domain.js';
import { CalendarRepository } from '../src/libs/calendar/infrastructure/repositories/calendar.repository.js';

// 手元の DB だけで動かす。書き込みはすべてロールバックするトランザクションの中
describe('CalendarRepository (e2e・手元の DB)', () => {
    const dataSource = new DataSource({ ...DataSourceConfig, logging: false });
    const repository = new CalendarRepository();
    let queryRunner: QueryRunner;

    beforeAll(async () => {
        await dataSource.initialize();
    });

    afterAll(async () => {
        await dataSource.destroy();
    });

    async function findRegularId(
        runner: QueryRunner,
        name: string,
    ): Promise<string> {
        const rows: { id: string }[] = await runner.query(
            `SELECT c.id FROM calendars c
             WHERE c.calendar_name = $1 AND c.end_date IS NULL
               AND NOT EXISTS (SELECT 1 FROM calendar_parents p WHERE p.calendar_id = c.id)
               AND NOT EXISTS (SELECT 1 FROM calendar_special_settings s WHERE s.calendar_id = c.id)
               AND NOT EXISTS (SELECT 1 FROM calendar_cancellation_sources x WHERE x.cancellable_calendar_id = c.id)
             ORDER BY c.start_date DESC LIMIT 1`,
            [name],
        );
        if (rows.length === 0) {
            throw new Error(
                `定期のカレンダーが手元の DB にありません: ${name}`,
            );
        }
        return rows[0].id;
    }

    async function countCalendars(): Promise<number> {
        const rows: { n: string }[] = await dataSource.query(
            'SELECT count(*) AS n FROM calendars',
        );
        return Number(rows[0].n);
    }

    it('臨時と運休日つきを保存して読み直し、消せる（最後にロールバック）', async () => {
        const before = await countCalendars();
        queryRunner = dataSource.createQueryRunner();
        await queryRunner.connect();
        await queryRunner.startTransaction();
        try {
            const manager = queryRunner.manager;
            const holidayId = await findRegularId(queryRunner, '土休日ダイヤ');
            const weekdayId = await findRegularId(queryRunner, '平日ダイヤ');
            const holiday = await repository.findById(manager, holidayId, {
                lock: true,
            });
            const weekday = await repository.findById(manager, weekdayId);
            expect(holiday).toBeInstanceOf(RegularCalendar);
            expect(weekday).toBeInstanceOf(RegularCalendar);
            if (
                !(holiday instanceof RegularCalendar) ||
                !(weekday instanceof RegularCalendar)
            ) {
                throw new Error('unreachable');
            }

            // 臨時（運転日 3 日・土日月）
            const special = SpecialCalendar.create({
                serviceId: holiday.props.serviceId,
                calendarName: 'TEST 臨時',
                parents: [holiday, weekday],
                operationMode: 'append',
                operatingDates: ['2027-03-22', '2027-03-20', '2027-03-21'],
            });
            await repository.save(manager, special);
            const loadedSpecial = await repository.findById(
                manager,
                special.id.value,
            );
            expect(loadedSpecial).toBeInstanceOf(SpecialCalendar);
            if (!(loadedSpecial instanceof SpecialCalendar)) {
                throw new Error('unreachable');
            }
            expect(loadedSpecial.props).toEqual({
                ...special.props,
                parentIds: [holidayId, weekdayId].sort(),
            });
            expect(loadedSpecial.props.operatingDates).toEqual([
                '2027-03-20',
                '2027-03-21',
                '2027-03-22',
            ]);

            // 運転日の変更は差分で反映され、残る行の id は変わらない
            const idsBefore: { id: string; date: string }[] =
                await queryRunner.query(
                    'SELECT id, date::text AS date FROM calendar_dates WHERE calendar_id = $1',
                    [special.id.value],
                );
            loadedSpecial.update({
                operatingDates: ['2027-03-20', '2027-03-21', '2027-03-23'],
            });
            await repository.save(manager, loadedSpecial);
            const idsAfter: { id: string; date: string }[] =
                await queryRunner.query(
                    'SELECT id, date::text AS date FROM calendar_dates WHERE calendar_id = $1',
                    [special.id.value],
                );
            const keptBefore = idsBefore
                .filter((r) => r.date !== '2027-03-22')
                .sort((a, b) => a.date.localeCompare(b.date));
            const keptAfter = idsAfter
                .filter((r) => r.date !== '2027-03-23')
                .sort((a, b) => a.date.localeCompare(b.date));
            expect(keptAfter).toEqual(keptBefore);
            expect(idsAfter.map((r) => r.date).sort()).toEqual([
                '2027-03-20',
                '2027-03-21',
                '2027-03-23',
            ]);

            expect(
                (
                    await repository.findSpecialsActiveOn(manager, [
                        '2027-03-23',
                    ])
                ).map((c) => c.id.value),
            ).toEqual([special.id.value]);
            expect(await repository.findSpecialsActiveOn(manager, [])).toEqual(
                [],
            );

            // 運休日つき（親は土休日）。運転日のうち土休日が有効な日の type2
            const cancellable = CancellableCalendar.createFor(holiday, [
                loadedSpecial,
            ]);
            await repository.save(manager, cancellable);
            const loadedCancellable = await repository.findById(
                manager,
                cancellable.id.value,
            );
            expect(loadedCancellable).toBeInstanceOf(CancellableCalendar);
            if (!(loadedCancellable instanceof CancellableCalendar)) {
                throw new Error('unreachable');
            }
            const expectedRows = loadedSpecial.props.operatingDates
                .filter((d) => holiday.isActiveOn(d))
                .map((date) => ({ date, exceptionType: 2 }));
            expect(expectedRows.length).toBeGreaterThan(0);
            // 親の type1（祝日など）の行も写されるので、運休日の type2 だけを見る
            expect(
                loadedCancellable.props.rows.filter(
                    (r) => r.exceptionType === 2,
                ),
            ).toEqual(expectedRows);
            expect(loadedCancellable.props.rows).toEqual(
                cancellable.props.rows,
            );
            expect(loadedCancellable.props.parentId).toBe(holidayId);
            expect(loadedCancellable.props.sourceSpecialIds).toEqual([
                special.id.value,
            ]);

            const children = await repository.findChildren(manager, holidayId);
            expect(children.specials.map((c) => c.id.value)).toContain(
                special.id.value,
            );
            expect(children.cancellables.map((c) => c.id.value)).toContain(
                cancellable.id.value,
            );

            expect(
                await repository.countUsage(manager, special.id.value),
            ).toEqual({ tripCount: 0, operationCount: 0 });
            expect(
                (
                    await repository.findOperationNumbers(manager, [
                        special.id.value,
                    ])
                ).size,
            ).toBe(0);

            // 削除（運休日つき → 臨時の順）
            await repository.delete(manager, loadedCancellable);
            await repository.delete(manager, loadedSpecial);
            expect(
                await repository.findById(manager, cancellable.id.value),
            ).toBeNull();
            expect(
                await repository.findById(manager, special.id.value),
            ).toBeNull();
            const leftovers: { n: string }[] = await queryRunner.query(
                `SELECT count(*) AS n FROM calendar_dates WHERE calendar_id = ANY($1)`,
                [[special.id.value, cancellable.id.value]],
            );
            expect(Number(leftovers[0].n)).toBe(0);
        } finally {
            await queryRunner.rollbackTransaction();
            await queryRunner.release();
        }
        expect(await countCalendars()).toBe(before);
    });
});

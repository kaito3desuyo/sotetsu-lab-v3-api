import { DataSource, QueryRunner } from 'typeorm';
import { DataSourceConfig } from '../src/core/configs/database.config.js';
import { parseSelection } from '../src/core/utils/selection/parse-selection.js';
import { OperationModel } from '../src/libs/operation/infrastructure/models/operation.model.js';
import { OperationQuery } from '../src/libs/operation/infrastructure/queries/operation.query.js';
import { OPERATION_WITH_TRIPS_SELECTION_TREE } from '../src/libs/operation/usecase/operation-with-trips-selection.js';

// 手元の DB だけで動かす。書き込みはすべてロールバックするトランザクションの中
describe('運用の列車一覧からほかの臨時ダイヤの列車を外す (e2e・手元の DB)', () => {
    const dataSource = new DataSource({ ...DataSourceConfig, logging: false });
    let queryRunner: QueryRunner;

    beforeAll(async () => {
        await dataSource.initialize();
    });
    afterAll(async () => {
        await dataSource.destroy();
    });

    async function one<T>(sql: string): Promise<T | undefined> {
        const rows: T[] = await queryRunner.query(sql);
        return rows[0];
    }

    it('定期の運用では臨時の列車だけが外れ、臨時自身の運用では臨時の列車が返る', async () => {
        queryRunner = dataSource.createQueryRunner();
        await queryRunner.connect();
        await queryRunner.startTransaction();
        try {
            // 手元の DB には臨時も運休日つきもない。ロールバックの中で、定期のカレンダーを複製して作る
            const regular = await one<{ id: string }>(`
                SELECT c.id FROM calendars c
                WHERE (SELECT count(*) FROM trips t WHERE t.calendar_id = c.id) >= 3
                LIMIT 1`);
            if (!regular)
                throw new Error('手元の DB に列車を持つカレンダーが無い');
            const clone = async (name: string) =>
                (await one<{ id: string }>(`
                    INSERT INTO calendars (service_id, calendar_name, sunday, monday, tuesday, wednesday, thursday, friday, saturday, start_date, end_date)
                    SELECT service_id, '${name}', sunday, monday, tuesday, wednesday, thursday, friday, saturday, start_date, end_date
                    FROM calendars WHERE id = '${regular.id}' RETURNING id`))!;
            const cancellable = await clone('e2e-cancellable');
            const special = await clone('e2e-special');
            await queryRunner.query(
                `INSERT INTO calendar_parents (calendar_id, parent_calendar_id) VALUES ('${cancellable.id}', '${regular.id}')`,
            );
            await queryRunner.query(
                `INSERT INTO calendar_parents (calendar_id, parent_calendar_id) VALUES ('${special.id}', '${regular.id}')`,
            );
            await queryRunner.query(
                `INSERT INTO calendar_special_settings (calendar_id, operation_mode) VALUES ('${special.id}', 'append')`,
            );
            const picked: { id: string }[] = await queryRunner.query(
                `SELECT id FROM trips WHERE calendar_id = '${regular.id}' LIMIT 4`,
            );
            const [regularTrip, cancellableTrip, specialTrip, nullTripId] =
                picked.map((t) => t.id);
            await queryRunner.query(
                `UPDATE trips SET calendar_id = '${cancellable.id}' WHERE id = '${cancellableTrip}'`,
            );
            await queryRunner.query(
                `UPDATE trips SET calendar_id = '${special.id}' WHERE id = '${specialTrip}'`,
            );
            const nullTrip = nullTripId ? { id: nullTripId } : undefined;
            if (nullTrip) {
                await queryRunner.query(
                    `UPDATE trips SET calendar_id = NULL WHERE id = '${nullTrip.id}'`,
                );
            }

            const regularOp = (await one<{ id: string }>(`
                INSERT INTO operations (calendar_id, operation_number)
                VALUES ('${regular.id}', 'E2E-OPTRIPS') RETURNING id`))!.id;
            const specialOp = (await one<{ id: string }>(`
                INSERT INTO operations (calendar_id, operation_number)
                VALUES ('${special.id}', 'E2E-OPTRIPS-S') RETURNING id`))!.id;
            const link = (tripId: string, operationId: string) =>
                queryRunner.query(
                    `INSERT INTO trip_operation_lists (trip_id, operation_id) VALUES ('${tripId}', '${operationId}')`,
                );
            await link(regularTrip, regularOp);
            await link(cancellableTrip, regularOp);
            await link(specialTrip, regularOp);
            if (nullTrip) await link(nullTrip.id, regularOp);
            await link(specialTrip, specialOp);

            const query = new OperationQuery(
                queryRunner.manager.getRepository(OperationModel),
            );
            const expectedRegular = [
                regularTrip,
                cancellableTrip,
                ...(nullTrip ? [nullTrip.id] : []),
            ].sort();
            const selection = parseSelection(
                {
                    include: 'trips',
                    fields: { tripOperationList: 'tripId' },
                },
                OPERATION_WITH_TRIPS_SELECTION_TREE,
            )!;
            const ids = (rows: { tripId?: string; trip?: { id: string } }[]) =>
                rows.map((r) => r.tripId ?? r.trip!.id).sort();

            // 定期の運用: 臨時の列車だけが返らない（4 つの問い合わせすべて）
            const one1 = await query.findOneWithTrips({
                operationId: regularOp,
            });
            expect(ids(one1!.trips as never)).toEqual(expectedRegular);
            const many1 = await query.findManyWithTrips({
                calendarIds: [regular.id],
            });
            const m1 = many1.find((o) => o.operation.id === regularOp)!;
            expect(ids(m1.trips as never)).toEqual(expectedRegular);
            const oneSel = await query.findOneWithTripsWithSelection(
                { operationId: regularOp },
                selection,
            );
            expect(ids(oneSel!.trips as never)).toEqual(expectedRegular);
            const manySel = await query.findManyWithTripsWithSelection(
                { calendarIds: [regular.id] },
                selection,
            );
            const ms = manySel.find(
                (o) => (o.operation as { id: string }).id === regularOp,
            )!;
            expect(ids(ms.trips as never)).toEqual(expectedRegular);

            // 臨時自身の運用: 臨時の列車を今までどおり返す
            const own = await query.findOneWithTrips({
                operationId: specialOp,
            });
            expect(ids(own!.trips as never)).toEqual([specialTrip]);
            const ownSel = await query.findManyWithTripsWithSelection(
                { calendarIds: [special.id] },
                selection,
            );
            const os = ownSel.find(
                (o) => (o.operation as { id: string }).id === specialOp,
            )!;
            expect(ids(os.trips as never)).toEqual([specialTrip]);
        } finally {
            await queryRunner.rollbackTransaction();
            await queryRunner.release();
        }
    });
});

describe('臨時ダイヤの日の運用の列車 (e2e・手元の DB)', () => {
    const dataSource = new DataSource({ ...DataSourceConfig, logging: false });

    beforeAll(async () => {
        await dataSource.initialize();
    });
    afterAll(async () => {
        await dataSource.destroy();
    });

    it('scope を付けると S の列車は親の運用に残り、S が運休させる運休日つきの列車だけ外れる', async () => {
        const queryRunner = dataSource.createQueryRunner();
        await queryRunner.connect();
        await queryRunner.startTransaction();
        try {
            const one = async <T>(sql: string): Promise<T> =>
                ((await queryRunner.query(sql)) as T[])[0]!;
            const regular = await one<{ id: string } | undefined>(`
                SELECT c.id FROM calendars c
                WHERE (SELECT count(*) FROM trips t WHERE t.calendar_id = c.id) >= 5
                  AND NOT EXISTS (SELECT 1 FROM calendar_parents p WHERE p.calendar_id = c.id)
                  AND NOT EXISTS (SELECT 1 FROM calendar_special_settings s WHERE s.calendar_id = c.id)
                LIMIT 1`);
            if (!regular)
                throw new Error(
                    '手元の DB に列車を 5 本以上持つ定期のカレンダーが無い',
                );
            const clone = async (name: string) =>
                (
                    await one<{ id: string }>(`
                    INSERT INTO calendars (service_id, calendar_name, sunday, monday, tuesday, wednesday, thursday, friday, saturday, start_date, end_date)
                    SELECT service_id, '${name}', sunday, monday, tuesday, wednesday, thursday, friday, saturday, start_date, end_date
                    FROM calendars WHERE id = '${regular.id}' RETURNING id`)
                ).id;
            const specialId = await clone('e2e-sd-special');
            const otherSpecialId = await clone('e2e-sd-other');
            const c1 = await clone('e2e-sd-cancellable-1');
            const c2 = await clone('e2e-sd-cancellable-2');
            for (const id of [specialId, otherSpecialId, c1, c2]) {
                await queryRunner.query(
                    `INSERT INTO calendar_parents (calendar_id, parent_calendar_id) VALUES ('${id}', '${regular.id}')`,
                );
            }
            for (const id of [specialId, otherSpecialId]) {
                await queryRunner.query(
                    `INSERT INTO calendar_special_settings (calendar_id, operation_mode) VALUES ('${id}', 'append')`,
                );
            }
            await queryRunner.query(
                `INSERT INTO calendar_cancellation_sources (cancellable_calendar_id, special_calendar_id) VALUES ('${c1}', '${specialId}')`,
            );

            const picked: { id: string }[] = await queryRunner.query(
                `SELECT id FROM trips WHERE calendar_id = '${regular.id}' LIMIT 5`,
            );
            const [tR, tS, tT, tC1, tC2] = picked.map((t) => t.id) as [
                string,
                string,
                string,
                string,
                string,
            ];
            const move = (trip: string, calendarId: string) =>
                queryRunner.query(
                    `UPDATE trips SET calendar_id = '${calendarId}' WHERE id = '${trip}'`,
                );
            await move(tS, specialId);
            await move(tT, otherSpecialId);
            await move(tC1, c1);
            await move(tC2, c2);

            const regularOp = (
                await one<{ id: string }>(`
                INSERT INTO operations (calendar_id, operation_number)
                VALUES ('${regular.id}', 'E2E-OPSD') RETURNING id`)
            ).id;
            const specialOp = (
                await one<{ id: string }>(`
                INSERT INTO operations (calendar_id, operation_number)
                VALUES ('${specialId}', 'E2E-OPSD-S') RETURNING id`)
            ).id;
            const link = (tripId: string, operationId: string) =>
                queryRunner.query(
                    `INSERT INTO trip_operation_lists (trip_id, operation_id) VALUES ('${tripId}', '${operationId}')`,
                );
            for (const t of [tR, tS, tT, tC1, tC2]) await link(t, regularOp);
            await link(tS, specialOp);
            await link(tT, specialOp);
            await link(tC1, specialOp);

            const query = new OperationQuery(
                queryRunner.manager.getRepository(OperationModel),
            );
            const scope = {
                specialCalendarId: specialId,
                cancelledCalendarIds: [c1],
            };
            const selection = parseSelection(
                {
                    include: 'trips',
                    fields: { tripOperationList: 'tripId' },
                },
                OPERATION_WITH_TRIPS_SELECTION_TREE,
            )!;
            const ids = (rows: { tripId?: string; trip?: { id: string } }[]) =>
                rows.map((r) => r.tripId ?? r.trip!.id).sort();
            const expectedRegularScoped = [tR, tS, tC2].sort();
            // 運休させた C1 の列車も、S 自身の運用からは外れない
            const expectedSpecial = [tS, tC1].sort();
            const expectedRegularPlain = [tR, tC1, tC2].sort();

            // scope あり: R の運用は R・S・C2、S の運用は S・C1（T だけ外れる）
            const many = await query.findManyWithTrips({
                calendarIds: [regular.id, specialId],
                scope,
            });
            expect(
                ids(
                    many.find((o) => o.operation.id === regularOp)!
                        .trips as never,
                ),
            ).toEqual(expectedRegularScoped);
            expect(
                ids(
                    many.find((o) => o.operation.id === specialOp)!
                        .trips as never,
                ),
            ).toEqual(expectedSpecial);

            const manySel = await query.findManyWithTripsWithSelection(
                { calendarIds: [regular.id, specialId], scope },
                selection,
            );
            const selTrips = (id: string) =>
                ids(
                    manySel.find(
                        (o) => (o.operation as { id: string }).id === id,
                    )!.trips as never,
                );
            expect(selTrips(regularOp)).toEqual(expectedRegularScoped);
            expect(selTrips(specialOp)).toEqual(expectedSpecial);

            const oneR = await query.findOneWithTrips({
                operationId: regularOp,
                scope,
            });
            expect(ids(oneR!.trips as never)).toEqual(expectedRegularScoped);
            const oneS = await query.findOneWithTrips({
                operationId: specialOp,
                scope,
            });
            expect(ids(oneS!.trips as never)).toEqual(expectedSpecial);
            const oneRSel = await query.findOneWithTripsWithSelection(
                { operationId: regularOp, scope },
                selection,
            );
            expect(ids(oneRSel!.trips as never)).toEqual(expectedRegularScoped);
            const oneSSel = await query.findOneWithTripsWithSelection(
                { operationId: specialOp, scope },
                selection,
            );
            expect(ids(oneSSel!.trips as never)).toEqual(expectedSpecial);

            // 運休させる元が無い scope でも S の列車は残り、C1 は外れない
            const noCancel = await query.findOneWithTrips({
                operationId: regularOp,
                scope: {
                    specialCalendarId: specialId,
                    cancelledCalendarIds: [],
                },
            });
            expect(ids(noCancel!.trips as never)).toEqual(
                [tR, tS, tC1, tC2].sort(),
            );

            // scope なし: 今と同じ（R・C1・C2）
            const plain = await query.findManyWithTrips({
                calendarIds: [regular.id],
            });
            expect(
                ids(
                    plain.find((o) => o.operation.id === regularOp)!
                        .trips as never,
                ),
            ).toEqual(expectedRegularPlain);
            const plainOne = await query.findOneWithTrips({
                operationId: regularOp,
            });
            expect(ids(plainOne!.trips as never)).toEqual(expectedRegularPlain);
            const plainSel = await query.findOneWithTripsWithSelection(
                { operationId: regularOp },
                selection,
            );
            expect(ids(plainSel!.trips as never)).toEqual(expectedRegularPlain);
            // scope なしの S の運用: 運休日つきは臨時でないので残り、別の臨時 T だけ外れる
            const plainS = await query.findOneWithTrips({
                operationId: specialOp,
            });
            expect(ids(plainS!.trips as never)).toEqual([tS, tC1].sort());
        } finally {
            await queryRunner.rollbackTransaction();
            await queryRunner.release();
        }
    });
});

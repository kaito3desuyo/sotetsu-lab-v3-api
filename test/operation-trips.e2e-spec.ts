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
                calendarId: regular.id,
            });
            const m1 = many1.find((o) => o.operation.id === regularOp)!;
            expect(ids(m1.trips as never)).toEqual(expectedRegular);
            const oneSel = await query.findOneWithTripsWithSelection(
                { operationId: regularOp },
                selection,
            );
            expect(ids(oneSel!.trips as never)).toEqual(expectedRegular);
            const manySel = await query.findManyWithTripsWithSelection(
                { calendarId: regular.id },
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
                { calendarId: special.id },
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

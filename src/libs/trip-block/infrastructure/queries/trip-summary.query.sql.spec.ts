import { DataSource } from 'typeorm';
import { ENTITIES } from '../../../../core/configs/entities.js';
import { TripModel } from '../../../trip/infrastructure/models/trip.model.js';
import { TripSummaryQuery } from './trip-summary.query.js';

/** 実際に組まれる SQL を確かめる（DB には繋がない。メタデータだけを組む） */
describe('TripSummaryQuery の SQL', () => {
    let sqls: string[];
    let query: TripSummaryQuery;

    beforeAll(async () => {
        const dataSource = new DataSource({
            type: 'postgres',
            entities: ENTITIES as never,
        });
        await (
            dataSource as unknown as { buildMetadatas: () => Promise<void> }
        ).buildMetadatas();
        const repository = dataSource.getRepository(TripModel);
        query = new TripSummaryQuery({
            createQueryBuilder: (alias: string) => {
                const qb = repository.createQueryBuilder(alias);
                qb.getRawMany = (async () => {
                    sqls.push(qb.getQuery());
                    return [];
                }) as never;
                return qb;
            },
        } as never);
    });

    beforeEach(() => {
        sqls = [];
    });

    const timesScans = (sql: string): number =>
        sql.match(/FROM times tm/g)?.length ?? 0;

    it('times は始発と終着で 1 回ずつ引く（列ごとの相関サブクエリにしない）', async () => {
        await query.findManyByCalendarIds({
            calendarIds: ['c1'],
            tripDirection: 0,
        });
        expect(timesScans(sqls[0])).toBe(2);
    });

    it('駅で絞るときは、駅の行を引く 1 回だけ増える', async () => {
        await query.findManyByCalendarIds({
            calendarIds: ['c1'],
            stationId: 's1',
        });
        expect(timesScans(sqls[0])).toBe(3);
    });

    it('まとまりで引くときも、times は 2 回', async () => {
        await query.findManyByTripBlockId('b1');
        expect(timesScans(sqls[0])).toBe(2);
    });
});

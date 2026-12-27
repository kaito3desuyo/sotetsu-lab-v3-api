import { DataSource } from 'typeorm';
import { ENTITIES } from '../../../../core/configs/entities.js';
import { CalendarModel } from '../models/calendar.model.js';
import { CalendarQuery } from './calendar.query.js';

/** 実際に組まれる SQL を確かめる（DB には繋がない。メタデータだけを組む） */
describe('CalendarQuery.findRegularsForRevision の SQL', () => {
    it('親を持つもの（運休日つき）と臨時の設定を持つものを除き、calendars だけを読む', async () => {
        const dataSource = new DataSource({
            type: 'postgres',
            entities: ENTITIES as never,
        });
        await (
            dataSource as unknown as { buildMetadatas: () => Promise<void> }
        ).buildMetadatas();
        const repository = dataSource.getRepository(CalendarModel);
        const sqls: string[] = [];
        const manager = {
            getRepository: () => ({
                createQueryBuilder: (alias: string) => {
                    const qb = repository.createQueryBuilder(alias);
                    qb.getMany = (async () => {
                        sqls.push(qb.getQuery());
                        return [];
                    }) as never;
                    return qb;
                },
            }),
        };

        await new CalendarQuery(
            undefined as never,
            undefined as never,
            undefined as never,
            undefined as never,
            undefined as never,
        ).findRegularsForRevision(manager as never);

        expect(sqls).toHaveLength(1);
        const sql = sqls[0];
        expect(sql).toMatch(/NOT EXISTS \(SELECT 1 FROM "calendar_parents"/);
        expect(sql).toMatch(
            /NOT EXISTS \(SELECT 1 FROM "calendar_special_settings"/,
        );
        expect(sql).not.toMatch(/JOIN/);
    });
});

import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Brackets, EntityManager } from 'typeorm';
import { OperationSightingModel } from '../../../operation-sighting/infrastructure/models/operation-sighting.model.js';
import { TripOperationListModel } from '../../../trip/infrastructure/models/trip-operation-list.model.js';
import { TripModel } from '../../../trip/infrastructure/models/trip.model.js';
import { OperationModel } from '../models/operation.model.js';

/**
 * `operations` の書き込み。どのメソッドも呼び出し側のトランザクションの manager で動く。
 */
@Injectable()
export class OperationCommand {
    async findById(
        manager: EntityManager,
        id: string,
        options: { lock?: boolean } = {},
    ): Promise<OperationModel | null> {
        const qb = manager
            .createQueryBuilder(OperationModel, 'o')
            .where('o.id = :id', { id });
        if (options.lock) {
            qb.setLock('pessimistic_write');
        }
        return qb.getOne();
    }

    /** 渡した id の運用。id の昇順で返す。lock なら FOR UPDATE で押さえる（目撃の投稿と競らせない） */
    async findByIds(
        manager: EntityManager,
        ids: string[],
        options: { lock?: boolean } = {},
    ): Promise<OperationModel[]> {
        if (ids.length === 0) {
            return [];
        }
        const qb = manager
            .createQueryBuilder(OperationModel, 'o')
            .where('o.id IN (:...ids)', { ids })
            .orderBy('o.id', 'ASC');
        if (options.lock) {
            qb.setLock('pessimistic_write');
        }
        return qb.getMany();
    }

    /**
     * 渡した運用ごとの、残っている trip_operation_lists と目撃の数（GROUP BY の 2 本）。
     * どちらも無い運用は Map に入れず、入れた分だけ 0 でない
     */
    async countUsageByIds(
        manager: EntityManager,
        ids: string[],
    ): Promise<
        Map<string, { tripOperationListCount: number; sightingCount: number }>
    > {
        const usage = new Map<
            string,
            { tripOperationListCount: number; sightingCount: number }
        >();
        if (ids.length === 0) {
            return usage;
        }
        const lists = await manager
            .createQueryBuilder(TripOperationListModel, 'l')
            .select('l.operationId', 'operationId')
            .addSelect('COUNT(*)', 'count')
            .where('l.operationId IN (:...ids)', { ids })
            .groupBy('l.operationId')
            .getRawMany<{ operationId: string; count: string }>();
        const sightings = await manager
            .createQueryBuilder(OperationSightingModel, 's')
            .select('s.operationId', 'operationId')
            .addSelect('COUNT(*)', 'count')
            .where('s.operationId IN (:...ids)', { ids })
            .groupBy('s.operationId')
            .getRawMany<{ operationId: string; count: string }>();
        const entry = (id: string) => {
            let e = usage.get(id);
            if (!e) {
                e = { tripOperationListCount: 0, sightingCount: 0 };
                usage.set(id, e);
            }
            return e;
        };
        for (const r of lists) {
            entry(r.operationId).tripOperationListCount = Number(r.count);
        }
        for (const r of sightings) {
            entry(r.operationId).sightingCount = Number(r.count);
        }
        return usage;
    }

    /** 足した運用を、番号の昇順で返す */
    async insertMany(
        manager: EntityManager,
        items: { calendarId: string; operationNumber: string }[],
    ): Promise<OperationModel[]> {
        if (items.length === 0) {
            return [];
        }
        const result = await manager
            .createQueryBuilder()
            .insert()
            .into(OperationModel)
            .values(items)
            .execute();
        const ids = result.identifiers.map((i) => i.id as string);
        return manager
            .createQueryBuilder(OperationModel, 'o')
            .where('o.id IN (:...ids)', { ids })
            .orderBy('o.operationNumber', 'ASC')
            .getMany();
    }

    async deleteByIds(manager: EntityManager, ids: string[]): Promise<void> {
        if (ids.length === 0) {
            return;
        }
        await manager
            .createQueryBuilder()
            .delete()
            .from(OperationModel)
            .where('id IN (:...ids)', { ids })
            .execute();
    }

    /** その臨時の運用の id。lock なら FOR UPDATE で押さえる（目撃の投稿と競らせない） */
    async findIdsByCalendarId(
        manager: EntityManager,
        calendarId: string,
        options: { lock?: boolean } = {},
    ): Promise<string[]> {
        const qb = manager
            .createQueryBuilder(OperationModel, 'o')
            .where('o.calendarId = :calendarId', { calendarId })
            .orderBy('o.id', 'ASC');
        if (options.lock) {
            qb.setLock('pessimistic_write');
        }
        return (await qb.getMany()).map((o) => o.id);
    }

    /** そのカレンダーの運用の行。id の昇順。lock なら FOR UPDATE で押さえる（目撃の投稿と競らせない） */
    async findByCalendarId(
        manager: EntityManager,
        calendarId: string,
        options: { lock?: boolean } = {},
    ): Promise<OperationModel[]> {
        const qb = manager
            .createQueryBuilder(OperationModel, 'o')
            .where('o.calendarId = :calendarId', { calendarId })
            .orderBy('o.id', 'ASC');
        if (options.lock) {
            qb.setLock('pessimistic_write');
        }
        return qb.getMany();
    }

    /** 渡した運用に付いている目撃の数 */
    async countSightingsByOperationIds(
        manager: EntityManager,
        operationIds: string[],
    ): Promise<number> {
        if (operationIds.length === 0) {
            return 0;
        }
        return manager
            .createQueryBuilder(OperationSightingModel, 's')
            .where('s.operationId IN (:...operationIds)', { operationIds })
            .getCount();
    }

    /** 渡した運用の trip_operation_lists が載っている列車の calendar_id（重複なし）。画面の失効の対象を決める */
    async findTripCalendarIdsByOperationIds(
        manager: EntityManager,
        operationIds: string[],
    ): Promise<string[]> {
        if (operationIds.length === 0) {
            return [];
        }
        const rows = await manager
            .createQueryBuilder(TripOperationListModel, 'l')
            .innerJoin(TripModel, 't', 't.id = l.tripId')
            .select('DISTINCT t.calendarId', 'calendarId')
            .where('l.operationId IN (:...operationIds)', { operationIds })
            .getRawMany<{ calendarId: string }>();
        return rows.map((r) => r.calendarId);
    }

    /**
     * 渡した運用の trip_operation_lists を指している next を NULL にする。
     * 消す行を指す next を残さないための防御（写した行は普通、写した行しか指さない）
     */
    async clearNextReferencesToOperations(
        manager: EntityManager,
        operationIds: string[],
    ): Promise<void> {
        if (operationIds.length === 0) {
            return;
        }
        const qb = manager.createQueryBuilder();
        await qb
            .update(TripOperationListModel)
            .set({ nextTripOperationListId: null })
            .where(
                `next_trip_operation_list_id IN ${qb
                    .subQuery()
                    .select('d.id')
                    .from(TripOperationListModel, 'd')
                    .where('d.operationId IN (:...operationIds)')
                    .getQuery()}`,
                { operationIds },
            )
            // 消す行どうしの next は触らない（消す行の外から指しているものだけ NULL にする）
            .andWhere('operation_id NOT IN (:...operationIds)')
            .execute();
    }

    /** 渡した運用の trip_operation_lists を消す */
    async deleteTripOperationListsByOperationIds(
        manager: EntityManager,
        operationIds: string[],
    ): Promise<void> {
        if (operationIds.length === 0) {
            return;
        }
        await manager
            .createQueryBuilder()
            .delete()
            .from(TripOperationListModel)
            .where('operation_id IN (:...operationIds)', { operationIds })
            .execute();
    }

    /** その臨時の運用が指す列車のうち、渡した列車の id に入っているもの */
    async findTripIdsReferencedByCalendar(
        manager: EntityManager,
        calendarId: string,
        tripIds: string[],
    ): Promise<Set<string>> {
        if (tripIds.length === 0) {
            return new Set();
        }
        const rows = await manager
            .createQueryBuilder(TripOperationListModel, 'l')
            .innerJoin(OperationModel, 'o', 'o.id = l.operationId')
            .select('DISTINCT l.tripId', 'tripId')
            .where('o.calendarId = :calendarId', { calendarId })
            .andWhere('l.tripId IN (:...tripIds)', { tripIds })
            .getRawMany<{ tripId: string }>();
        return new Set(rows.map((r) => r.tripId));
    }

    /** 渡した運用に載っている trip_operation_lists の数 */
    async countTripOperationListsByOperationIds(
        manager: EntityManager,
        operationIds: string[],
    ): Promise<number> {
        if (operationIds.length === 0) {
            return 0;
        }
        return manager
            .createQueryBuilder(TripOperationListModel, 'l')
            .where('l.operationId IN (:...operationIds)', { operationIds })
            .getCount();
    }

    /** その運用に残っている trip_operation_lists と目撃の数 */
    async countUsage(
        manager: EntityManager,
        operationId: string,
    ): Promise<{ tripOperationListCount: number; sightingCount: number }> {
        const tripOperationListCount = await manager
            .createQueryBuilder(TripOperationListModel, 't')
            .where('t.operationId = :operationId', { operationId })
            .getCount();
        const sightingCount = await manager
            .createQueryBuilder(OperationSightingModel, 's')
            .where('s.operationId = :operationId', { operationId })
            .getCount();
        return { tripOperationListCount, sightingCount };
    }

    /**
     * 親の定期の運用を、同じ番号で臨時へ写す。親の行は変えない。
     * trip_operation_lists は、列車の calendar_id が親のものに加えて、親の運休日つきのうち
     * この臨時が運休させていないもの（ほかの臨時が置き換えた列車。この臨時の日も走る）を写す。
     * この臨時自身が置き換えた列車（その運休日つきの元に、この臨時が入っているもの）は除く。
     * 2 回に分けて書く: まず next を NULL にして作り、古い id → 新しい id の対応でつなぎ直す。
     * 写さなかった行を指す next は NULL のままにする
     */
    async copyFromParent(
        manager: EntityManager,
        input: { fromCalendarId: string; toCalendarId: string },
    ): Promise<OperationModel[]> {
        const parentOps = await manager
            .createQueryBuilder(OperationModel, 'o')
            .where('o.calendarId = :id', { id: input.fromCalendarId })
            .orderBy('o.operationNumber', 'ASC')
            .addOrderBy('o.id', 'ASC')
            .getMany();
        if (parentOps.length === 0) {
            return [];
        }
        // id は先に振る（RETURNING の並びに頼らず、古い id → 新しい id の対応を作るため）
        const opIdMap = new Map(parentOps.map((o) => [o.id, randomUUID()]));
        const newOpIds = [...opIdMap.values()];
        await manager
            .createQueryBuilder()
            .insert()
            .into(OperationModel)
            .values(
                parentOps.map((o) => ({
                    id: opIdMap.get(o.id),
                    calendarId: input.toCalendarId,
                    operationNumber: o.operationNumber,
                })),
            )
            .execute();

        const rows = await manager
            .createQueryBuilder(TripOperationListModel, 'l')
            .innerJoin(TripModel, 't', 't.id = l.tripId')
            .where('l.operationId IN (:...opIds)', {
                opIds: parentOps.map((o) => o.id),
            })
            .andWhere(
                new Brackets((qb) => {
                    qb.where('t.calendarId = :from', {
                        from: input.fromCalendarId,
                    }).orWhere(
                        `(EXISTS (SELECT 1 FROM calendar_parents cp
                                  WHERE cp.calendar_id = t.calendar_id
                                    AND cp.parent_calendar_id = :from)
                          AND EXISTS (SELECT 1 FROM calendar_cancellation_sources cc
                                      WHERE cc.cancellable_calendar_id = t.calendar_id)
                          AND NOT EXISTS (SELECT 1 FROM calendar_cancellation_sources cx
                                          WHERE cx.cancellable_calendar_id = t.calendar_id
                                            AND cx.special_calendar_id = :to))`,
                        { from: input.fromCalendarId, to: input.toCalendarId },
                    );
                }),
            )
            .orderBy('l.id', 'ASC')
            .getMany();
        const chunkSize = 500;
        const idMap = new Map(rows.map((r) => [r.id, randomUUID()]));
        for (let i = 0; i < rows.length; i += chunkSize) {
            await manager
                .createQueryBuilder()
                .insert()
                .into(TripOperationListModel)
                .values(
                    rows.slice(i, i + chunkSize).map((r) => ({
                        id: idMap.get(r.id),
                        tripId: r.tripId,
                        operationId: opIdMap.get(r.operationId),
                        startStationId: r.startStationId,
                        endStationId: r.endStationId,
                        startTimeId: r.startTimeId,
                        endTimeId: r.endTimeId,
                        nextTripOperationListId: null,
                    })),
                )
                .execute();
        }
        // 写した行を指す next だけ、まとめてつなぎ直す（写さなかった行を指す next は NULL のまま）。
        // 行ごとの UPDATE だと往復が行数分になり、書き込みのロックを持つ間が長くなる
        const links = rows.flatMap((r) => {
            const next = r.nextTripOperationListId
                ? idMap.get(r.nextTripOperationListId)
                : undefined;
            const id = idMap.get(r.id);
            return next !== undefined && id !== undefined ? [{ id, next }] : [];
        });
        for (let i = 0; i < links.length; i += chunkSize) {
            const chunk = links.slice(i, i + chunkSize);
            const values = chunk
                .map((_, n) => `($${n * 2 + 1}::uuid, $${n * 2 + 2}::uuid)`)
                .join(', ');
            await manager.query(
                `UPDATE trip_operation_lists AS l
                 SET next_trip_operation_list_id = v.next_id
                 FROM (VALUES ${values}) AS v(id, next_id)
                 WHERE l.id = v.id`,
                chunk.flatMap((c) => [c.id, c.next]),
            );
        }
        return manager
            .createQueryBuilder(OperationModel, 'o')
            .where('o.id IN (:...ids)', { ids: newOpIds })
            .orderBy('o.operationNumber', 'ASC')
            .getMany();
    }
}

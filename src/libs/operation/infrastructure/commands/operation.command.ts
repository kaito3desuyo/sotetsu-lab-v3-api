import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { TripModel } from '../../../trip/infrastructure/models/trip.model.js';
import { OperationSightingModel } from '../../../operation-sighting/infrastructure/models/operation-sighting.model.js';
import { TripOperationListModel } from '../../../trip/infrastructure/models/trip-operation-list.model.js';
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
     * trip_operation_lists は、列車の calendar_id が親のものだけを写す（運休日つきへ移した列車は除く）。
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
        const opInsert = await manager
            .createQueryBuilder()
            .insert()
            .into(OperationModel)
            .values(
                parentOps.map((o) => ({
                    calendarId: input.toCalendarId,
                    operationNumber: o.operationNumber,
                })),
            )
            .execute();
        const newOpIds = opInsert.identifiers.map((i) => i.id as string);
        const opIdMap = new Map(
            parentOps.map((o, i) => [o.id, newOpIds[i]] as const),
        );

        const rows = await manager
            .createQueryBuilder(TripOperationListModel, 'l')
            .innerJoin(TripModel, 't', 't.id = l.tripId')
            .where('l.operationId IN (:...opIds)', {
                opIds: parentOps.map((o) => o.id),
            })
            .andWhere('t.calendarId = :from', { from: input.fromCalendarId })
            .orderBy('l.id', 'ASC')
            .getMany();
        if (rows.length > 0) {
            const chunkSize = 500;
            const idMap = new Map<string, string>();
            for (let i = 0; i < rows.length; i += chunkSize) {
                const chunk = rows.slice(i, i + chunkSize);
                const result = await manager
                    .createQueryBuilder()
                    .insert()
                    .into(TripOperationListModel)
                    .values(
                        chunk.map((r) => ({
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
                chunk.forEach((r, n) =>
                    idMap.set(r.id, result.identifiers[n].id as string),
                );
            }
            for (const r of rows) {
                const next = r.nextTripOperationListId;
                const newNext = next ? idMap.get(next) : undefined;
                if (newNext === undefined) continue;
                await manager
                    .createQueryBuilder()
                    .update(TripOperationListModel)
                    .set({ nextTripOperationListId: newNext })
                    .where('id = :id', { id: idMap.get(r.id) })
                    .execute();
            }
        }
        return manager
            .createQueryBuilder(OperationModel, 'o')
            .where('o.id IN (:...ids)', { ids: newOpIds })
            .orderBy('o.operationNumber', 'ASC')
            .getMany();
    }
}

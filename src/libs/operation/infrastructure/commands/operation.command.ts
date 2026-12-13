import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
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
    ): Promise<OperationModel | null> {
        return manager
            .createQueryBuilder(OperationModel, 'o')
            .where('o.id = :id', { id })
            .getOne();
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
}

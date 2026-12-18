import { Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { UseCaseError } from '../../../core/classes/custom-error.js';
import { UnexpectedError } from '../../../core/classes/unexpected-error.js';
import { calendarCacheTags } from '../../../core/modules/cdn-invalidation/cache-tags.js';
import { CdnInvalidation } from '../../../core/modules/cdn-invalidation/cdn-invalidation.js';
import { SharedCache } from '../../../core/modules/shared-cache/shared-cache.js';
import { SocketSignal } from '../../../core/modules/socket-signal/socket-signal.js';
import { OperationsDtoBuilder } from '../../operation/infrastructure/builders/operation.dto.builder.js';
import { OperationCommand } from '../../operation/infrastructure/commands/operation.command.js';
import { OperationDetailsDto } from '../../operation/usecase/dtos/operation-details.dto.js';
import { TripCalendarCommand } from '../../trip/infrastructure/commands/trip-calendar.command.js';
import { SpecialCalendar } from '../domain/calendar.domain.js';
import {
    TimetablePolicy,
    type TimetableChanges,
} from '../domain/timetable-policy.domain.js';
import { SpecialTimetableQuery } from '../infrastructure/queries/special-timetable.query.js';
import { CalendarRepository } from '../infrastructure/repositories/calendar.repository.js';
import { CreateSpecialTimetableDto } from './dtos/create-special-timetable.dto.js';
import { SpecialTimetableDetailsDto } from './dtos/special-timetable-details.dto.js';
import { UpdateSpecialTimetableDto } from './dtos/update-special-timetable.dto.js';
import { persistTimetableChanges } from './persist-timetable-changes.js';
import { TimetableSnapshotLoader } from './timetable-snapshot.loader.js';
import { lockTimetableWrites } from './timetable-write-lock.js';

function withTouched(
    changes: TimetableChanges,
    calendarIds: string[],
): TimetableChanges {
    return {
        ...changes,
        touchedCalendarIds: [
            ...new Set([...changes.touchedCalendarIds, ...calendarIds]),
        ],
    };
}

/**
 * 臨時ダイヤの書き込み。どれも 1 トランザクションで、
 * 最初に書き込みの直列化のロック → 定期を FOR UPDATE で押さえる → 読む → TimetablePolicy → 書く の順。
 * 失効と socket への合図はコミットのあとだけ。
 */
@Injectable()
export class SpecialTimetableV3Service {
    constructor(
        private readonly dataSource: DataSource,
        private readonly calendarRepository: CalendarRepository,
        private readonly snapshotLoader: TimetableSnapshotLoader,
        private readonly tripCalendarCommand: TripCalendarCommand,
        private readonly specialTimetableQuery: SpecialTimetableQuery,
        private readonly cdnInvalidation: CdnInvalidation,
        private readonly sharedCache: SharedCache,
        private readonly socketSignal: SocketSignal,
        private readonly operationCommand: OperationCommand,
    ) {}

    async findMany(params: {
        parentCalendarId?: string;
    }): Promise<SpecialTimetableDetailsDto[]> {
        return this.specialTimetableQuery.findMany(params);
    }

    async findOneById(id: string): Promise<SpecialTimetableDetailsDto> {
        return this.#getOne(id);
    }

    async create(
        dto: CreateSpecialTimetableDto,
    ): Promise<SpecialTimetableDetailsDto> {
        const { special, changes } = await this.dataSource.transaction(
            async (manager) => {
                await lockTimetableWrites(manager);
                const snapshot = await this.snapshotLoader.load(
                    manager,
                    dto.parentCalendarIds,
                    { dates: dto.operatingDates },
                );
                const result = TimetablePolicy.createSpecial(snapshot, dto);
                await this.#persist(manager, result.changes);
                return result;
            },
        );
        await this.#afterCommit(changes);
        return this.#getOne(special.id.value);
    }

    async update(
        id: string,
        dto: UpdateSpecialTimetableDto,
    ): Promise<SpecialTimetableDetailsDto> {
        const changes = await this.dataSource.transaction(async (manager) => {
            await lockTimetableWrites(manager);
            const current = await this.#findSpecial(manager, id);
            const snapshot = await this.snapshotLoader.load(
                manager,
                [...current.props.parentIds, ...(dto.parentCalendarIds ?? [])],
                {
                    dates: [
                        ...current.props.operatingDates,
                        ...(dto.operatingDates ?? []),
                    ],
                },
            );
            const result = TimetablePolicy.updateSpecial(snapshot, id, dto);
            await this.#persist(manager, result);
            return result;
        });
        await this.#afterCommit(changes);
        return this.#getOne(id);
    }

    async deleteOneById(id: string): Promise<void> {
        const changes = await this.dataSource.transaction(async (manager) => {
            await lockTimetableWrites(manager);
            const current = await this.#findSpecial(manager, id);
            const snapshot = await this.snapshotLoader.load(
                manager,
                current.props.parentIds,
                { dates: current.props.operatingDates },
            );
            // 運用の行を FOR UPDATE で押さえてから目撃を数える（removeOperation と同じ理由）
            const operationIds =
                await this.operationCommand.findIdsByCalendarId(manager, id, {
                    lock: true,
                });
            const { tripCount } = await this.calendarRepository.countUsage(
                manager,
                id,
            );
            const sightingCount =
                await this.operationCommand.countSightingsByOperationIds(
                    manager,
                    operationIds,
                );
            const result = TimetablePolicy.deleteSpecial(snapshot, id, {
                tripCount,
                sightingCount,
            });
            // 行を消す前に、その行が載っている列車のカレンダー（運休日つきも）を控える
            const listCalendarIds =
                await this.operationCommand.findTripCalendarIdsByOperationIds(
                    manager,
                    operationIds,
                );
            await this.operationCommand.clearNextReferencesToOperations(
                manager,
                operationIds,
            );
            await this.operationCommand.deleteTripOperationListsByOperationIds(
                manager,
                operationIds,
            );
            await this.operationCommand.deleteByIds(manager, operationIds);
            await this.#persist(manager, result);
            return withTouched(result, listCalendarIds);
        });
        await this.#afterCommit(changes);
    }

    async setReplacedTrips(
        id: string,
        tripIds: string[],
    ): Promise<SpecialTimetableDetailsDto> {
        const changes = await this.dataSource.transaction(async (manager) => {
            await lockTimetableWrites(manager);
            const current = await this.#findSpecial(manager, id);
            const snapshot = await this.snapshotLoader.load(
                manager,
                current.props.parentIds,
                { tripIds, dates: current.props.operatingDates },
            );
            const ownOperationTripIds =
                await this.operationCommand.findTripIdsReferencedByCalendar(
                    manager,
                    id,
                    tripIds,
                );
            const result = TimetablePolicy.setReplacedTrips(
                snapshot,
                id,
                tripIds,
                ownOperationTripIds,
            );
            await this.#persist(manager, result);
            return result;
        });
        await this.#afterCommit(changes);
        return this.#getOne(id);
    }

    async addOperations(
        id: string,
        operationNumbers: string[],
    ): Promise<OperationDetailsDto[]> {
        const { changes, created } = await this.dataSource.transaction(
            async (manager) => {
                await lockTimetableWrites(manager);
                const current = await this.#findSpecial(manager, id);
                const snapshot = await this.snapshotLoader.load(
                    manager,
                    current.props.parentIds,
                    { dates: current.props.operatingDates },
                );
                const result = TimetablePolicy.addOperations(snapshot, {
                    specialId: id,
                    operationNumbers,
                });
                await this.#persist(manager, result);
                const models = await this.operationCommand.insertMany(
                    manager,
                    result.operationsToCreate ?? [],
                );
                return { changes: result, created: models };
            },
        );
        await this.#afterCommit(changes);
        return OperationsDtoBuilder.buildFromModel(created);
    }

    async removeOperation(id: string, operationId: string): Promise<void> {
        const changes = await this.dataSource.transaction(async (manager) => {
            await lockTimetableWrites(manager);
            const current = await this.#findSpecial(manager, id);
            // 先に snapshot を読む（advisory lock → 定期の行の FOR UPDATE の順を守る）。
            // そのあとで運用の行を FOR UPDATE で押さえてから使用数を数える。押さえないと、数えたあとに
            // 目撃が投稿されて、消すときに外部キー違反（500）になる。押さえれば投稿側が待つ
            const snapshot = await this.snapshotLoader.load(
                manager,
                current.props.parentIds,
                { dates: current.props.operatingDates },
            );
            const operation = await this.operationCommand.findById(
                manager,
                operationId,
                { lock: true },
            );
            if (!operation || operation.calendarId !== id) {
                throw new NotFoundException('運用が見つかりません');
            }
            const usage = await this.operationCommand.countUsage(
                manager,
                operationId,
            );
            const result = TimetablePolicy.removeOperations(snapshot, {
                calendarId: id,
                operations: [
                    {
                        operationId,
                        operationNumber: operation.operationNumber,
                        ...usage,
                    },
                ],
            });
            await this.#persist(manager, result);
            await this.operationCommand.deleteByIds(
                manager,
                result.operationIdsToDelete ?? [],
            );
            return result;
        });
        await this.#afterCommit(changes);
    }

    async copyOperationsFromParent(id: string): Promise<OperationDetailsDto[]> {
        const { changes, created } = await this.dataSource.transaction(
            async (manager) => {
                await lockTimetableWrites(manager);
                const current = await this.#findSpecial(manager, id);
                const snapshot = await this.snapshotLoader.load(
                    manager,
                    current.props.parentIds,
                    { dates: current.props.operatingDates },
                );
                const result = TimetablePolicy.copyParentOperations(snapshot, {
                    specialId: id,
                });
                await this.#persist(manager, result);
                const { operationCopy } = result;
                if (!operationCopy) {
                    throw new UnexpectedError(
                        '運用を写す指示が返りませんでした',
                        { calendarId: id },
                    );
                }
                const models = await this.operationCommand.copyFromParent(
                    manager,
                    operationCopy,
                );
                // 写した行が載った列車のカレンダー（運休日つきも）の画面も捨てる
                const listCalendarIds =
                    await this.operationCommand.findTripCalendarIdsByOperationIds(
                        manager,
                        models.map((m) => m.id),
                    );
                return {
                    changes: withTouched(result, listCalendarIds),
                    created: models,
                };
            },
        );
        await this.#afterCommit(changes);
        return OperationsDtoBuilder.buildFromModel(created);
    }

    async #getOne(id: string): Promise<SpecialTimetableDetailsDto> {
        const dto = await this.specialTimetableQuery.findOneById(id);
        if (!dto) {
            throw new UseCaseError('臨時のカレンダーが見つかりません', {
                calendarId: id,
            });
        }
        return dto;
    }

    async #findSpecial(
        manager: EntityManager,
        id: string,
    ): Promise<SpecialCalendar> {
        const found = await this.calendarRepository.findById(manager, id);
        if (!(found instanceof SpecialCalendar)) {
            throw new UseCaseError('臨時のカレンダーが見つかりません', {
                calendarId: id,
            });
        }
        return found;
    }

    #persist(manager: EntityManager, changes: TimetableChanges): Promise<void> {
        return persistTimetableChanges(
            manager,
            {
                calendarRepository: this.calendarRepository,
                tripCalendarCommand: this.tripCalendarCommand,
            },
            changes,
        );
    }

    /** コミットのあとに、関わったカレンダーとその親の画面を捨てて socket に知らせる（reject しない） */
    async #afterCommit(changes: TimetableChanges): Promise<void> {
        const tags = calendarCacheTags(changes.touchedCalendarIds);
        await Promise.all([
            this.cdnInvalidation.invalidate({ tags }),
            this.sharedCache.invalidate({ tags }),
            this.socketSignal.send({ type: 'timetable' }),
        ]);
    }
}

import { Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { UseCaseError } from '../../../core/classes/custom-error.js';
import { OperationsDtoBuilder } from '../../operation/infrastructure/builders/operation.dto.builder.js';
import { OperationCommand } from '../../operation/infrastructure/commands/operation.command.js';
import { OperationDetailsDto } from '../../operation/usecase/dtos/operation-details.dto.js';
import { TripCalendarCommand } from '../../trip/infrastructure/commands/trip-calendar.command.js';
import { RegularCalendar, SpecialCalendar } from '../domain/calendar.domain.js';
import {
    TimetablePolicy,
    type OperationUsage,
    type TimetableChanges,
} from '../domain/timetable-policy.domain.js';
import { CalendarRepository } from '../infrastructure/repositories/calendar.repository.js';
import { persistTimetableChanges } from './persist-timetable-changes.js';
import { TimetableCommitEffects } from './timetable-commit-effects.js';
import { TimetableSnapshotLoader } from './timetable-snapshot.loader.js';
import { lockTimetableWrites } from './timetable-write-lock.js';

/**
 * 定期・臨時の運用を足す・まとめて消す。どちらも 1 トランザクションで、
 * ロック → 種類を見る → snapshot → 運用の行の FOR UPDATE と使用数 → TimetablePolicy → 書く の順。
 * 運休日つきには運用を持たせない。失効と socket への合図はコミットのあとだけ。
 */
@Injectable()
export class TimetableOperationsV3Service {
    constructor(
        private readonly dataSource: DataSource,
        private readonly calendarRepository: CalendarRepository,
        private readonly snapshotLoader: TimetableSnapshotLoader,
        private readonly tripCalendarCommand: TripCalendarCommand,
        private readonly operationCommand: OperationCommand,
        private readonly commitEffects: TimetableCommitEffects,
    ) {}

    async addOperations(
        calendarId: string,
        operationNumbers: string[],
    ): Promise<OperationDetailsDto[]> {
        const { changes, created } = await this.dataSource.transaction(
            async (manager) => {
                const { calendar, snapshot } = await this.#lockAndLoad(
                    manager,
                    calendarId,
                );
                const result =
                    calendar instanceof RegularCalendar
                        ? TimetablePolicy.addRegularOperations(snapshot, {
                              regularId: calendarId,
                              operationNumbers,
                          })
                        : TimetablePolicy.addOperations(snapshot, {
                              specialId: calendarId,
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
        await this.commitEffects.afterCommit(changes);
        return OperationsDtoBuilder.buildFromModel(created);
    }

    async removeOperations(
        calendarId: string,
        operationIds: string[],
    ): Promise<void> {
        const ids = [...new Set(operationIds)];
        const changes = await this.dataSource.transaction(async (manager) => {
            const { snapshot } = await this.#lockAndLoad(manager, calendarId);
            // snapshot のあとで運用の行を FOR UPDATE で押さえてから使用数を数える。押さえないと、
            // 数えたあとに目撃が投稿されて、消すときに外部キー違反（500）になる。押さえれば投稿側が待つ
            const operations = await this.operationCommand.findByIds(
                manager,
                ids,
                { lock: true },
            );
            if (
                operations.length !== ids.length ||
                operations.some((o) => o.calendarId !== calendarId)
            ) {
                throw new NotFoundException('運用が見つかりません');
            }
            const usage = await this.operationCommand.countUsageByIds(
                manager,
                ids,
            );
            const result = TimetablePolicy.removeOperations(snapshot, {
                calendarId,
                operations: operations.map((o): OperationUsage => ({
                    operationId: o.id,
                    operationNumber: o.operationNumber,
                    tripOperationListCount:
                        usage.get(o.id)?.tripOperationListCount ?? 0,
                    sightingCount: usage.get(o.id)?.sightingCount ?? 0,
                })),
            });
            await this.#persist(manager, result);
            await this.operationCommand.deleteByIds(
                manager,
                result.operationIdsToDelete ?? [],
            );
            return result;
        });
        await this.commitEffects.afterCommit(changes);
    }

    /** ロック → 種類を見る → snapshot。定期なら自分、臨時なら親の id で読む。運休日つきは断る */
    async #lockAndLoad(manager: EntityManager, calendarId: string) {
        await lockTimetableWrites(manager);
        const calendar = await this.calendarRepository.findById(
            manager,
            calendarId,
        );
        if (calendar instanceof RegularCalendar) {
            return {
                calendar,
                snapshot: await this.snapshotLoader.load(
                    manager,
                    [calendar.id.value],
                    {},
                ),
            };
        }
        if (calendar instanceof SpecialCalendar) {
            return {
                calendar,
                snapshot: await this.snapshotLoader.load(
                    manager,
                    calendar.props.parentIds,
                    { dates: calendar.props.operatingDates },
                ),
            };
        }
        throw new UseCaseError(
            calendar
                ? '運用を持てるのは定期ダイヤと臨時ダイヤだけです'
                : 'カレンダーが見つかりません',
            { calendarId },
        );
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
}

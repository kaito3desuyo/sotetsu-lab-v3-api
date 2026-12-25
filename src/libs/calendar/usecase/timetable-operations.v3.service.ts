import {
    ConflictException,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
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
 * 定期・臨時の運用を足す・消す・一覧どおりに置き換える。どちらも 1 トランザクションで、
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

    /**
     * そのダイヤの運用番号を、渡した一覧どおりにする。足す番号と消す運用を比べて出し、
     * 1 トランザクションで消す → 足すの順に書く。検査は消したあとの番号に対して行う。
     * 1 つでも断れば何も書かない。変わる番号が無ければ何もしない
     */
    async replaceOperations(
        calendarId: string,
        operationNumbers: string[],
        expectedOperationNumbers?: string[],
    ): Promise<void> {
        const changes = await this.dataSource.transaction(async (manager) => {
            const { calendar, snapshot } = await this.#lockAndLoad(
                manager,
                calendarId,
            );
            // 目撃の投稿と競らせないよう、運用の行を FOR UPDATE で押さえてから使用数を数える
            const current = await this.operationCommand.findByCalendarId(
                manager,
                calendarId,
                { lock: true },
            );
            // 読んでから送るまでに別の人が変えていれば断る（足された運用を黙って消さない・ADR-0033）
            if (
                expectedOperationNumbers &&
                !sameNumbers(
                    current.map((o) => o.operationNumber),
                    expectedOperationNumbers,
                )
            ) {
                throw new ConflictException(
                    '運用が、読み込んだあとにほかの人に変えられています。読み込み直してください',
                );
            }
            const wanted = new Set(operationNumbers);
            const have = new Set(current.map((o) => o.operationNumber));
            const toRemove = current.filter(
                (o) => !wanted.has(o.operationNumber),
            );
            const toAdd = operationNumbers.filter((n) => !have.has(n));
            if (toRemove.length === 0 && toAdd.length === 0) {
                return null;
            }

            let removal: TimetableChanges | undefined;
            if (toRemove.length > 0) {
                const ids = toRemove.map((o) => o.id);
                const usage = await this.operationCommand.countUsageByIds(
                    manager,
                    ids,
                );
                removal = TimetablePolicy.removeOperations(snapshot, {
                    calendarId,
                    operations: toRemove.map((o): OperationUsage => ({
                        operationId: o.id,
                        operationNumber: o.operationNumber,
                        tripOperationListCount:
                            usage.get(o.id)?.tripOperationListCount ?? 0,
                        sightingCount: usage.get(o.id)?.sightingCount ?? 0,
                    })),
                });
            }
            let addition: TimetableChanges | undefined;
            if (toAdd.length > 0) {
                // 消したあとの番号を前提に、足す番号を検査する（親や追加の臨時との重なり）
                const dropped = new Set(toRemove.map((o) => o.operationNumber));
                const remaining = new Map(snapshot.operationNumbers);
                remaining.set(
                    calendarId,
                    (snapshot.operationNumbers.get(calendarId) ?? []).filter(
                        (n) => !dropped.has(n),
                    ),
                );
                const after = { ...snapshot, operationNumbers: remaining };
                addition =
                    calendar instanceof RegularCalendar
                        ? TimetablePolicy.addRegularOperations(after, {
                              regularId: calendarId,
                              operationNumbers: toAdd,
                          })
                        : TimetablePolicy.addOperations(after, {
                              specialId: calendarId,
                              operationNumbers: toAdd,
                          });
            }
            const merged: TimetableChanges = {
                saved: addition?.saved ?? [],
                deleted: addition?.deleted ?? [],
                tripMoves: addition?.tripMoves ?? [],
                touchedCalendarIds: [
                    ...new Set([
                        ...(removal?.touchedCalendarIds ?? []),
                        ...(addition?.touchedCalendarIds ?? []),
                    ]),
                ],
                operationIdsToDelete: removal?.operationIdsToDelete,
                operationsToCreate: addition?.operationsToCreate,
            };
            await this.#persist(manager, merged);
            await this.operationCommand.deleteByIds(
                manager,
                merged.operationIdsToDelete ?? [],
            );
            await this.operationCommand.insertMany(
                manager,
                merged.operationsToCreate ?? [],
            );
            return merged;
        });
        if (changes) {
            await this.commitEffects.afterCommit(changes);
        }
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

/** 運用番号の組が同じか（並びは見ない） */
function sameNumbers(
    current: readonly string[],
    expected: readonly string[],
): boolean {
    const key = (numbers: readonly string[]) =>
        JSON.stringify([...numbers].sort());
    return key(current) === key(expected);
}

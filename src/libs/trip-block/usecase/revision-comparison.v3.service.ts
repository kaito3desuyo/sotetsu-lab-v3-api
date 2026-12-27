import { ConflictException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { UseCaseError } from '../../../core/classes/custom-error.js';
import { calendarCacheTags } from '../../../core/modules/cdn-invalidation/cache-tags.js';
import { CdnInvalidation } from '../../../core/modules/cdn-invalidation/cdn-invalidation.js';
import { invalidateAfterWrite } from '../../../core/modules/cdn-invalidation/invalidate-after-write.js';
import { SharedCache } from '../../../core/modules/shared-cache/shared-cache.js';
import { SocketSignal } from '../../../core/modules/socket-signal/socket-signal.js';
import { OperationQuery } from '../../operation/infrastructure/queries/operation.query.js';
import { RevisionDismissedTripQuery } from '../../calendar/infrastructure/queries/revision-dismissed-trip.query.js';
import { RevisionScopeReader } from '../../calendar/usecase/revision-scope.reader.js';
import { lockTimetableWrites } from '../../calendar/usecase/timetable-write-lock.js';
import { compareRevision } from '../domain/revision-comparison.js';
import { TripBlockCommand } from '../infrastructure/commands/trip-block.command.js';
import { RevisionTripQuery } from '../infrastructure/queries/revision-trip.query.js';
import { TripBlockQuery } from '../infrastructure/queries/trip-block.query.js';
import { TripSummaryQuery } from '../infrastructure/queries/trip-summary.query.js';
import { TripBlocksDomainBuilder } from './builders/trip-block.domain.builder.js';
import type { CopyToRevisionDto } from './dtos/copy-to-revision.dto.js';
import type {
    RevisionComparisonDto,
    RevisionComparisonGroupDto,
} from './dtos/revision-comparison.dto.js';
import type { TripBlockDetailsDto } from './dtos/trip-block-details.dto.js';
import type { TripSummaryDto } from './dtos/trip-summary.dto.js';
import { buildRevisionCopy } from './revision-copy.js';

@Injectable()
export class RevisionComparisonV3Service {
    constructor(
        private readonly revisionScopeReader: RevisionScopeReader,
        private readonly revisionTripQuery: RevisionTripQuery,
        private readonly revisionDismissedTripQuery: RevisionDismissedTripQuery,
        private readonly tripSummaryQuery: TripSummaryQuery,
        private readonly tripBlockQuery: TripBlockQuery,
        private readonly tripBlockCommand: TripBlockCommand,
        private readonly operationQuery: OperationQuery,
        private readonly cdnInvalidation: CdnInvalidation,
        private readonly sharedCache: SharedCache,
        private readonly socketSignal: SocketSignal,
        private readonly dataSource: DataSource,
    ) {}

    /** 前のダイヤの列車ごとに、新しいダイヤの相手と状態を返す。共有キャッシュには載せない */
    async find(params: {
        calendarId: string;
        tripDirection: number;
    }): Promise<RevisionComparisonDto> {
        const { calendarId, tripDirection } = params;
        const scope = await this.revisionScopeReader.read(calendarId);
        if (!scope.previous) {
            return {
                calendarId,
                previousCalendar: null,
                groups: [],
                addedTrips: [],
            };
        }

        // 接続が 1 本なので順に読む。向きは渡さない（1 つのグループに両方の向きの列車が混ざる）
        const previous = await this.revisionTripQuery.findMany({
            calendarIds: scope.previous.calendarIds,
        });
        const current = await this.revisionTripQuery.findMany({
            calendarIds: scope.calendarIds,
        });
        const dismissedTripIds = new Set(
            await this.revisionDismissedTripQuery.findTripIds(calendarId),
        );
        const summaries = new Map<string, TripSummaryDto>(
            (
                await this.tripSummaryQuery.findManyByCalendarIds({
                    calendarIds: [
                        ...scope.previous.calendarIds,
                        ...scope.calendarIds,
                    ],
                })
            ).map((summary) => [summary.tripId, summary]),
        );

        const result = compareRevision({ previous, current, dismissedTripIds });

        const groups: RevisionComparisonGroupDto[] = [];
        for (const group of result.groups) {
            if (group.tripDirection !== tripDirection) continue;
            // 2 回の読み取りの間に列車が消えると summary が無い。その組は外す
            const trips: RevisionComparisonGroupDto['trips'] = [];
            for (const pairing of group.trips) {
                const prev = summaries.get(pairing.previousTripId);
                if (!prev) continue;
                const cur = pairing.currentTripId
                    ? summaries.get(pairing.currentTripId)
                    : undefined;
                trips.push({
                    previous: prev,
                    current: cur ?? null,
                    isSame: cur ? pairing.isSame : null,
                    dismissed: pairing.dismissed,
                });
            }
            if (trips.length === 0) continue;
            groups.push({
                tripBlockId: group.tripBlockId,
                status: group.status,
                trips,
            });
        }

        const addedTrips: TripSummaryDto[] = [];
        for (const tripId of result.addedTripIds) {
            const summary = summaries.get(tripId);
            if (summary && summary.tripDirection === tripDirection) {
                addedTrips.push(summary);
            }
        }

        return {
            calendarId,
            previousCalendar: {
                calendarId: scope.previous.calendarId,
                startDate: scope.previous.startDate,
            },
            groups,
            addedTrips,
        };
    }

    /**
     * 前のダイヤの 1 グループから、指定した列車だけを新しいダイヤの 1 つのグループとして入れる。
     * 列車の書き込みと同じ advisory lock の中で読み取り・検査・書き込みを行うので、
     * 2 人が同時に押しても二重には入らない。接続は 1 本なので、読み取りはすべて manager で行う。
     * 検査は 422（入れられない指定）を先に、409（すでに相手がある・対象外にした）を後にする
     */
    async copy(params: {
        tripBlockId: string;
        dto: CopyToRevisionDto;
    }): Promise<TripBlockDetailsDto> {
        const { tripBlockId, dto } = params;
        const { calendarId } = dto;

        const result = await this.dataSource.transaction(async (manager) => {
            await lockTimetableWrites(manager);

            const scope = await this.revisionScopeReader.read(
                calendarId,
                manager,
            );
            if (!scope.previous) {
                throw new UseCaseError('前のダイヤがありません', {
                    calendarId,
                });
            }
            const previousCalendarIds = new Set(scope.previous.calendarIds);

            const block =
                await this.tripBlockQuery.findOneTripBlockByTripBlockId(
                    tripBlockId,
                    manager,
                );
            const blockTrips = block?.trips ?? [];
            if (
                blockTrips.every(
                    (t) =>
                        !t.calendarId || !previousCalendarIds.has(t.calendarId),
                )
            ) {
                throw new UseCaseError(
                    '前のダイヤに、指定したグループがありません',
                    { tripBlockId },
                );
            }

            // 範囲の外の列車が同じグループにいても、指定した列車が範囲の中なら写せる
            const requested = new Set(dto.trips.map((t) => t.tripId));
            const blockTripIds = new Set(blockTrips.map((t) => t.id));
            for (const tripId of requested) {
                if (!blockTripIds.has(tripId)) {
                    throw new UseCaseError(
                        '指定した列車が、グループにありません',
                        { tripBlockId, tripId },
                    );
                }
            }
            // 並びはグループのまま（指定の並びにしない）
            const trips = blockTrips.filter((t) => requested.has(t.id));
            for (const trip of trips) {
                if (
                    !trip.calendarId ||
                    !previousCalendarIds.has(trip.calendarId)
                ) {
                    throw new UseCaseError(
                        '指定した列車が、前のダイヤのものではありません',
                        { tripId: trip.id },
                    );
                }
            }

            const operationIds = new Map<string, string | null>(
                dto.trips.map((t) => [t.tripId, t.operationId]),
            );
            const wanted = [
                ...new Set(
                    dto.trips
                        .map((t) => t.operationId)
                        .filter((id): id is string => id !== null),
                ),
            ];
            if (wanted.length > 0) {
                // 1 つの運用が複数行で返ることがある。どの行も calendarId が合わなければならない
                const rows =
                    await this.operationQuery.findCalendarIdByOperationIds(
                        { operationIds: wanted },
                        manager,
                    );
                for (const operationId of wanted) {
                    const own = rows.filter(
                        (r) => r.operationId === operationId,
                    );
                    if (
                        own.length === 0 ||
                        own.some((r) => r.calendarId !== calendarId)
                    ) {
                        throw new UseCaseError(
                            '指定した運用が、新しいダイヤの運用ではありません',
                            { operationId },
                        );
                    }
                }
            }

            // 時刻の無い列車への運用などもここで 422 にする（409 より先）
            const blockDto = buildRevisionCopy({
                trips,
                calendarId,
                operationIds,
            });

            // 相手の有無は GET と同じ関数で決める。組は番号と向きごとなので、指定した列車の番号だけ読めばよい
            const tripNumbers = [...new Set(trips.map((t) => t.tripNumber))];
            const previous = await this.revisionTripQuery.findMany(
                { calendarIds: scope.previous.calendarIds, tripNumbers },
                manager,
            );
            const current = await this.revisionTripQuery.findMany(
                { calendarIds: scope.calendarIds, tripNumbers },
                manager,
            );
            const dismissedTripIds = new Set(
                await this.revisionDismissedTripQuery.findTripIds(
                    calendarId,
                    manager,
                ),
            );
            const compared = compareRevision({
                previous,
                current,
                dismissedTripIds,
            });
            const taken = compared.groups
                .flatMap((g) => g.trips)
                .some(
                    (t) =>
                        requested.has(t.previousTripId) &&
                        (t.currentTripId !== null || t.dismissed),
                );
            if (taken) {
                throw new ConflictException(
                    'ほかの人が入力したか、対象外にした列車があります。読み込み直してください',
                );
            }

            const [created] = await this.tripBlockCommand.bulkCreate(
                TripBlocksDomainBuilder.buildFromCreateDto([blockDto]),
                manager,
            );
            return created;
        });

        // コミットのあと。どれも reject しない
        await Promise.all([
            invalidateAfterWrite({
                cdnInvalidation: this.cdnInvalidation,
                sharedCache: this.sharedCache,
                tags: calendarCacheTags([calendarId]),
            }),
            this.socketSignal.send({ type: 'timetable' }),
        ]);
        return result;
    }
}

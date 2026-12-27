import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { CdnInvalidation } from '../../../core/modules/cdn-invalidation/cdn-invalidation.js';
import { invalidateAfterWrite } from '../../../core/modules/cdn-invalidation/invalidate-after-write.js';
import { calendarCacheTags } from '../../../core/modules/cdn-invalidation/cache-tags.js';
import { SharedCache } from '../../../core/modules/shared-cache/shared-cache.js';
import { selectionCacheKey } from '../../../core/modules/shared-cache/bypass.js';
import { SocketSignal } from '../../../core/modules/socket-signal/socket-signal.js';
import { secondsOfServiceDay } from '../../../core/utils/datetime.js';
import { UseCaseError } from '../../../core/classes/custom-error.js';
import { parseSelection } from '../../../core/utils/selection/parse-selection.js';
import type { ItinerarySegment } from '../../operation/domain/itinerary-link-rule.domain.js';
import { NextOperationPolicy } from '../../operation/domain/next-operation-policy.domain.js';
import { OperationQuery } from '../../operation/infrastructure/queries/operation.query.js';
import { ItinerarySegmentQuery } from '../../operation/infrastructure/queries/itinerary-segment.query.js';
import { Trips } from '../../trip/domain/trip.domain.js';
import { specialDayOperationCalendarIds } from '../../calendar/domain/special-day.js';
import { CalendarQuery } from '../../calendar/infrastructure/queries/calendar.query.js';
import { lockTimetableWrites } from '../../calendar/usecase/timetable-write-lock.js';
import { TripBlock } from '../domain/trip-block.domain.js';
import { TripBlockCommand } from '../infrastructure/commands/trip-block.command.js';
import { TripBlockQuery } from '../infrastructure/queries/trip-block.query.js';
import { TripSummaryQuery } from '../infrastructure/queries/trip-summary.query.js';
import {
    TripBlockDomainBuilder,
    TripBlocksDomainBuilder,
} from './builders/trip-block.domain.builder.js';
import { AddTripToTripBlockDto } from './dtos/add-trip-to-trip-block.dto.js';
import { CreateTripBlockDto } from './dtos/create-trip-block.dto.js';
import { DeleteTripFromTripBlockDto } from './dtos/delete-trip-from-trip-block.dto.js';
import { ReplaceTripBlockDto } from './dtos/replace-trip-block.dto.js';
import { TripBlockDetailsDto } from './dtos/trip-block-details.dto.js';
import { TripSummaryDto } from './dtos/trip-summary.dto.js';
import { TRIP_BLOCK_SELECTION_TREE } from './trip-block-selection.js';

interface TripLike {
    id?: string;
    calendarId: string | null;
    times?: {
        stationId: string;
        arrivalDays: number | null;
        arrivalTime: string | null;
        departureDays: number | null;
        departureTime: string | null;
    }[];
    tripOperationLists?: {
        id?: string;
        operationId: string;
        startStationId: string;
        endStationId: string;
        nextTripOperationListId?: string | null;
    }[];
}

type ListLike = NonNullable<TripLike['tripOperationLists']>[number];

/** 「次の運用」が 1 つでも設定されているか（null だけなら規則に触れない） */
function hasNextLink(
    trips: {
        tripOperationLists?: { nextTripOperationListId?: string | null }[];
    }[],
): boolean {
    return trips.some((t) =>
        (t.tripOperationLists ?? []).some((o) => !!o.nextTripOperationListId),
    );
}

@Injectable()
export class TripBlockV3Service {
    readonly #logger = new Logger(TripBlockV3Service.name);

    constructor(
        private readonly tripBlockCommand: TripBlockCommand,
        private readonly tripBlockQuery: TripBlockQuery,
        private readonly itinerarySegmentQuery: ItinerarySegmentQuery,
        private readonly socketSignal: SocketSignal,
        private readonly cdnInvalidation: CdnInvalidation,
        private readonly sharedCache: SharedCache,
        private readonly calendarQuery: CalendarQuery,
        private readonly operationQuery: OperationQuery,
        private readonly tripSummaryQuery: TripSummaryQuery,
        private readonly dataSource: DataSource,
    ) {}

    /**
     * 列車のまとまりの書き込みを、臨時ダイヤ・運行日例外の書き込みと同じ advisory lock の中で行う（ADR-0025）。
     * 置き換え（replaced-trips）は列車のダイヤを付け替えるので、まとまりの書き込みと並ぶと
     * 検めてから書くまでの間にダイヤが変わりうる。読み・検め・書きはすべて manager で行う
     * （接続は 1 本なので、トランザクションの外の接続を待つと詰まる）。失効と合図はコミットのあと
     */
    #writeInLock<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
        return this.dataSource.transaction(async (manager) => {
            await lockTimetableWrites(manager);
            return work(manager);
        });
    }

    /** そのダイヤの画面の CDN キャッシュと共有キャッシュを捨てる（どちらも reject しない） */
    async #invalidateCalendars(
        calendarIds: readonly (string | null | undefined)[],
    ): Promise<void> {
        await invalidateAfterWrite({
            cdnInvalidation: this.cdnInvalidation,
            sharedCache: this.sharedCache,
            tags: calendarCacheTags(calendarIds),
        });
    }

    /**
     * 列車に張った運用のダイヤの id を引く（臨時の運用が定期の列車を持つため、運用のダイヤのキャッシュも捨てる）。
     * コミットのあとに引くとき（manager なし）は、引けなくても書き込みは失敗させない。
     * トランザクションの中（manager あり）では握りつぶさない。失敗した文のあとはトランザクションが使えず、
     * 握りつぶすとコミットが黙ってロールバックになるため
     */
    async #linkedOperationCalendarIds(
        trips: readonly {
            tripOperationLists?: readonly { operationId: string }[];
        }[],
        manager?: EntityManager,
    ): Promise<string[]> {
        const operationIds = [
            ...new Set(
                trips.flatMap((t) =>
                    (t.tripOperationLists ?? []).map((o) => o.operationId),
                ),
            ),
        ].filter((id) => !!id);
        if (operationIds.length === 0) return [];
        if (manager) {
            const found =
                await this.operationQuery.findCalendarIdByOperationIds(
                    { operationIds },
                    manager,
                );
            return [...new Set(found.map((o) => o.calendarId))];
        }
        try {
            const found =
                await this.operationQuery.findCalendarIdByOperationIds({
                    operationIds,
                });
            return [...new Set(found.map((o) => o.calendarId))];
        } catch (e) {
            const error = e instanceof Error ? e : new Error(String(e));
            this.#logger.warn(
                `列車に張った運用のダイヤの取得に失敗しました: ${error.name} ${error.message}`,
            );
            return [];
        }
    }

    /**
     * 書き込む区間の「次の運用」を、その区間が走る日の運用のダイヤの区間と突き合わせて検める。
     * 決まり 1 の判定は、送られた区間（運番・駅・時刻・列車のまとまり）で組み直す。
     * blockKeys は trips と同じ並びで、各列車が属するまとまりの id（新しいまとまりは仮の名前）
     */
    async #validateNextSegments(
        manager: EntityManager,
        trips: TripLike[],
        blockKeys: string[],
        removedIds: string[] = [],
    ): Promise<void> {
        if (!hasNextLink(trips)) return;
        for (const trip of trips) {
            if (
                !trip.calendarId &&
                (trip.tripOperationLists ?? []).some(
                    (o) => o.nextTripOperationListId,
                )
            ) {
                throw new UseCaseError(
                    'ダイヤのない列車には次の運用を設定できません',
                    { reason: 'next_segment_without_calendar' },
                );
            }
        }
        // 運用が属するダイヤ（親から写した行は、定期の列車に臨時の運用が付く）
        const operationIds = [
            ...new Set(
                trips.flatMap((t) =>
                    (t.tripOperationLists ?? [])
                        .map((o) => o.operationId)
                        .filter((id): id is string => !!id),
                ),
            ),
        ];
        const operationCalendars = new Map<string, string>(
            (operationIds.length === 0
                ? []
                : await this.operationQuery.findCalendarIdByOperationIds(
                      { operationIds },
                      manager,
                  )
            ).map((o) => [o.operationId, o.calendarId]),
        );
        const operationCalendarOf = (
            trip: TripLike,
            list: ListLike,
        ): string | null =>
            (list.operationId
                ? operationCalendars.get(list.operationId)
                : undefined) ?? trip.calendarId;
        const specialIds = new Set(
            await this.calendarQuery.findSpecialCalendarIds(
                {
                    ids: [
                        ...new Set(
                            [
                                ...trips.map((t) => t.calendarId),
                                ...operationCalendars.values(),
                            ].filter((id): id is string => !!id),
                        ),
                    ],
                },
                manager,
            ),
        );
        // その区間が走る日ごとに束ねる。運用か列車のダイヤが臨時ならその臨時の日、どちらも定期なら運用のダイヤの日。
        // 選ぶ順は「次の運用」の候補（client が渡す asSpecial）と同じ
        type Item = { trip: TripLike; block: string; lists: ListLike[] };
        const byDay = new Map<
            string,
            { calendarIds: Set<string>; items: Item[] }
        >();
        trips.forEach((trip, i) => {
            const groups = new Map<string, ListLike[]>();
            for (const o of trip.tripOperationLists ?? []) {
                const calendarId = operationCalendarOf(trip, o);
                if (!calendarId) continue;
                const day =
                    !specialIds.has(calendarId) &&
                    trip.calendarId &&
                    specialIds.has(trip.calendarId)
                        ? trip.calendarId
                        : calendarId;
                if (!byDay.has(day)) {
                    byDay.set(day, { calendarIds: new Set(), items: [] });
                }
                byDay.get(day)!.calendarIds.add(calendarId);
                groups.set(day, [...(groups.get(day) ?? []), o]);
            }
            for (const [day, lists] of groups) {
                byDay
                    .get(day)!
                    .items.push({ trip, block: blockKeys[i], lists });
            }
        });
        // 同じ書き込みの別の日の束で変わる「次の運用」も、書き込み後の値で数える
        const sentNext = new Map(
            trips
                .flatMap((t) => t.tripOperationLists ?? [])
                .flatMap((o) =>
                    o.id && o.nextTripOperationListId !== undefined
                        ? [[o.id, o.nextTripOperationListId] as const]
                        : [],
                ),
        );
        const linksToTargets = (
            await this.itinerarySegmentQuery.findManyLinksTo(
                {
                    tripOperationListIds: [
                        ...new Set(
                            trips
                                .flatMap((t) => t.tripOperationLists ?? [])
                                .map((o) => o.nextTripOperationListId)
                                .filter((id): id is string => !!id),
                        ),
                    ],
                },
                manager,
            )
        ).filter((o) => !sentNext.has(o.id));
        for (const [day, { calendarIds, items }] of byDay) {
            // 臨時の日は、親の運用と臨時ダイヤの運用の間でも車両が移る。両方の区間と突き合わせる
            if (specialIds.has(day)) {
                const source = await this.calendarQuery.findOneSpecialDaySource(
                    { id: day },
                    manager,
                );
                for (const id of specialDayOperationCalendarIds(source)) {
                    calendarIds.add(id);
                }
            }
            const existing: ItinerarySegment[] = [];
            for (const calendarId of [...calendarIds].sort()) {
                const segments =
                    await this.itinerarySegmentQuery.findManyByCalendarId(
                        { calendarId },
                        manager,
                    );
                existing.push(
                    ...segments.map((o) => {
                        const next = sentNext.get(o.id);
                        return next === undefined
                            ? o
                            : { ...o, nextTripOperationListId: next };
                    }),
                );
            }
            const operationNumbers = new Map(
                existing.map((o) => [o.operationId, o.operationNumber]),
            );
            NextOperationPolicy.validate({
                segments: existing,
                removedIds,
                linksFromOutside: linksToTargets,
                proposed: items.flatMap(({ trip, block, lists }) =>
                    lists.map((o) => {
                        const departure = trip.times?.find(
                            (x) => x.stationId === o.startStationId,
                        );
                        const arrival = trip.times?.find(
                            (x) => x.stationId === o.endStationId,
                        );
                        const startSeconds = secondsOfServiceDay(
                            departure?.departureDays ?? null,
                            departure?.departureTime ?? null,
                        );
                        const endSeconds = secondsOfServiceDay(
                            arrival?.arrivalDays ?? null,
                            arrival?.arrivalTime ?? null,
                        );
                        return {
                            id: o.id,
                            nextTripOperationListId: o.nextTripOperationListId,
                            segment:
                                o.operationId &&
                                startSeconds !== null &&
                                endSeconds !== null
                                    ? {
                                          tripId: trip.id ?? block,
                                          tripBlockId: block,
                                          operationId: o.operationId,
                                          operationNumber:
                                              operationNumbers.get(
                                                  o.operationId,
                                              ) ?? o.operationId,
                                          startStationId: o.startStationId,
                                          endStationId: o.endStationId,
                                          startSeconds,
                                          endSeconds,
                                      }
                                    : undefined,
                        };
                    }),
                ),
            });
        }
    }

    /**
     * `include`・`fields` が無ければ全項目、あれば木で検めて選んだ関連・列だけを返す
     * （docs/adr/0010-v3-include-and-fields.md）。
     */
    async findManyByFilter(params: {
        /** 定期を渡すと、その子の運休日つき（と includeSpecials なら臨時）も束ねる */
        calendarId?: string;
        /** 渡した id をそのまま使う（子は引かない） */
        calendarIds?: string[];
        includeSpecials?: boolean;
        tripDirection: number;
        include?: unknown;
        fields?: unknown;
        bypassCache?: boolean;
    }): Promise<TripBlockDetailsDto[] | Record<string, unknown>[]> {
        const { tripDirection, include, fields, bypassCache } = params;
        // 不正な要求はキャッシュに触らせない
        const selection = parseSelection(
            { include, fields },
            TRIP_BLOCK_SELECTION_TREE,
        );
        const calendarIds = await this.#expandCalendarIds(params, bypassCache);
        return this.sharedCache.getOrLoad<
            TripBlockDetailsDto[] | Record<string, unknown>[]
        >({
            namespace: 'trip-blocks-v2',
            key: [
                calendarIds.join(','),
                tripDirection,
                selectionCacheKey({ include, fields }),
            ],
            tags: calendarCacheTags(calendarIds),
            bypass: bypassCache,
            load: () =>
                selection
                    ? this.tripBlockQuery.findManyByFilterWithSelection(
                          { calendarIds, tripDirection },
                          selection,
                      )
                    : this.tripBlockQuery.findManyByFilter({
                          calendarIds,
                          tripDirection,
                      }),
        });
    }

    /** 列車の一覧（始発と終着だけ）。定期を渡すと、その子の運休日つきも束ねる */
    async findTripSummaries(params: {
        calendarId: string;
        /** 省くと上り・下りの両方 */
        tripDirection?: number;
        stationId?: string;
        bypassCache?: boolean;
    }): Promise<TripSummaryDto[]> {
        const { calendarId, tripDirection, stationId, bypassCache } = params;
        const calendarIds = await this.#expandCalendarIds(
            { calendarId },
            bypassCache,
        );
        return this.sharedCache.getOrLoad<TripSummaryDto[]>({
            namespace: 'trip-summaries-v2',
            key: [calendarIds.join(','), tripDirection ?? '', stationId ?? ''],
            tags: calendarCacheTags(calendarIds),
            bypass: bypassCache,
            load: () =>
                this.tripSummaryQuery.findManyByCalendarIds({
                    calendarIds,
                    tripDirection,
                    stationId,
                }),
        });
    }

    /** グループ（trip block）の列車の要約。共有キャッシュには載せない */
    async findTripSummariesByTripBlockId(
        id: string,
    ): Promise<TripSummaryDto[]> {
        return this.tripSummaryQuery.findManyByTripBlockId(id);
    }

    /** 取るカレンダーの id を昇順で返す */
    async #expandCalendarIds(
        params: {
            calendarId?: string;
            calendarIds?: string[];
            includeSpecials?: boolean;
        },
        bypassCache?: boolean,
    ): Promise<string[]> {
        const { calendarId, calendarIds, includeSpecials } = params;
        if (calendarIds) {
            return [...new Set(calendarIds)].sort();
        }
        if (!calendarId) {
            throw new UseCaseError(
                'calendarId か calendarIds のどちらかを指定する',
                { reason: 'calendar_not_specified' },
            );
        }
        // 子の一覧も共有キャッシュに載せる。API 2 の書き込みは親の calendar:<id> を捨てるので、子が増減すれば外れる
        const kinds: ('special' | 'cancellable')[] = includeSpecials
            ? ['cancellable', 'special']
            : ['cancellable'];
        const children = await this.sharedCache.getOrLoad<string[]>({
            namespace: 'calendar-children',
            key: [calendarId, kinds.join(',')],
            tags: calendarCacheTags([calendarId]),
            bypass: bypassCache,
            load: () =>
                this.calendarQuery.findChildCalendarIds({
                    parentCalendarId: calendarId,
                    kinds,
                }),
        });
        return [...new Set([calendarId, ...children])].sort();
    }

    /** `include`・`fields` があれば選んだ関連・列だけを返す（docs/adr/0010-v3-include-and-fields.md） */
    async findOneById(params: {
        id: string;
        include?: unknown;
        fields?: unknown;
    }): Promise<TripBlockDetailsDto | Record<string, unknown> | null> {
        const { id, include, fields } = params;
        const selection = parseSelection(
            { include, fields },
            TRIP_BLOCK_SELECTION_TREE,
        );
        return selection
            ? this.tripBlockQuery.findOneByIdWithSelection({ id }, selection)
            : this.tripBlockQuery.findOneById({ id });
    }

    async createManyTripBlocks(
        dtos: CreateTripBlockDto[],
    ): Promise<TripBlockDetailsDto[]> {
        const result = await this.#writeInLock(async (manager) => {
            await this.#validateNextSegments(
                manager,
                dtos.flatMap((o) => o.trips),
                dtos.flatMap((o, i) => o.trips.map(() => `new-block-${i}`)),
            );
            const domains = TripBlocksDomainBuilder.buildFromCreateDto(dtos);
            return this.tripBlockCommand.bulkCreate(domains, manager);
        });
        const linked = await this.#linkedOperationCalendarIds(
            dtos.flatMap((o) => o.trips),
        );
        await Promise.all([
            this.#invalidateCalendars([
                ...dtos.flatMap((o) => o.trips).map((t) => t.calendarId),
                ...linked,
            ]),
            this.socketSignal.send({ type: 'timetable' }),
        ]);
        return result;
    }

    async replaceOneTripBlock(params: {
        id: string;
        dto: ReplaceTripBlockDto;
    }): Promise<TripBlockDetailsDto> {
        const { id, dto } = params;

        const { current, oldLinked, result } = await this.#writeInLock(
            async (manager) => {
                // 書き換え前のダイヤの画面も捨てるので、次の運用の有無にかかわらず常に読む
                const current =
                    await this.tripBlockQuery.findOneTripBlockByTripBlockId(
                        id,
                        manager,
                    );
                assertTripCalendarsUnchanged(current?.trips ?? [], dto.trips);
                const sentIds = new Set(
                    dto.trips.flatMap((t) =>
                        (t.tripOperationLists ?? []).map((o) => o.id),
                    ),
                );
                const removedIds = hasNextLink(dto.trips)
                    ? (current?.trips ?? [])
                          .flatMap((t) => t.tripOperationLists ?? [])
                          .map((o) => o.id)
                          .filter((x) => !sentIds.has(x))
                    : [];
                await this.#validateNextSegments(
                    manager,
                    dto.trips,
                    dto.trips.map(() => id),
                    removedIds,
                );
                // 書き換える前の運用のダイヤ（張り替えで消える結び付きの分）
                const oldLinked = await this.#linkedOperationCalendarIds(
                    current?.trips ?? [],
                    manager,
                );
                const domain = TripBlockDomainBuilder.buildFromReplaceDto({
                    ...dto,
                    id,
                });
                const result =
                    await this.tripBlockCommand.replaceOneTripBlockByDomain(
                        domain,
                        manager,
                    );
                return { current, oldLinked, result };
            },
        );
        const newLinked = await this.#linkedOperationCalendarIds(dto.trips);
        await Promise.all([
            this.#invalidateCalendars([
                ...(current?.trips ?? []).map((t) => t.calendarId),
                ...dto.trips.map((t) => t.calendarId),
                ...oldLinked,
                ...newLinked,
            ]),
            this.socketSignal.send({ type: 'timetable' }),
        ]);
        return result;
    }

    async addTripToTripBlock(params: {
        id: string;
        dto: AddTripToTripBlockDto;
    }): Promise<TripBlockDetailsDto | null> {
        const { id, dto } = params;

        const { tripBlockDto, result } = await this.#writeInLock(
            async (manager) => {
                const tripBlockDto = {
                    from: await this.tripBlockQuery.findOneTripBlockByTripId(
                        dto.tripId,
                        manager,
                    ),
                    to: await this.tripBlockQuery.findOneTripBlockByTripBlockId(
                        id,
                        manager,
                    ),
                };

                if (!tripBlockDto.from || !tripBlockDto.to) {
                    throw new NotFoundException(
                        'Either TripBlock is not found.',
                    );
                }

                const tripBlock = {
                    from: TripBlockDomainBuilder.buildFromDetailsDto(
                        tripBlockDto.from,
                    ),
                    to: TripBlockDomainBuilder.buildFromDetailsDto(
                        tripBlockDto.to,
                    ),
                };

                // from は dto.tripId の列車を含む block として引いているので、列車は必ずある
                const trip = tripBlock.from.getTripByTripId(dto.tripId)!;

                tripBlock.from.removeTrip(trip);
                tripBlock.to.addTrip(trip);

                await this.tripBlockCommand.replaceOneTripBlockByDomain(
                    tripBlock.to,
                    manager,
                );

                const result = await this.tripBlockQuery.findOneById(
                    { id },
                    manager,
                );

                if (tripBlock.from.isTripEmpty()) {
                    await this.tripBlockCommand.deleteOneTripBlockByDomain(
                        tripBlock.from,
                        manager,
                    );
                }
                return {
                    tripBlockDto: {
                        from: tripBlockDto.from,
                        to: tripBlockDto.to,
                    },
                    result,
                };
            },
        );

        // 列車を移すだけで運用の結び付きは変わらないので、コミットのあとに引く
        const linked = await this.#linkedOperationCalendarIds([
            ...(tripBlockDto.from.trips ?? []),
            ...(tripBlockDto.to.trips ?? []),
        ]);
        await Promise.all([
            this.#invalidateCalendars([
                ...[
                    ...(tripBlockDto.from.trips ?? []),
                    ...(tripBlockDto.to.trips ?? []),
                ].map((t) => t.calendarId),
                ...linked,
            ]),
            this.socketSignal.send({ type: 'timetable' }),
        ]);
        return result;
    }

    async deleteTripFromTripBlock(params: {
        id: string;
        dto: DeleteTripFromTripBlockDto;
    }): Promise<TripBlockDetailsDto | null> {
        const { id, dto } = params;

        const { tripBlockDto, result } = await this.#writeInLock(
            async (manager) => {
                const tripBlockDto =
                    await this.tripBlockQuery.findOneTripBlockByTripBlockId(
                        id,
                        manager,
                    );

                if (!tripBlockDto) {
                    throw new NotFoundException('TripBlock is not found.');
                }

                const tripBlock =
                    TripBlockDomainBuilder.buildFromDetailsDto(tripBlockDto);

                const trip = tripBlock.getTripByTripId(dto.tripId);

                if (!trip) {
                    throw new NotFoundException(
                        'Trip is not include this TripBlock.',
                    );
                }

                tripBlock.removeTrip(trip);

                if (dto.holdAsAnotherTripBlock) {
                    const emptyTripBlock = TripBlock.create({
                        trips: Trips.create([]),
                    });
                    emptyTripBlock.addTrip(trip);
                    await this.tripBlockCommand.replaceOneTripBlockByDomain(
                        emptyTripBlock,
                        manager,
                    );
                } else {
                    await this.tripBlockCommand.replaceOneTripBlockByDomain(
                        tripBlock,
                        manager,
                    );
                }

                const result = await this.tripBlockQuery.findOneById(
                    { id },
                    manager,
                );

                if (tripBlock.isTripEmpty()) {
                    await this.tripBlockCommand.deleteOneTripBlockByDomain(
                        tripBlock,
                        manager,
                    );
                }
                return { tripBlockDto, result };
            },
        );

        // 列車を外すだけで運用の結び付きは変わらないので、コミットのあとに引く
        const linked = await this.#linkedOperationCalendarIds(
            tripBlockDto.trips ?? [],
        );
        await Promise.all([
            this.#invalidateCalendars([
                ...(tripBlockDto.trips ?? []).map((t) => t.calendarId),
                ...linked,
            ]),
            this.socketSignal.send({ type: 'timetable' }),
        ]);
        return result;
    }
}

/**
 * まとまりの書き換えでは、もとからある列車のダイヤを変えさせない。
 * 運休日つきへ移した列車（置き換え）は、編集画面が開いたダイヤの id で送ると黙って親の定期に戻っていた。
 * ダイヤを移すのは置き換えの口（replaced-trips）だけで、ここで変える正しい使い道は無い。
 * 新しく足す列車（id なし）は、送られたダイヤで書く。
 */
function assertTripCalendarsUnchanged(
    current: readonly { id: string; calendarId: string | null }[],
    sent: readonly { id?: string; calendarId?: string | null }[],
): void {
    const calendarOf = new Map(current.map((t) => [t.id, t.calendarId]));
    for (const trip of sent) {
        if (!trip.id || !calendarOf.has(trip.id)) continue;
        if (calendarOf.get(trip.id) !== (trip.calendarId ?? null)) {
            throw new UseCaseError(
                'まとまりの書き換えでは、列車のダイヤは変えられません',
                { reason: 'trip_calendar_changed', tripId: trip.id },
            );
        }
    }
}

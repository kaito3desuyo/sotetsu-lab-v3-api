import { Injectable } from '@nestjs/common';
import dayjs from 'dayjs';
import { UseCaseError } from '../../../core/classes/custom-error.js';
import { UnexpectedError } from '../../../core/classes/unexpected-error.js';
import {
    parseFieldsOnly,
    parseSelection,
} from '../../../core/utils/selection/parse-selection.js';
import { serializeSelection } from '../../../core/utils/selection/serialize-selection.js';
import {
    type SpecialDay,
    type TripDayScope,
    resolveSpecialDay,
    specialDayOperationCalendarIds,
} from '../../calendar/domain/special-day.js';
import { DailyTimetableReader } from '../../calendar/usecase/daily-timetable.reader.js';
import { SpecialDayReader } from '../../calendar/usecase/special-day.reader.js';
import { filterSegmentsForDay } from '../domain/special-day-segments.js';
import { DaySegmentFilter } from './day-segment.filter.js';
import {
    buildOperationCurrentPosition,
    serviceDateOfSearchTime,
} from './read-models/operation-current-position.read-model.js';
import { VehicleItineraryReadModel } from './read-models/vehicle-itinerary.read-model.js';
import { ItinerarySegmentReader } from './itinerary-segment.reader.js';
import { OperationCurrentPositionReader } from './operation-current-position.reader.js';
import type { OperationModel } from '../infrastructure/models/operation.model.js';
import { OperationQuery } from '../infrastructure/queries/operation.query.js';
import {
    buildNextSegmentCandidates,
    buildOperationItineraryLinks,
} from './build-operation-itinerary-links.js';
import type { ItinerarySegment } from '../domain/itinerary-link-rule.domain.js';
import { NextSegmentCandidateDto } from './dtos/next-segment-candidate.dto.js';
import { OperationItineraryLinkDto } from './dtos/operation-itinerary-link.dto.js';
import { OperationCurrentPositionDto } from './dtos/operation-current-position.dto.js';
import { OperationDetailsDto } from './dtos/operation-details.dto.js';
import { OperationGroupDto } from './dtos/operation-group.dto.js';
import { OperationWithTripsDto } from './dtos/operation-with-trips.dto.js';
import { getOperationGroups } from './operation-number-circulation.js';
import {
    NEXT_SEGMENT_CANDIDATE_SELECTION_TREE,
    OPERATION_CURRENT_POSITION_SELECTION_TREE,
    OPERATION_ITINERARY_LINK_SELECTION_TREE,
} from './operation-read-model-selection.js';
import { OPERATION_WITH_TRIPS_SELECTION_TREE } from './operation-with-trips-selection.js';
import { OPERATIONS_BY_CALENDAR_SELECTION_TREE } from './operations-by-calendar-selection.js';
import { OPERATIONS_BY_PERIOD_SELECTION_TREE } from './operations-by-period-selection.js';

@Injectable()
export class OperationV3Service {
    constructor(
        private readonly operationQuery: OperationQuery,
        private readonly itinerarySegmentReader: ItinerarySegmentReader,
        private readonly operationCurrentPositionReader: OperationCurrentPositionReader,
        private readonly dailyTimetableReader: DailyTimetableReader,
        private readonly specialDayReader: SpecialDayReader,
        private readonly daySegmentFilter: DaySegmentFilter,
    ) {}

    findAllGroups(): OperationGroupDto[] {
        return getOperationGroups();
    }

    /** `fields` があれば選んだ列だけを返す（docs/adr/0010-v3-include-and-fields.md） */
    async findManyByCalendarId(params: {
        calendarId: string;
        asSpecial?: string;
        include?: unknown;
        fields?: unknown;
    }): Promise<OperationDetailsDto[] | Record<string, unknown>[]> {
        const { calendarId, asSpecial, include, fields } = params;
        const tree = OPERATIONS_BY_CALENDAR_SELECTION_TREE;
        const selection = parseFieldsOnly({ include, fields }, tree);
        const result = asSpecial
            ? await this.operationQuery.findManyByCalendarIds({
                  calendarIds: (
                      await this.#resolveSpecialDay(asSpecial, calendarId)
                  ).operationCalendarIds,
              })
            : await this.operationQuery.findManyByCalendarId({ calendarId });
        if (!selection) return result;
        return result.map((o) => serializeSelection(o, tree, selection));
    }

    /**
     * その日の運用（臨時が親を置き換える日は臨時の運用だけ）。
     * 有効なカレンダーが無ければ空。`fields` の扱いは findManyByCalendarId と同じ。
     */
    async findManyActive(params: {
        date: string;
        include?: unknown;
        fields?: unknown;
    }): Promise<OperationDetailsDto[] | Record<string, unknown>[]> {
        const { date, include, fields } = params;
        const tree = OPERATIONS_BY_CALENDAR_SELECTION_TREE;
        const selection = parseFieldsOnly({ include, fields }, tree);
        const daily = await this.dailyTimetableReader.resolve(date);
        if (!daily || daily.operationCalendarIds.length === 0) return [];
        const result = await this.operationQuery.findManyByCalendarIds({
            calendarIds: daily.operationCalendarIds,
        });
        if (!selection) return result;
        return result.map((o) => serializeSelection(o, tree, selection));
    }

    /** `include`・`fields` があれば選んだ関連・列だけを返す（docs/adr/0010-v3-include-and-fields.md） */
    async findManyBySpecificPeriod(params: {
        start: string;
        end: string;
        include?: unknown;
        fields?: unknown;
    }): Promise<OperationDetailsDto[] | Record<string, unknown>[]> {
        const { start, end, include, fields } = params;
        const selection = parseSelection(
            { include, fields },
            OPERATIONS_BY_PERIOD_SELECTION_TREE,
        );
        if (!selection) {
            return this.operationQuery.findManyBySpecificPeriod({
                start,
                end,
            });
        }
        return this.operationQuery.findManyBySpecificPeriodWithSelection(
            { start, end },
            selection,
        );
    }

    /** `fields` があれば選んだ項目だけを返す（read-model なので include は受けない。docs/adr/0010-v3-include-and-fields.md） */
    async findOneWithCurrentPosition(params: {
        operationId: string;
        searchTime?: string;
        include?: unknown;
        fields?: unknown;
    }): Promise<OperationCurrentPositionDto | Record<string, unknown> | null> {
        const { operationId, searchTime, include, fields } = params;
        const tree = OPERATION_CURRENT_POSITION_SELECTION_TREE;
        const selection = parseFieldsOnly({ include, fields }, tree);

        const model = await this.operationQuery.findOneForCurrentPosition({
            operationId,
        });
        if (!model) {
            return null;
        }

        const [scoped] = await this.#scopeToSearchDay([model], searchTime);
        const result = buildOperationCurrentPosition(scoped, searchTime);
        if (!selection) {
            return result;
        }
        return serializeSelection(result, tree, selection);
    }

    /**
     * 複数の運用の現在位置をまとめて返す（リアルタイム運用情報用。運用ごとの
     * /:id/current-position を束ねる）。時刻は全件で同じ瞬間にそろえる。
     * `fields` があれば選んだ項目だけを返す（include は受けない）。
     */
    async findManyWithCurrentPosition(params: {
        operationIds: string[];
        searchTime?: string;
        include?: unknown;
        fields?: unknown;
        bypassCache?: boolean;
    }): Promise<OperationCurrentPositionDto[] | Record<string, unknown>[]> {
        const tree = OPERATION_CURRENT_POSITION_SELECTION_TREE;
        const selection = parseFieldsOnly(params, tree);

        const searchTime = params.searchTime ?? dayjs().toISOString();
        const models =
            await this.operationCurrentPositionReader.findManyForCurrentPosition(
                {
                    operationIds: params.operationIds,
                    bypass: params.bypassCache,
                },
            );
        const result = (await this.#scopeToSearchDay(models, searchTime)).map(
            (model) => buildOperationCurrentPosition(model, searchTime),
        );

        if (!selection) {
            return result;
        }
        return result.map((o) => serializeSelection(o, tree, selection));
    }

    /**
     * 現在位置の材料の列車（tripOperationLists）を、searchTime の運行日の決まり（ADR-0032）で絞る。
     * 共有キャッシュから読んだあとで絞るので、キャッシュのキーとタグは変わらない。
     * 有効なカレンダーが無い日は絞らない。
     */
    async #scopeToSearchDay(
        models: OperationModel[],
        searchTime: string | undefined,
    ): Promise<OperationModel[]> {
        const daily = await this.dailyTimetableReader.resolve(
            serviceDateOfSearchTime(searchTime),
        );
        if (!daily) return models;

        const tripCalendarIds = models.flatMap((model) =>
            (model.tripOperationLists ?? []).flatMap((item) =>
                item.trip?.calendarId ? [item.trip.calendarId] : [],
            ),
        );
        const specialIds =
            await this.specialDayReader.findSpecialCalendarIds(tripCalendarIds);

        // 決まりは 1 回だけ選ぶ（臨時の日に運用ごとに臨時ダイヤを読み直さない）
        const rule = await this.daySegmentFilter.resolveRule(daily);
        const result: OperationModel[] = [];
        for (const model of models) {
            const lists = model.tripOperationLists ?? [];
            const kept = this.daySegmentFilter.applyRule(
                lists,
                rule,
                (item): ItinerarySegment => ({
                    id: item.id,
                    tripId: item.tripId,
                    tripBlockId: item.trip?.tripBlockId ?? '',
                    operationId: model.id,
                    operationNumber: model.operationNumber,
                    startStationId: item.startStationId ?? '',
                    endStationId: item.endStationId ?? '',
                    startSeconds: 0,
                    endSeconds: 0,
                    nextTripOperationListId:
                        item.nextTripOperationListId ?? null,
                    operationCalendarId: model.calendarId,
                    tripCalendarId: item.trip?.calendarId ?? null,
                    tripCalendarSpecial: item.trip?.calendarId
                        ? specialIds.has(item.trip.calendarId)
                        : false,
                }),
            );
            result.push(
                kept.length === lists.length
                    ? model
                    : Object.assign(
                          Object.create(Object.getPrototypeOf(model)),
                          model,
                          {
                              tripOperationLists: kept,
                          },
                      ),
            );
        }
        return result;
    }

    /** `include`・`fields` があれば選んだ関連・列だけを返す（docs/adr/0010-v3-include-and-fields.md） */
    async findManyWithTrips(params: {
        calendarId: string;
        asSpecial?: string;
        include?: unknown;
        fields?: unknown;
    }): Promise<OperationWithTripsDto[] | Record<string, unknown>[]> {
        const { calendarId, asSpecial, include, fields } = params;
        const selection = parseSelection(
            { include, fields },
            OPERATION_WITH_TRIPS_SELECTION_TREE,
        );
        const target = asSpecial
            ? await this.#resolveSpecialDay(asSpecial, calendarId)
            : undefined;
        const queryParams = target
            ? {
                  calendarIds: target.operationCalendarIds,
                  scope: target.tripScope,
              }
            : { calendarIds: [calendarId] };
        if (!selection) {
            return this.operationQuery.findManyWithTrips(queryParams);
        }
        return this.operationQuery.findManyWithTripsWithSelection(
            queryParams,
            selection,
        );
    }

    /** `include`・`fields` があれば選んだ関連・列だけを返す（docs/adr/0010-v3-include-and-fields.md） */
    async findOneWithTrips(params: {
        operationId: string;
        asSpecial?: string;
        /** その日に当たる臨時から日の決まりを選ぶ（DaySegmentFilter#resolveRule）。asSpecial とは併用できない */
        date?: string;
        include?: unknown;
        fields?: unknown;
    }): Promise<OperationWithTripsDto | Record<string, unknown> | null> {
        const { operationId, asSpecial, date, include, fields } = params;
        if (asSpecial && date) {
            throw new UseCaseError('asSpecial と date は同時に指定できません', {
                operationId,
                specialCalendarId: asSpecial,
                date,
            });
        }
        const selection = parseSelection(
            { include, fields },
            OPERATION_WITH_TRIPS_SELECTION_TREE,
        );
        let queryParams: { operationId: string; scope?: TripDayScope } = {
            operationId,
        };
        if (asSpecial) {
            const source = await this.specialDayReader.load(asSpecial);
            const [row] =
                await this.operationQuery.findCalendarIdByOperationIds({
                    operationIds: [operationId],
                });
            if (!row) return null;
            if (
                !specialDayOperationCalendarIds(source).includes(row.calendarId)
            ) {
                throw new UseCaseError(
                    '運用が臨時ダイヤの日の運用ではありません',
                    { operationId, specialCalendarId: asSpecial },
                );
            }
            queryParams = {
                operationId,
                scope: {
                    specialCalendarId: source.id,
                    cancelledCalendarIds: source.cancelledCalendarIds,
                },
            };
        }
        if (date) {
            const daily = await this.dailyTimetableReader.resolve(date);
            const [row] =
                await this.operationQuery.findCalendarIdByOperationIds({
                    operationIds: [operationId],
                });
            if (!row) return null;
            // 運用のダイヤがその日に走らなければ、asSpecial の今の 422 と同じにする
            if (!daily?.operationCalendarIds.includes(row.calendarId)) {
                throw new UseCaseError('運用がその日の運用ではありません', {
                    reason: 'operation_not_on_date',
                    operationId,
                    date,
                });
            }
            const rule = await this.daySegmentFilter.resolveRule(daily);
            if (rule.kind === 'special') {
                queryParams = { operationId, scope: rule.scope };
            } else if (rule.kind === 'unfiltered') {
                queryParams = { operationId, scope: { unfiltered: true } };
            }
        }
        if (!selection) {
            return this.operationQuery.findOneWithTrips(queryParams);
        }
        return this.operationQuery.findOneWithTripsWithSelection(
            queryParams,
            selection,
        );
    }

    /** S を読み、calendarId の日の運用のダイヤと列車を外す範囲を決める */
    async #resolveSpecialDay(
        asSpecial: string,
        calendarId: string,
    ): Promise<SpecialDay> {
        const source = await this.specialDayReader.load(asSpecial);
        return resolveSpecialDay(source, calendarId);
    }

    /** `fields` があれば選んだ項目だけを返す（read-model なので include は受けない。docs/adr/0010-v3-include-and-fields.md） */
    async findManyItineraryLinks(params: {
        calendarId?: string;
        date?: string;
        asSpecial?: string;
        include?: unknown;
        fields?: unknown;
    }): Promise<OperationItineraryLinkDto[] | Record<string, unknown>[]> {
        const { calendarId, date, asSpecial, include, fields } = params;
        const tree = OPERATION_ITINERARY_LINK_SELECTION_TREE;
        const selection = parseFieldsOnly({ include, fields }, tree);

        const segments = await this.loadItinerarySegments({
            calendarId,
            date,
            asSpecial,
        });
        const result = buildOperationItineraryLinks(
            VehicleItineraryReadModel.create(segments),
        );

        if (!selection) {
            return result;
        }
        return result.map((o) => serializeSelection(o, tree, selection));
    }

    /** S の日の運用のダイヤの区間を読み、S の日の規則で絞る（臨時自身の運用の区間も入る） */
    async #loadSegmentsForSpecialDay(
        calendarId: string,
        asSpecial: string,
    ): Promise<ItinerarySegment[]> {
        const { operationCalendarIds, tripScope } =
            await this.#resolveSpecialDay(asSpecial, calendarId);
        const segments =
            await this.itinerarySegmentReader.findManyByCalendarIds({
                calendarIds: operationCalendarIds,
            });
        return filterSegmentsForDay(segments, tripScope);
    }

    /**
     * calendarId か date（その日の運用のカレンダー）のどちらかで区間を読む。
     * asSpecial があれば、S の日の運用のダイヤの区間を読み、S の日の規則で絞る。
     * asSpecial が無ければ、定期の日として別の臨時の列車の区間を外す。date は、その日に当たる臨時が 1 つならその臨時の日の規則、無ければ定期の日の規則で絞る。
     */
    private async loadItinerarySegments(params: {
        calendarId?: string;
        date?: string;
        asSpecial?: string;
    }): Promise<ItinerarySegment[]> {
        const { calendarId, date, asSpecial } = params;
        if (calendarId !== undefined && asSpecial) {
            return this.#loadSegmentsForSpecialDay(calendarId, asSpecial);
        }
        if (calendarId !== undefined) {
            // 運用表の取得（scope なし）と同じく、別の臨時の列車の区間は外す
            return filterSegmentsForDay(
                await this.itinerarySegmentReader.findManyByCalendarId({
                    calendarId,
                }),
                null,
            );
        }
        // 入口の検めで calendarId か date のどちらかは必ずある。届いたらデータの不整合として扱う
        if (date === undefined) {
            throw new UnexpectedError('calendarId も date も渡されていません');
        }
        const daily = await this.dailyTimetableReader.resolve(date);
        if (!daily || daily.operationCalendarIds.length === 0) return [];
        return this.daySegmentFilter.apply(
            await this.itinerarySegmentReader.findManyByCalendarIds({
                calendarIds: daily.operationCalendarIds,
            }),
            daily,
        );
    }

    /**
     * 駅が無ければ空（fields の検めを先にする）。
     * `fields` があれば選んだ項目だけを返す（include は受けない）。
     */
    async findManyNextSegmentCandidates(params: {
        calendarId: string;
        stationId?: string;
        afterSeconds: number;
        asSpecial?: string;
        include?: unknown;
        fields?: unknown;
    }): Promise<NextSegmentCandidateDto[] | Record<string, unknown>[]> {
        const {
            calendarId,
            stationId,
            afterSeconds,
            asSpecial,
            include,
            fields,
        } = params;
        const tree = NEXT_SEGMENT_CANDIDATE_SELECTION_TREE;
        const selection = parseFieldsOnly({ include, fields }, tree);

        if (!stationId) return [];

        // asSpecial があればその臨時の日の区間（親の運用に載せた臨時の列車も候補になる）。
        // 無ければ、編集中の列車が分からないので定期の日の決まりで、ほかの臨時の列車を候補・「つながり済み」から外す
        const segments = asSpecial
            ? await this.#loadSegmentsForSpecialDay(calendarId, asSpecial)
            : filterSegmentsForDay(
                  await this.itinerarySegmentReader.findManyByCalendarId({
                      calendarId,
                  }),
                  null,
              );
        const result = buildNextSegmentCandidates(segments, {
            stationId,
            afterSeconds,
        });

        if (!selection) {
            return result;
        }
        return result.map((o) => serializeSelection(o, tree, selection));
    }
}

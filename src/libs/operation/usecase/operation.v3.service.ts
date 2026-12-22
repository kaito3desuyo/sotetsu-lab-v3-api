import { Injectable } from '@nestjs/common';
import dayjs from 'dayjs';
import { UnexpectedError } from '../../../core/classes/unexpected-error.js';
import {
    parseFieldsOnly,
    parseSelection,
} from '../../../core/utils/selection/parse-selection.js';
import { serializeSelection } from '../../../core/utils/selection/serialize-selection.js';
import { DailyTimetableReader } from '../../calendar/usecase/daily-timetable.reader.js';
import { buildOperationCurrentPosition } from './read-models/operation-current-position.read-model.js';
import { VehicleItineraryReadModel } from './read-models/vehicle-itinerary.read-model.js';
import { ItinerarySegmentReader } from './itinerary-segment.reader.js';
import { OperationCurrentPositionReader } from './operation-current-position.reader.js';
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
    ) {}

    findAllGroups(): OperationGroupDto[] {
        return getOperationGroups();
    }

    /** `fields` があれば選んだ列だけを返す（docs/adr/0010-v3-include-and-fields.md） */
    async findManyByCalendarId(params: {
        calendarId: string;
        include?: unknown;
        fields?: unknown;
    }): Promise<OperationDetailsDto[] | Record<string, unknown>[]> {
        const { calendarId, include, fields } = params;
        const tree = OPERATIONS_BY_CALENDAR_SELECTION_TREE;
        const selection = parseFieldsOnly({ include, fields }, tree);
        const result = await this.operationQuery.findManyByCalendarId({
            calendarId,
        });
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

        const result = buildOperationCurrentPosition(model, searchTime);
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
        const result = models.map((model) =>
            buildOperationCurrentPosition(model, searchTime),
        );

        if (!selection) {
            return result;
        }
        return result.map((o) => serializeSelection(o, tree, selection));
    }

    /** `include`・`fields` があれば選んだ関連・列だけを返す（docs/adr/0010-v3-include-and-fields.md） */
    async findManyWithTrips(params: {
        calendarId: string;
        include?: unknown;
        fields?: unknown;
    }): Promise<OperationWithTripsDto[] | Record<string, unknown>[]> {
        const { calendarId, include, fields } = params;
        const selection = parseSelection(
            { include, fields },
            OPERATION_WITH_TRIPS_SELECTION_TREE,
        );
        if (!selection) {
            return this.operationQuery.findManyWithTrips({
                calendarIds: [calendarId],
            });
        }
        return this.operationQuery.findManyWithTripsWithSelection(
            { calendarIds: [calendarId] },
            selection,
        );
    }

    /** `include`・`fields` があれば選んだ関連・列だけを返す（docs/adr/0010-v3-include-and-fields.md） */
    async findOneWithTrips(params: {
        operationId: string;
        include?: unknown;
        fields?: unknown;
    }): Promise<OperationWithTripsDto | Record<string, unknown> | null> {
        const { operationId, include, fields } = params;
        const selection = parseSelection(
            { include, fields },
            OPERATION_WITH_TRIPS_SELECTION_TREE,
        );
        if (!selection) {
            return this.operationQuery.findOneWithTrips({ operationId });
        }
        return this.operationQuery.findOneWithTripsWithSelection(
            { operationId },
            selection,
        );
    }

    /** `fields` があれば選んだ項目だけを返す（read-model なので include は受けない。docs/adr/0010-v3-include-and-fields.md） */
    async findManyItineraryLinks(params: {
        calendarId?: string;
        date?: string;
        include?: unknown;
        fields?: unknown;
    }): Promise<OperationItineraryLinkDto[] | Record<string, unknown>[]> {
        const { calendarId, date, include, fields } = params;
        const tree = OPERATION_ITINERARY_LINK_SELECTION_TREE;
        const selection = parseFieldsOnly({ include, fields }, tree);

        const segments = await this.loadItinerarySegments({
            calendarId,
            date,
        });
        const result = buildOperationItineraryLinks(
            VehicleItineraryReadModel.create(segments),
        );

        if (!selection) {
            return result;
        }
        return result.map((o) => serializeSelection(o, tree, selection));
    }

    /** calendarId か date（その日の運用のカレンダー）のどちらかで区間を読む */
    private async loadItinerarySegments(params: {
        calendarId?: string;
        date?: string;
    }): Promise<ItinerarySegment[]> {
        const { calendarId, date } = params;
        if (calendarId !== undefined) {
            return this.itinerarySegmentReader.findManyByCalendarId({
                calendarId,
            });
        }
        // 入口の検めで calendarId か date のどちらかは必ずある。届いたらデータの不整合として扱う
        if (date === undefined) {
            throw new UnexpectedError('calendarId も date も渡されていません');
        }
        const daily = await this.dailyTimetableReader.resolve(date);
        if (!daily || daily.operationCalendarIds.length === 0) return [];
        return this.itinerarySegmentReader.findManyByCalendarIds({
            calendarIds: daily.operationCalendarIds,
        });
    }

    /**
     * 駅が無ければ空（fields の検めを先にする）。
     * `fields` があれば選んだ項目だけを返す（include は受けない）。
     */
    async findManyNextSegmentCandidates(params: {
        calendarId: string;
        stationId?: string;
        afterSeconds: number;
        include?: unknown;
        fields?: unknown;
    }): Promise<NextSegmentCandidateDto[] | Record<string, unknown>[]> {
        const { calendarId, stationId, afterSeconds, include, fields } = params;
        const tree = NEXT_SEGMENT_CANDIDATE_SELECTION_TREE;
        const selection = parseFieldsOnly({ include, fields }, tree);

        if (!stationId) return [];

        const result = buildNextSegmentCandidates(
            await this.itinerarySegmentReader.findManyByCalendarId({
                calendarId,
            }),
            { stationId, afterSeconds },
        );

        if (!selection) {
            return result;
        }
        return result.map((o) => serializeSelection(o, tree, selection));
    }
}

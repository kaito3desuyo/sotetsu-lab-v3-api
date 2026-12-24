import {
    Controller,
    Get,
    Headers,
    Param,
    Query,
    UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../../../core/modules/auth/auth.guard.js';
import { CACHE_CONTROL } from '../../../core/modules/cache-control/cache-control.constants.js';
import { CacheControl } from '../../../core/modules/cache-control/cache-control.decorator.js';
import { RBACGuard } from '../../../core/modules/rbac/rbac.guard.js';
import { wantsFreshRead } from '../../../core/modules/shared-cache/bypass.js';
import { NextSegmentCandidateDto } from '../usecase/dtos/next-segment-candidate.dto.js';
import { OperationItineraryLinkDto } from '../usecase/dtos/operation-itinerary-link.dto.js';
import { OperationCurrentPositionDto } from '../usecase/dtos/operation-current-position.dto.js';
import { OperationDetailsDto } from '../usecase/dtos/operation-details.dto.js';
import { OperationGroupDto } from '../usecase/dtos/operation-group.dto.js';
import { OperationWithTripsDto } from '../usecase/dtos/operation-with-trips.dto.js';
import { AsSpecialQuery } from '../usecase/params/as-special.query.js';
import { OperationTripsQuery } from '../usecase/params/operation-trips.query.js';
import { NextOperationCandidatesQuery } from '../usecase/params/next-operation-candidates.query.js';
import { DateQuery } from '../../calendar/usecase/params/date.query.js';
import { OperationCalendarIdParam } from '../usecase/params/operation-calendar-id.param.js';
import { OperationIdParam } from '../usecase/params/operation-id.param.js';
import { OperationItineraryLinksQuery } from '../usecase/params/operation-itinerary-links.query.js';
import { OperationCurrentPositionsQuery } from '../usecase/params/operation-current-positions.query.js';
import { PeriodParam } from '../usecase/params/period.param.js';
import { SearchTimeQuery } from '../usecase/params/search-time.query.js';
import { OperationV3Service } from '../usecase/operation.v3.service.js';

@Controller()
@UseGuards(AuthGuard, RBACGuard)
export class OperationV3Controller {
    constructor(private readonly operationV3Service: OperationV3Service) {}

    @Get('/groups')
    @CacheControl(CACHE_CONTROL.MASTER)
    findAllGroups(): OperationGroupDto[] {
        return this.operationV3Service.findAllGroups();
    }

    /**
     * その日の運用（臨時が親を置き換える日は臨時の運用だけ）。`?date=YYYY-MM-DD`。
     * `/:id/...` と衝突しないよう、`:id` を含む口より前に置く。
     * `fields` で返す列を選べる（docs/adr/0010-v3-include-and-fields.md）
     */
    @Get('/active')
    @CacheControl(CACHE_CONTROL.TIMETABLE)
    async findManyActive(
        @Query() query: DateQuery,
        @Query('include') include?: unknown,
        @Query('fields') fields?: unknown,
    ): Promise<OperationDetailsDto[] | Record<string, unknown>[]> {
        return this.operationV3Service.findManyActive({
            date: query.date,
            include,
            fields,
        });
    }

    /** `fields` で返す列を選べる（docs/adr/0010-v3-include-and-fields.md） */
    @Get('/calendar/:calendarId')
    @CacheControl(CACHE_CONTROL.TIMETABLE)
    async findManyByCalendarId(
        @Param() param: OperationCalendarIdParam,
        @Query() query: AsSpecialQuery,
        @Query('include') include?: unknown,
        @Query('fields') fields?: unknown,
    ): Promise<OperationDetailsDto[] | Record<string, unknown>[]> {
        const result = await this.operationV3Service.findManyByCalendarId({
            calendarId: param.calendarId,
            asSpecial: query.asSpecial,
            include,
            fields,
        });

        return result;
    }

    /**
     * ダイヤ内の全運用を列車つきで返す（運用表用。運用ごとの /:id/trips を束ねる）。
     * `include`・`fields` で返す関連・列を選べる（docs/adr/0010-v3-include-and-fields.md）
     */
    @Get('/calendar/:calendarId/trips')
    @CacheControl(CACHE_CONTROL.TIMETABLE)
    async findManyWithTrips(
        @Param() param: OperationCalendarIdParam,
        @Query() query: AsSpecialQuery,
        @Query('include') include?: unknown,
        @Query('fields') fields?: unknown,
    ): Promise<OperationWithTripsDto[] | Record<string, unknown>[]> {
        const result = await this.operationV3Service.findManyWithTrips({
            calendarId: param.calendarId,
            asSpecial: query.asSpecial,
            include,
            fields,
        });

        return result;
    }

    /**
     * 運番が変わる車両のつながり（運用表・行路図の前後の運用用）。`?calendarId=` か `?date=` のどちらか 1 つ。
     * `fields` で返す項目を選べる（include は受けない。docs/adr/0010-v3-include-and-fields.md）
     */
    @Get('/itinerary-links')
    @CacheControl(CACHE_CONTROL.TIMETABLE)
    findManyItineraryLinks(
        @Query() query: OperationItineraryLinksQuery,
        @Query('include') include?: unknown,
        @Query('fields') fields?: unknown,
    ): Promise<OperationItineraryLinkDto[] | Record<string, unknown>[]> {
        return this.operationV3Service.findManyItineraryLinks({
            calendarId: query.calendarId,
            date: query.date,
            asSpecial: query.asSpecial,
            include,
            fields,
        });
    }

    /**
     * 「次の運用」の候補。`stationId` で始まり、`afterSeconds`（鉄道日の 0 時からの秒）以降の区間。
     * `fields` で返す項目を選べる（include は受けない。docs/adr/0010-v3-include-and-fields.md）
     */
    @Get('/next-operation-candidates')
    @CacheControl(CACHE_CONTROL.TIMETABLE)
    async findManyNextSegmentCandidates(
        @Query() query: NextOperationCandidatesQuery,
        @Query('include') include?: unknown,
        @Query('fields') fields?: unknown,
    ): Promise<NextSegmentCandidateDto[] | Record<string, unknown>[]> {
        return this.operationV3Service.findManyNextSegmentCandidates({
            calendarId: query.calendarId,
            stationId: query.stationId,
            afterSeconds: Number(query.afterSeconds) || 0,
            asSpecial: query.asSpecial,
            include,
            fields,
        });
    }

    /**
     * 複数の運用の現在位置をまとめて返す（リアルタイム運用情報用。運用ごとの
     * /:id/current-position を束ねる）。`operationIds=a,b,c`。
     * `fields` で返す項目を選べる（include は受けない。docs/adr/0010-v3-include-and-fields.md）
     */
    @Get('/current-positions')
    @CacheControl(CACHE_CONTROL.REALTIME)
    async findManyWithCurrentPosition(
        @Query() query: OperationCurrentPositionsQuery,
        @Query('include') include?: unknown,
        @Query('fields') fields?: unknown,
        @Headers('cache-control') cacheControl?: string,
        @Headers('pragma') pragma?: string,
    ): Promise<OperationCurrentPositionDto[] | Record<string, unknown>[]> {
        const result =
            await this.operationV3Service.findManyWithCurrentPosition({
                operationIds: query.operationIds,
                searchTime: query.searchTime,
                include,
                fields,
                bypassCache: wantsFreshRead({ cacheControl, pragma }),
            });

        return result;
    }

    /** `include`・`fields` で返す関連・列を選べる（docs/adr/0010-v3-include-and-fields.md） */
    @Get('/from/:start/to/:end')
    @CacheControl(CACHE_CONTROL.TIMETABLE)
    async findManyBySpecificPeriod(
        @Param() param: PeriodParam,
        @Query('include') include?: unknown,
        @Query('fields') fields?: unknown,
    ): Promise<OperationDetailsDto[] | Record<string, unknown>[]> {
        const result = await this.operationV3Service.findManyBySpecificPeriod({
            start: param.start,
            end: param.end,
            include,
            fields,
        });

        return result;
    }

    /** `include`・`fields` で返す関連・列を選べる（docs/adr/0010-v3-include-and-fields.md） */
    @Get('/:id/trips')
    @CacheControl(CACHE_CONTROL.TIMETABLE)
    async findOneWithTrips(
        @Param() param: OperationIdParam,
        @Query() query: OperationTripsQuery,
        @Query('include') include?: unknown,
        @Query('fields') fields?: unknown,
    ): Promise<OperationWithTripsDto | Record<string, unknown> | null> {
        const result = await this.operationV3Service.findOneWithTrips({
            operationId: param.id,
            asSpecial: query.asSpecial,
            date: query.date,
            include,
            fields,
        });

        return result;
    }

    /** `fields` で返す項目を選べる（include は受けない。docs/adr/0010-v3-include-and-fields.md） */
    @Get('/:id/current-position')
    @CacheControl(CACHE_CONTROL.REALTIME)
    async findOneWithCurrentPosition(
        @Param() param: OperationIdParam,
        @Query() query: SearchTimeQuery,
        @Query('include') include?: unknown,
        @Query('fields') fields?: unknown,
    ): Promise<OperationCurrentPositionDto | Record<string, unknown> | null> {
        const result = await this.operationV3Service.findOneWithCurrentPosition(
            {
                operationId: param.id,
                searchTime: query.searchTime,
                include,
                fields,
            },
        );

        return result;
    }
}

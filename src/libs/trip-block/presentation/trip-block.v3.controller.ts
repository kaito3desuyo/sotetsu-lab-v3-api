import {
    Body,
    Controller,
    Get,
    Headers,
    Param,
    ParseArrayPipe,
    Patch,
    Post,
    Put,
    Query,
    UseGuards,
} from '@nestjs/common';
import { validationPipeOptions } from '../../../core/configs/validator-options.js';
import { AuthGuard } from '../../../core/modules/auth/auth.guard.js';
import { CACHE_CONTROL } from '../../../core/modules/cache-control/cache-control.constants.js';
import { CacheControl } from '../../../core/modules/cache-control/cache-control.decorator.js';
import { wantsFreshRead } from '../../../core/modules/shared-cache/bypass.js';
import { RBAC } from '../../../core/modules/rbac/rbac.decorator.js';
import { RBACGuard } from '../../../core/modules/rbac/rbac.guard.js';
import { Role } from '../../../core/modules/rbac/role.enum.js';
import { AddTripToTripBlockDto } from '../usecase/dtos/add-trip-to-trip-block.dto.js';
import { CopyToRevisionDto } from '../usecase/dtos/copy-to-revision.dto.js';
import { CreateTripBlockDto } from '../usecase/dtos/create-trip-block.dto.js';
import { DeleteTripFromTripBlockDto } from '../usecase/dtos/delete-trip-from-trip-block.dto.js';
import { ReplaceTripBlockDto } from '../usecase/dtos/replace-trip-block.dto.js';
import { TripSummaryDto } from '../usecase/dtos/trip-summary.dto.js';
import { TripSummaryFindManyQuery } from '../usecase/params/trip-summary-find-many.query.js';
import { TripBlockDetailsDto } from '../usecase/dtos/trip-block-details.dto.js';
import { AddTripToTripBlockParam } from '../usecase/params/add-trip-to-trip-block.param.js';
import { DeleteTripFromTripBlockParam } from '../usecase/params/delete-trip-from-trip-block.param.js';
import { ReplaceTripBlockParam } from '../usecase/params/replace-trip-block.param.js';
import { TripBlockFindManyByFilterQuery } from '../usecase/params/trip-block-find-many-by-filter.query.js';
import { RevisionComparisonDto } from '../usecase/dtos/revision-comparison.dto.js';
import { RevisionComparisonQuery } from '../usecase/params/revision-comparison.query.js';
import { RevisionComparisonV3Service } from '../usecase/revision-comparison.v3.service.js';
import { TripBlockV3Service } from '../usecase/trip-block.v3.service.js';
import { TripBlockIdParam } from '../usecase/params/trip-block-id.param.js';

@Controller()
@UseGuards(AuthGuard, RBACGuard)
export class TripBlockV3Controller {
    constructor(
        private readonly tripBlockV3Service: TripBlockV3Service,
        private readonly revisionComparisonV3Service: RevisionComparisonV3Service,
    ) {}

    /** `include=道筋` で結合する関連を、`fields[資源]=項目,項目` で返す列を選べる（docs/adr/0010-v3-include-and-fields.md） */
    @Get('/')
    @CacheControl(CACHE_CONTROL.TIMETABLE)
    async findManyByFilter(
        @Query() query: TripBlockFindManyByFilterQuery,
        @Headers('cache-control') cacheControl?: string,
        @Headers('pragma') pragma?: string,
    ): Promise<TripBlockDetailsDto[] | Record<string, unknown>[]> {
        const result = await this.tripBlockV3Service.findManyByFilter({
            calendarId: query.calendarId,
            calendarIds: query.calendarIds,
            includeSpecials: query.includeSpecials,
            tripDirection: query.tripDirection,
            include: query.include,
            fields: query.fields,
            bypassCache: wantsFreshRead({ cacheControl, pragma }),
        });

        return result;
    }

    /** 列車の一覧を始発と終着だけで返す（管理画面用） */
    @Get('/trip-summaries')
    @CacheControl(CACHE_CONTROL.TIMETABLE)
    @RBAC(Role.EDITOR, Role.MANAGER)
    async findTripSummaries(
        @Query() query: TripSummaryFindManyQuery,
        @Headers('cache-control') cacheControl?: string,
        @Headers('pragma') pragma?: string,
    ): Promise<TripSummaryDto[]> {
        return this.tripBlockV3Service.findTripSummaries({
            calendarId: query.calendarId,
            tripDirection: query.tripDirection,
            stationId: query.stationId,
            bypassCache: wantsFreshRead({ cacheControl, pragma }),
        });
    }

    /** 前のダイヤの列車ごとに、新しいダイヤの相手があるかを返す（管理画面用）。`/:id` より前に置く */
    @Get('/revision-comparison')
    @CacheControl(CACHE_CONTROL.REALTIME)
    @RBAC(Role.EDITOR, Role.MANAGER)
    async findRevisionComparison(
        @Query() query: RevisionComparisonQuery,
    ): Promise<RevisionComparisonDto> {
        return this.revisionComparisonV3Service.find({
            calendarId: query.calendarId,
            tripDirection: query.tripDirection,
        });
    }

    /** グループの列車を始発と終着だけで返す（管理画面用） */
    @Get('/:id/trip-summaries')
    @RBAC(Role.EDITOR, Role.MANAGER)
    async findTripSummariesByTripBlockId(
        @Param() param: TripBlockIdParam,
    ): Promise<TripSummaryDto[]> {
        return this.tripBlockV3Service.findTripSummariesByTripBlockId(param.id);
    }

    /** `include`・`fields` で返す関連・列を選べる（docs/adr/0010-v3-include-and-fields.md） */
    @Get('/:id')
    @CacheControl(CACHE_CONTROL.TIMETABLE)
    async findOneById(
        @Param() param: TripBlockIdParam,
        @Query('include') include?: unknown,
        @Query('fields') fields?: unknown,
    ): Promise<TripBlockDetailsDto | Record<string, unknown> | null> {
        const result = await this.tripBlockV3Service.findOneById({
            id: param.id,
            include,
            fields,
        });

        return result;
    }

    @Post('/bulk')
    @RBAC(Role.EDITOR, Role.MANAGER)
    async createManyTripBlocks(
        @Body(
            new ParseArrayPipe({
                items: CreateTripBlockDto,
                ...validationPipeOptions,
            }),
        )
        dtos: CreateTripBlockDto[],
    ): Promise<TripBlockDetailsDto[]> {
        const result = await this.tripBlockV3Service.createManyTripBlocks(dtos);

        return result;
    }

    /** 前のダイヤの 1 グループから、確かめた列車だけを新しいダイヤに入れる。すでに相手があれば 409 */
    @Post('/:id/copy-to-revision')
    @RBAC(Role.EDITOR, Role.MANAGER)
    async copyToRevision(
        @Param() param: TripBlockIdParam,
        @Body() dto: CopyToRevisionDto,
    ): Promise<TripBlockDetailsDto> {
        return this.revisionComparisonV3Service.copy({
            tripBlockId: param.id,
            dto,
        });
    }

    @Put('/:id')
    @RBAC(Role.EDITOR, Role.MANAGER)
    async replaceOneTripBlock(
        @Param() param: ReplaceTripBlockParam,
        @Body() dto: ReplaceTripBlockDto,
    ): Promise<TripBlockDetailsDto> {
        const result = await this.tripBlockV3Service.replaceOneTripBlock({
            id: param.id,
            dto,
        });

        return result;
    }

    @Patch('/:id/add-trip')
    @RBAC(Role.EDITOR, Role.MANAGER)
    async addTripToTripBlock(
        @Param() param: AddTripToTripBlockParam,
        @Body() dto: AddTripToTripBlockDto,
    ): Promise<TripBlockDetailsDto | null> {
        const result = await this.tripBlockV3Service.addTripToTripBlock({
            id: param.id,
            dto,
        });

        return result;
    }

    @Patch('/:id/delete-trip')
    @RBAC(Role.EDITOR, Role.MANAGER)
    async deleteTripFromTripBlock(
        @Param() param: DeleteTripFromTripBlockParam,
        @Body() dto: DeleteTripFromTripBlockDto,
    ): Promise<TripBlockDetailsDto | null> {
        const result = await this.tripBlockV3Service.deleteTripFromTripBlock({
            id: param.id,
            dto,
        });

        return result;
    }
}

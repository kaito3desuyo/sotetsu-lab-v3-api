import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    HttpStatus,
    Param,
    Patch,
    Post,
    Put,
    Query,
    Res,
    UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { AuthGuard } from '../../../core/modules/auth/auth.guard.js';
import { CACHE_CONTROL } from '../../../core/modules/cache-control/cache-control.constants.js';
import { CacheControl } from '../../../core/modules/cache-control/cache-control.decorator.js';
import { RBAC } from '../../../core/modules/rbac/rbac.decorator.js';
import { RBACGuard } from '../../../core/modules/rbac/rbac.guard.js';
import { Role } from '../../../core/modules/rbac/role.enum.js';
import { OperationDetailsDto } from '../../operation/usecase/dtos/operation-details.dto.js';
import {
    CalendarV3Service,
    type CalendarWithKindDto,
} from '../usecase/calendar.v3.service.js';
import { ActiveCalendarDto } from '../usecase/dtos/active-calendar.dto.js';
import { AddOperationsDto } from '../usecase/dtos/add-operations.dto.js';
import { ReplaceOperationsDto } from '../usecase/dtos/replace-operations.dto.js';
import { ReplaceCalendarDatesDto } from '../usecase/dtos/replace-calendar-dates.dto.js';
import { CalendarDatesV3Service } from '../usecase/calendar-dates.v3.service.js';
import { CalendarDetailsDto } from '../usecase/dtos/calendar-details.dto.js';
import { CreateSpecialTimetableDto } from '../usecase/dtos/create-special-timetable.dto.js';
import { ReplacedTripsDto } from '../usecase/dtos/replaced-trips.dto.js';
import { SpecialTimetableDetailsDto } from '../usecase/dtos/special-timetable-details.dto.js';
import { UpdateSpecialTimetableDto } from '../usecase/dtos/update-special-timetable.dto.js';
import { RegularTimetableDto } from '../usecase/dtos/regular-timetable.dto.js';
import type { HolidayDto } from '../usecase/dtos/holiday.dto.js';
import { HolidayFindManyQuery } from '../usecase/params/holiday-find-many.query.js';
import { CreateRevisionDto } from '../usecase/dtos/create-revision.dto.js';
import { MoveRevisionDto } from '../usecase/dtos/move-revision.dto.js';
import { RevisionResultDto } from '../usecase/dtos/revision-result.dto.js';
import { RevisionStartDateParam } from '../usecase/params/revision-start-date.param.js';
import { UpdateDismissedTripsDto } from '../usecase/dtos/update-dismissed-trips.dto.js';
import { RevisionDismissedTripsV3Service } from '../usecase/revision-dismissed-trips.v3.service.js';
import { RegularTimetableV3Service } from '../usecase/regular-timetable.v3.service.js';
import { CalendarFindManyQuery } from '../usecase/params/calendar-find-many.query.js';
import { CalendarIdParam } from '../usecase/params/calendar-id.param.js';
import { SpecialTimetableOperationIdParam } from '../usecase/params/special-timetable-operation-id.param.js';
import { TimetableOperationsV3Service } from '../usecase/timetable-operations.v3.service.js';
import { SpecialTimetableV3Service } from '../usecase/special-timetable.v3.service.js';
import { DateParam } from '../usecase/params/date.param.js';
import { DateQuery } from '../usecase/params/date.query.js';

@Controller()
@UseGuards(AuthGuard, RBACGuard)
export class CalendarV3Controller {
    constructor(
        private readonly calendarV3Service: CalendarV3Service,
        private readonly specialTimetableV3Service: SpecialTimetableV3Service,
        private readonly regularTimetableV3Service: RegularTimetableV3Service,
        private readonly calendarDatesV3Service: CalendarDatesV3Service,
        private readonly timetableOperationsV3Service: TimetableOperationsV3Service,
        private readonly revisionDismissedTripsV3Service: RevisionDismissedTripsV3Service,
    ) {}

    /**
     * `fields` で返す列を選べる（docs/adr/0010-v3-include-and-fields.md）。
     * `kind=special` なら臨時ダイヤの一覧（`parentCalendarId` でその定期を親に持つ臨時だけ）を返す。
     * `kind=regular` なら定期ダイヤの一覧（`serviceName`・`include`・`fields` は見ない）。
     * 改正の書き込みがすぐ見えるよう、この場合だけ Cache-Control を no-store にする
     */
    @Get('/')
    @CacheControl(CACHE_CONTROL.MASTER)
    async findMany(
        @Query() query: CalendarFindManyQuery,
        @Query('serviceName') serviceName: string | undefined,
        @Query('include') include: unknown,
        @Query('fields') fields: unknown,
        @Res({ passthrough: true }) res: Response,
    ): Promise<
        | CalendarDetailsDto[]
        | Record<string, unknown>[]
        | SpecialTimetableDetailsDto[]
        | RegularTimetableDto[]
    > {
        if (query.kind === 'regular') {
            res.locals.cacheControl = CACHE_CONTROL.REALTIME;
            return this.calendarV3Service.findManyRegular();
        }
        if (query.kind === 'special') {
            return this.specialTimetableV3Service.findMany({
                parentCalendarId: query.parentCalendarId,
            });
        }
        const result = await this.calendarV3Service.findMany({
            serviceName,
            include,
            fields,
        });

        return result;
    }

    /** 平日ダイヤと土休日ダイヤの祝日を日ごとに突き合わせた一覧。`/:id` より前に書く */
    @Get('/holidays')
    @CacheControl(CACHE_CONTROL.REALTIME)
    async findHolidays(
        @Query() query: HolidayFindManyQuery,
    ): Promise<HolidayDto[]> {
        return this.calendarV3Service.findHolidays({
            from: query.from,
            to: query.to,
        });
    }

    /** `fields` で返す列を選べる（docs/adr/0010-v3-include-and-fields.md） */
    @Get('/as/of/:date')
    @CacheControl(CACHE_CONTROL.MASTER)
    async findOneBySpecificDate(
        @Param() param: DateParam,
        @Query('include') include?: unknown,
        @Query('fields') fields?: unknown,
    ): Promise<CalendarDetailsDto | Record<string, unknown> | undefined> {
        const result = await this.calendarV3Service.findOneBySpecificDate({
            date: param.date,
            include,
            fields,
        });

        return result;
    }

    /** その日に有効なカレンダー（定期・臨時・運休日つき）の一覧。`fields` は受けない */
    @Get('/active')
    @CacheControl(CACHE_CONTROL.MASTER)
    async findManyActiveBySpecificDate(
        @Query() query: DateQuery,
    ): Promise<ActiveCalendarDto[]> {
        return this.calendarV3Service.findManyActiveBySpecificDate({
            date: query.date,
        });
    }

    /** 定期ダイヤの改正を作る（平日・土休日の新しい 2 行）。`/:id` より前に書く */
    @Post('/revisions')
    @RBAC(Role.MANAGER)
    async postRevision(
        @Body() body: CreateRevisionDto,
    ): Promise<RevisionResultDto> {
        return this.regularTimetableV3Service.createRevision(body);
    }

    /** 改正の始まりの日を動かす */
    @Patch('/revisions/:startDate')
    @RBAC(Role.MANAGER)
    async patchRevision(
        @Param() param: RevisionStartDateParam,
        @Body() body: MoveRevisionDto,
    ): Promise<RevisionResultDto> {
        return this.regularTimetableV3Service.moveRevision(
            param.startDate,
            body,
        );
    }

    /** まだ始まっていない改正を取り消す */
    @Delete('/revisions/:startDate')
    @RBAC(Role.MANAGER)
    @HttpCode(HttpStatus.NO_CONTENT)
    async deleteRevision(
        @Param() param: RevisionStartDateParam,
    ): Promise<void> {
        await this.regularTimetableV3Service.cancelRevision(param.startDate);
    }

    /** `fields` で返す列を選べる（docs/adr/0010-v3-include-and-fields.md） */
    @Get('/:id')
    @CacheControl(CACHE_CONTROL.MASTER)
    async findOne(
        @Param() param: CalendarIdParam,
        @Query('include') include?: unknown,
        @Query('fields') fields?: unknown,
    ): Promise<CalendarWithKindDto | Record<string, unknown> | null> {
        const result = await this.calendarV3Service.findOne({
            id: param.id,
            include,
            fields,
        });

        return result;
    }

    @Post()
    @RBAC(Role.MANAGER)
    async post(
        @Body() body: CreateSpecialTimetableDto,
    ): Promise<SpecialTimetableDetailsDto> {
        return this.specialTimetableV3Service.create(body);
    }

    @Patch('/:id')
    @RBAC(Role.MANAGER)
    async patch(
        @Param() param: CalendarIdParam,
        @Body() body: UpdateSpecialTimetableDto,
    ): Promise<SpecialTimetableDetailsDto> {
        return this.specialTimetableV3Service.update(param.id, body);
    }

    @Delete('/:id')
    @RBAC(Role.MANAGER)
    @HttpCode(HttpStatus.NO_CONTENT)
    async delete(@Param() param: CalendarIdParam): Promise<void> {
        await this.specialTimetableV3Service.deleteOneById(param.id);
    }

    /** 置き換える列車は、臨時の列車を入れる editor も指定する（ADR-0034） */
    @Put('/:id/replaced-trips')
    @RBAC(Role.EDITOR, Role.MANAGER)
    @HttpCode(HttpStatus.OK)
    async putReplacedTrips(
        @Param() param: CalendarIdParam,
        @Body() body: ReplacedTripsDto,
    ): Promise<SpecialTimetableDetailsDto> {
        return this.specialTimetableV3Service.setReplacedTrips(
            param.id,
            body.tripIds,
        );
    }

    @Post('/:id/operations')
    @RBAC(Role.EDITOR, Role.MANAGER)
    async postOperations(
        @Param() param: CalendarIdParam,
        @Body() body: AddOperationsDto,
    ): Promise<OperationDetailsDto[]> {
        return this.timetableOperationsV3Service.addOperations(
            param.id,
            body.operationNumbers,
        );
    }

    @Post('/:id/operations/copy-from-parent')
    @RBAC(Role.EDITOR, Role.MANAGER)
    async postCopyFromParent(
        @Param() param: CalendarIdParam,
    ): Promise<OperationDetailsDto[]> {
        return this.specialTimetableV3Service.copyOperationsFromParent(
            param.id,
        );
    }

    @Delete('/:id/operations/:operationId')
    @RBAC(Role.EDITOR, Role.MANAGER)
    @HttpCode(HttpStatus.NO_CONTENT)
    async deleteOperation(
        @Param() param: SpecialTimetableOperationIdParam,
    ): Promise<void> {
        await this.timetableOperationsV3Service.removeOperations(param.id, [
            param.operationId,
        ]);
    }

    /**
     * 運用の番号を、渡した一覧どおりにする（1 つでも断れば何も書かない）。
     * expectedOperationNumbers が今の番号と違えば 409
     */
    @Put('/:id/operations')
    @RBAC(Role.EDITOR, Role.MANAGER)
    @HttpCode(HttpStatus.NO_CONTENT)
    async putOperations(
        @Param() param: CalendarIdParam,
        @Body() body: ReplaceOperationsDto,
    ): Promise<void> {
        await this.timetableOperationsV3Service.replaceOperations(
            param.id,
            body.operationNumbers,
            body.expectedOperationNumbers,
        );
    }

    /**
     * 定期の行か臨時の運転日を、渡した一覧どおりにする（1 つでも断られたら何も書かない）。
     * expectedDates が今の行と違えば 409
     */
    @Put('/:id/dates')
    @RBAC(Role.MANAGER)
    @HttpCode(HttpStatus.NO_CONTENT)
    async putDates(
        @Param() param: CalendarIdParam,
        @Body() body: ReplaceCalendarDatesDto,
    ): Promise<void> {
        await this.calendarDatesV3Service.replaceDates(
            param.id,
            body.dates,
            body.expectedDates,
        );
    }

    /** 前のダイヤの列車を、新しいダイヤで対象外にする・戻す。前のダイヤに無い列車を足すと 422 */
    @Patch('/:id/dismissed-trips')
    @RBAC(Role.EDITOR, Role.MANAGER)
    @HttpCode(HttpStatus.NO_CONTENT)
    async patchDismissedTrips(
        @Param() param: CalendarIdParam,
        @Body() body: UpdateDismissedTripsDto,
    ): Promise<void> {
        await this.revisionDismissedTripsV3Service.update(param.id, body);
    }
}

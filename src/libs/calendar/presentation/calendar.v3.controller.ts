import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../../../core/modules/auth/auth.guard.js';
import { CACHE_CONTROL } from '../../../core/modules/cache-control/cache-control.constants.js';
import { CacheControl } from '../../../core/modules/cache-control/cache-control.decorator.js';
import { RBACGuard } from '../../../core/modules/rbac/rbac.guard.js';
import { CalendarV3Service } from '../usecase/calendar.v3.service.js';
import { ActiveCalendarDto } from '../usecase/dtos/active-calendar.dto.js';
import { CalendarDetailsDto } from '../usecase/dtos/calendar-details.dto.js';
import { CalendarIdParam } from '../usecase/params/calendar-id.param.js';
import { DateParam } from '../usecase/params/date.param.js';
import { DateQuery } from '../usecase/params/date.query.js';

@Controller()
@UseGuards(AuthGuard, RBACGuard)
export class CalendarV3Controller {
    constructor(private readonly calendarV3Service: CalendarV3Service) {}

    /** `fields` で返す列を選べる（docs/adr/0010-v3-include-and-fields.md） */
    @Get('/')
    @CacheControl(CACHE_CONTROL.MASTER)
    async findMany(
        @Query('serviceName') serviceName?: string,
        @Query('include') include?: unknown,
        @Query('fields') fields?: unknown,
    ): Promise<CalendarDetailsDto[] | Record<string, unknown>[]> {
        const result = await this.calendarV3Service.findMany({
            serviceName,
            include,
            fields,
        });

        return result;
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

    /** `fields` で返す列を選べる（docs/adr/0010-v3-include-and-fields.md） */
    @Get('/:id')
    @CacheControl(CACHE_CONTROL.MASTER)
    async findOne(
        @Param() param: CalendarIdParam,
        @Query('include') include?: unknown,
        @Query('fields') fields?: unknown,
    ): Promise<CalendarDetailsDto | Record<string, unknown> | null> {
        const result = await this.calendarV3Service.findOne({
            id: param.id,
            include,
            fields,
        });

        return result;
    }
}

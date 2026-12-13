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
    UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../../../core/modules/auth/auth.guard.js';
import { CACHE_CONTROL } from '../../../core/modules/cache-control/cache-control.constants.js';
import { CacheControl } from '../../../core/modules/cache-control/cache-control.decorator.js';
import { RBAC } from '../../../core/modules/rbac/rbac.decorator.js';
import { RBACGuard } from '../../../core/modules/rbac/rbac.guard.js';
import { Role } from '../../../core/modules/rbac/role.enum.js';
import { OperationDetailsDto } from '../../operation/usecase/dtos/operation-details.dto.js';
import { AddOperationsDto } from '../usecase/dtos/add-operations.dto.js';
import { CreateSpecialTimetableDto } from '../usecase/dtos/create-special-timetable.dto.js';
import { ReplacedTripsDto } from '../usecase/dtos/replaced-trips.dto.js';
import { SpecialTimetableDetailsDto } from '../usecase/dtos/special-timetable-details.dto.js';
import { UpdateSpecialTimetableDto } from '../usecase/dtos/update-special-timetable.dto.js';
import { SpecialTimetableFindManyParam } from '../usecase/params/special-timetable-find-many.param.js';
import { SpecialTimetableOperationIdParam } from '../usecase/params/special-timetable-operation-id.param.js';
import { SpecialTimetableIdParam } from '../usecase/params/special-timetable-id.param.js';
import { SpecialTimetableV3Service } from '../usecase/special-timetable.v3.service.js';

@Controller()
@UseGuards(AuthGuard, RBACGuard)
export class SpecialTimetableV3Controller {
    constructor(
        private readonly specialTimetableV3Service: SpecialTimetableV3Service,
    ) {}

    @Get('/')
    @CacheControl(CACHE_CONTROL.TIMETABLE)
    async findMany(
        @Query() query: SpecialTimetableFindManyParam,
    ): Promise<SpecialTimetableDetailsDto[]> {
        return this.specialTimetableV3Service.findMany({
            parentCalendarId: query.parentCalendarId,
        });
    }

    @Get('/:id')
    @CacheControl(CACHE_CONTROL.TIMETABLE)
    async findOne(
        @Param() param: SpecialTimetableIdParam,
    ): Promise<SpecialTimetableDetailsDto> {
        return this.specialTimetableV3Service.findOneById(param.id);
    }

    @Post()
    @RBAC(Role.EDITOR, Role.MANAGER)
    async post(
        @Body() body: CreateSpecialTimetableDto,
    ): Promise<SpecialTimetableDetailsDto> {
        return this.specialTimetableV3Service.create(body);
    }

    @Patch('/:id')
    @RBAC(Role.EDITOR, Role.MANAGER)
    async patch(
        @Param() param: SpecialTimetableIdParam,
        @Body() body: UpdateSpecialTimetableDto,
    ): Promise<SpecialTimetableDetailsDto> {
        return this.specialTimetableV3Service.update(param.id, body);
    }

    @Delete('/:id')
    @RBAC(Role.EDITOR, Role.MANAGER)
    @HttpCode(HttpStatus.NO_CONTENT)
    async delete(@Param() param: SpecialTimetableIdParam): Promise<void> {
        await this.specialTimetableV3Service.deleteOneById(param.id);
    }

    @Put('/:id/replaced-trips')
    @RBAC(Role.EDITOR, Role.MANAGER)
    @HttpCode(HttpStatus.OK)
    async putReplacedTrips(
        @Param() param: SpecialTimetableIdParam,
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
        @Param() param: SpecialTimetableIdParam,
        @Body() body: AddOperationsDto,
    ): Promise<OperationDetailsDto[]> {
        return this.specialTimetableV3Service.addOperations(
            param.id,
            body.operationNumbers,
        );
    }

    @Post('/:id/operations/copy-from-parent')
    @RBAC(Role.EDITOR, Role.MANAGER)
    async postCopyFromParent(
        @Param() param: SpecialTimetableIdParam,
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
        await this.specialTimetableV3Service.removeOperation(
            param.id,
            param.operationId,
        );
    }
}

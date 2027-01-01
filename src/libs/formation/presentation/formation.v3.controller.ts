import {
    Body,
    Controller,
    Get,
    Param,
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
import { FormationDetailsDto } from '../usecase/dtos/formation-details.dto.js';
import { ReplaceFormationModificationsDto } from '../usecase/dtos/replace-formation-modifications.dto.js';
import { FormationV3Service } from '../usecase/formation.v3.service.js';
import { DateParam } from '../usecase/params/date.param.js';
import { FormationFindManyBySpecificPeriodParam } from '../usecase/params/formation-find-many-by-specific-period.param.js';
import { FormationIdParam } from '../usecase/params/formation-id.param.js';
import { FormationNumberParam } from '../usecase/params/formation-number.param.js';

@Controller()
@UseGuards(AuthGuard, RBACGuard)
export class FormationV3Controller {
    constructor(private readonly formationV3Service: FormationV3Service) {}

    /**
     * 全期間の編成の行を返す（引退した編成も含む）。
     * `include`・`fields` は期間の取得と同じ（docs/adr/0010-v3-include-and-fields.md）。
     * 件数に上限が無いので、`include` を省くと関連を結合しない。
     */
    @Get()
    @CacheControl(CACHE_CONTROL.MASTER)
    async findMany(
        @Query('include') include?: unknown,
        @Query('fields') fields?: unknown,
    ): Promise<Record<string, unknown>[]> {
        return this.formationV3Service.findMany({ include, fields });
    }

    /** `include`・`fields` で返す関連・列を選べる（docs/adr/0010-v3-include-and-fields.md） */
    @Get('/as/of/:date')
    @CacheControl(CACHE_CONTROL.MASTER)
    async findManyBySpecificDate(
        @Param() param: DateParam,
        @Query('include') include?: unknown,
        @Query('fields') fields?: unknown,
    ): Promise<FormationDetailsDto[] | Record<string, unknown>[]> {
        const result = await this.formationV3Service.findManyBySpecificDate({
            date: param.date,
            include,
            fields,
        });

        return result;
    }

    /** `include`・`fields` で返す関連・列を選べる（docs/adr/0010-v3-include-and-fields.md） */
    @Get('/from/:startDate/to/:endDate')
    @CacheControl(CACHE_CONTROL.MASTER)
    async findManyBySpecificPeriod(
        @Param() params: FormationFindManyBySpecificPeriodParam,
        @Query('include') include?: unknown,
        @Query('fields') fields?: unknown,
    ): Promise<FormationDetailsDto[] | Record<string, unknown>[]> {
        const result = await this.formationV3Service.findManyBySpecificPeriod({
            ...params,
            include,
            fields,
        });

        return result;
    }

    /**
     * 編成番号ごとに全期間の編成の行を返す（期間の上限は無い）。
     * `include`・`fields` は期間の取得と同じ（docs/adr/0010-v3-include-and-fields.md）
     */
    @Get('/number/:formationNumber')
    @CacheControl(CACHE_CONTROL.MASTER)
    async findManyByFormationNumber(
        @Param() params: FormationNumberParam,
        @Query('include') include?: unknown,
        @Query('fields') fields?: unknown,
    ): Promise<FormationDetailsDto[] | Record<string, unknown>[]> {
        const result = await this.formationV3Service.findManyByFormationNumber({
            formationNumber: params.formationNumber,
            include,
            fields,
        });

        return result;
    }

    /**
     * 編成の行の車両の改造の記録を、渡した内容で全部置き換える（MANAGER だけ・docs/adr/0020-vehicle-modifications.md）。
     * 置き換えたあとの行を `include=vehicleFormations.vehicle.modifications` と同じ形で返す。
     */
    @Put('/:formationId/modifications')
    @RBAC(Role.MANAGER)
    async replaceModifications(
        @Param() param: FormationIdParam,
        @Body() body: ReplaceFormationModificationsDto,
    ): Promise<Record<string, unknown>> {
        return this.formationV3Service.replaceModifications({
            formationId: param.formationId,
            records: body.records,
        });
    }
}

import { Injectable, NotFoundException } from '@nestjs/common';
import { UnexpectedError } from '../../../core/classes/unexpected-error.js';
import { parseSelection } from '../../../core/utils/selection/parse-selection.js';
import { FormationModifications } from '../domain/formation-modifications.domain.js';
import { FormationModificationsCommand } from '../infrastructure/commands/formation-modifications.command.js';
import { FormationQuery } from '../infrastructure/queries/formation.query.js';
import { FormationDetailsDto } from './dtos/formation-details.dto.js';
import { ReplaceFormationModificationsDto } from './dtos/replace-formation-modifications.dto.js';
import {
    FORMATIONS_AS_OF_SELECTION_TREE,
    FORMATIONS_BY_PERIOD_SELECTION_TREE,
} from './formation-selection.js';
import { FormationFindManyBySpecificPeriodParam } from './params/formation-find-many-by-specific-period.param.js';

@Injectable()
export class FormationV3Service {
    constructor(
        private readonly formationQuery: FormationQuery,
        private readonly formationModificationsCommand: FormationModificationsCommand,
    ) {}

    /** 全期間の編成の行。`include` を省いたら空の指定と同じに扱い、関連を結合しない */
    async findMany(params: {
        include?: unknown;
        fields?: unknown;
    }): Promise<Record<string, unknown>[]> {
        const { include = '', fields } = params;
        const selection = parseSelection(
            { include, fields },
            FORMATIONS_BY_PERIOD_SELECTION_TREE,
        );
        if (!selection) {
            throw new UnexpectedError('include の解釈に失敗しました');
        }
        return this.formationQuery.findManyWithSelection(selection);
    }

    /** `include`・`fields` があれば選んだ関連・列だけを返す（docs/adr/0010-v3-include-and-fields.md） */
    async findManyBySpecificDate(params: {
        date: string;
        include?: unknown;
        fields?: unknown;
    }): Promise<FormationDetailsDto[] | Record<string, unknown>[]> {
        const { date, include, fields } = params;
        const selection = parseSelection(
            { include, fields },
            FORMATIONS_AS_OF_SELECTION_TREE,
        );
        if (!selection) {
            return this.formationQuery.findManyBySpecificDate({ date });
        }
        return this.formationQuery.findManyBySpecificDateWithSelection(
            { date },
            selection,
        );
    }

    /** `include`・`fields` があれば選んだ関連・列だけを返す（docs/adr/0010-v3-include-and-fields.md） */
    async findManyBySpecificPeriod(
        params: FormationFindManyBySpecificPeriodParam & {
            include?: unknown;
            fields?: unknown;
        },
    ): Promise<FormationDetailsDto[] | Record<string, unknown>[]> {
        const { startDate, endDate, include, fields } = params;
        const selection = parseSelection(
            { include, fields },
            FORMATIONS_BY_PERIOD_SELECTION_TREE,
        );
        if (!selection) {
            return this.formationQuery.findManyBySpecificPeriod({
                startDate,
                endDate,
            });
        }
        return this.formationQuery.findManyBySpecificPeriodWithSelection(
            { startDate, endDate },
            selection,
        );
    }

    /** 編成番号の全期間の行。選べる範囲は期間の取得と同じ（docs/adr/0010-v3-include-and-fields.md） */
    async findManyByFormationNumber(params: {
        formationNumber: string;
        include?: unknown;
        fields?: unknown;
    }): Promise<FormationDetailsDto[] | Record<string, unknown>[]> {
        const { formationNumber, include, fields } = params;
        const selection = parseSelection(
            { include, fields },
            FORMATIONS_BY_PERIOD_SELECTION_TREE,
        );
        if (!selection) {
            return this.formationQuery.findManyByFormationNumber({
                formationNumber,
            });
        }
        return this.formationQuery.findManyByFormationNumberWithSelection(
            { formationNumber },
            selection,
        );
    }

    /**
     * 編成の行の車両の改造の記録を、渡した内容で置き換える（docs/adr/0020-vehicle-modifications.md）。
     * 行に無い車両の記録は UseCaseError（422）。置き換えたあとの行を読み直して返す。
     */
    async replaceModifications(params: {
        formationId: string;
        records: ReplaceFormationModificationsDto['records'];
    }): Promise<Record<string, unknown>> {
        const { formationId, records } = params;

        const row = await this.formationQuery.findOneById({
            id: formationId,
            include: 'vehicleFormations',
        });
        if (!row) {
            throw new NotFoundException('編成の行が見つかりません');
        }

        const domain = FormationModifications.create({
            formationId,
            vehicleIds: (row.vehicleFormations ?? []).map((v) => v.vehicleId),
            records: records.map((record) => ({
                vehicleId: record.vehicleId,
                modifiedOn: record.modifiedOn ?? null,
                kind: record.kind,
                value: record.value ?? null,
                description: record.description ?? null,
            })),
        });
        await this.formationModificationsCommand.replace(domain);

        const selection = parseSelection(
            { include: 'vehicleFormations.vehicle.modifications' },
            FORMATIONS_AS_OF_SELECTION_TREE,
        );
        if (!selection) {
            throw new UnexpectedError('include の解釈に失敗しました');
        }
        const result = await this.formationQuery.findOneByIdWithSelection(
            { id: formationId },
            selection,
        );
        if (!result) {
            throw new NotFoundException('編成の行が見つかりません');
        }
        return result;
    }
}

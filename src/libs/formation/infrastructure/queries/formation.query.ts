import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import dayjs from 'dayjs';
import { Repository, SelectQueryBuilder } from 'typeorm';
import {
    parseSelection,
    type Selection,
} from '../../../../core/utils/selection/parse-selection.js';
import { selectColumns } from '../../../../core/utils/selection/select-columns.js';
import { serializeSelection } from '../../../../core/utils/selection/serialize-selection.js';
import { FormationDetailsDto } from '../../usecase/dtos/formation-details.dto.js';
import {
    FORMATIONS_AS_OF_SELECTION_TREE,
    FORMATIONS_BY_PERIOD_SELECTION_TREE,
} from '../../usecase/formation-selection.js';
import {
    FormationDtoBuilder,
    FormationsDtoBuilder,
} from '../builders/formation.dto.builder.js';
import { FormationModel } from '../models/formation.model.js';

@Injectable()
export class FormationQuery {
    constructor(
        @InjectRepository(FormationModel)
        private readonly formationRepository: Repository<FormationModel>,
    ) {}

    async findManyBySpecificDate(params: {
        date: string;
    }): Promise<FormationDetailsDto[]> {
        const { date } = params;

        const qb = this.formationRepository
            .createQueryBuilder('formation')
            .select('formation')
            .leftJoinAndSelect(
                'formation.vehicleFormations',
                'vehicleFormations',
            )
            .leftJoinAndSelect('vehicleFormations.vehicle', 'vehicle');
        this.#whereActiveOn(qb, date);
        this.#orderByVehicleTypeAndNumber(qb);
        const models = await qb.getMany();

        return FormationsDtoBuilder.buildFromModel(models);
    }

    async findManyBySpecificPeriod(params: {
        startDate: string;
        endDate: string;
    }): Promise<FormationDetailsDto[]> {
        const { startDate, endDate } = params;

        const qb = this.formationRepository
            .createQueryBuilder('formation')
            .select('formation')
            .leftJoinAndSelect('formation.agency', 'agency');
        this.#whereActiveBetween(qb, startDate, endDate);
        this.#orderByVehicleTypeAndNumber(qb);
        const result = await qb.getMany();

        return FormationsDtoBuilder.buildFromModel(result);
    }

    /**
     * `findManyBySpecificDate` と同じ条件・並びで、`include`・`fields` で選んだ関連・列だけを返す
     * （docs/adr/0010-v3-include-and-fields.md）。
     */
    async findManyBySpecificDateWithSelection(
        params: { date: string },
        selection: Selection,
    ): Promise<Record<string, unknown>[]> {
        const { date } = params;
        const tree = FORMATIONS_AS_OF_SELECTION_TREE;

        const qb = this.formationRepository
            .createQueryBuilder('formation')
            .select(selectColumns('formation', tree, selection));
        this.#whereActiveOn(qb, date);
        this.#orderByVehicleTypeAndNumber(qb);
        this.#joinVehicleFormations(qb, selection);

        const models = await qb.getMany();
        return models.map((model) =>
            serializeSelection(model, tree, selection),
        );
    }

    /**
     * `findManyBySpecificPeriod` と同じ条件・並びで、`include`・`fields` で選んだ関連・列だけを返す
     * （docs/adr/0010-v3-include-and-fields.md）。
     */
    async findManyBySpecificPeriodWithSelection(
        params: { startDate: string; endDate: string },
        selection: Selection,
    ): Promise<Record<string, unknown>[]> {
        const { startDate, endDate } = params;
        const tree = FORMATIONS_BY_PERIOD_SELECTION_TREE;

        const qb = this.formationRepository
            .createQueryBuilder('formation')
            .select(selectColumns('formation', tree, selection));
        this.#whereActiveBetween(qb, startDate, endDate);
        this.#orderByVehicleTypeAndNumber(qb);
        if (selection.paths.has('agency')) {
            qb.leftJoin('formation.agency', 'agency').addSelect(
                selectColumns('agency', tree.relations.agency, selection),
            );
        }
        this.#joinVehicleFormations(qb, selection);

        const models = await qb.getMany();
        return models.map((model) =>
            serializeSelection(model, tree, selection),
        );
    }

    /**
     * 全期間の行を `findManyBySpecificPeriod` と同じ並びで、`include`・`fields` で選んだ関連・列だけ返す
     * （期間の取得と同じ木。docs/adr/0010-v3-include-and-fields.md）。同じ編成番号の行は id で安定させる。
     */
    async findManyWithSelection(
        selection: Selection,
    ): Promise<Record<string, unknown>[]> {
        const tree = FORMATIONS_BY_PERIOD_SELECTION_TREE;

        const qb = this.formationRepository
            .createQueryBuilder('formation')
            .select(selectColumns('formation', tree, selection));
        this.#orderByVehicleTypeAndNumber(qb).addOrderBy('formation.id', 'ASC');
        if (selection.paths.has('agency')) {
            qb.leftJoin('formation.agency', 'agency').addSelect(
                selectColumns('agency', tree.relations.agency, selection),
            );
        }
        this.#joinVehicleFormations(qb, selection);

        const models = await qb.getMany();
        return models.map((model) =>
            serializeSelection(model, tree, selection),
        );
    }

    /** 編成番号の全期間の行を、始まりの日の古い順（空が先）に返す */
    async findManyByFormationNumber(params: {
        formationNumber: string;
    }): Promise<FormationDetailsDto[]> {
        const qb = this.formationRepository
            .createQueryBuilder('formation')
            .select('formation')
            .leftJoinAndSelect('formation.agency', 'agency');
        this.#whereFormationNumber(qb, params.formationNumber);
        this.#orderByStartDate(qb);
        const result = await qb.getMany();

        return FormationsDtoBuilder.buildFromModel(result);
    }

    /**
     * `findManyByFormationNumber` と同じ条件・並びで、`include`・`fields` で選んだ関連・列だけを返す
     * （期間の取得と同じ木。docs/adr/0010-v3-include-and-fields.md）。
     */
    async findManyByFormationNumberWithSelection(
        params: { formationNumber: string },
        selection: Selection,
    ): Promise<Record<string, unknown>[]> {
        const tree = FORMATIONS_BY_PERIOD_SELECTION_TREE;

        const qb = this.formationRepository
            .createQueryBuilder('formation')
            .select(selectColumns('formation', tree, selection));
        this.#whereFormationNumber(qb, params.formationNumber);
        this.#orderByStartDate(qb);
        if (selection.paths.has('agency')) {
            qb.leftJoin('formation.agency', 'agency').addSelect(
                selectColumns('agency', tree.relations.agency, selection),
            );
        }
        this.#joinVehicleFormations(qb, selection);

        const models = await qb.getMany();
        return models.map((model) =>
            serializeSelection(model, tree, selection),
        );
    }

    /**
     * id で編成の 1 行を返す。無ければ null。
     * `include` で選んだ関連（号車・車両・改造の記録）だけを結合し、応答は全部入りの形（FormationDetailsDto）。
     * 改造の記録は `modified_on` の古い順（NULL が先）。
     */
    async findOneById(params: {
        id: string;
        include?: unknown;
    }): Promise<FormationDetailsDto | null> {
        const tree = FORMATIONS_AS_OF_SELECTION_TREE;
        const selection = parseSelection({ include: params.include }, tree);

        const qb = this.formationRepository.createQueryBuilder('formation');
        if (selection) {
            qb.select(selectColumns('formation', tree, selection));
        } else {
            qb.select('formation');
        }
        qb.where('formation.id = :id', { id: params.id });
        if (selection) {
            this.#joinVehicleFormations(qb, selection);
        }

        const model = await qb.getOne();
        if (!model) {
            return null;
        }
        return FormationDtoBuilder.buildFromModel(model);
    }

    /**
     * `findOneById` と同じ行を、`findManyByFormationNumberWithSelection` と同じ形（null の項目は省く）で返す。
     * 無ければ null。改造の記録は `modified_on` の古い順（NULL が先）。
     */
    async findOneByIdWithSelection(
        params: { id: string },
        selection: Selection,
    ): Promise<Record<string, unknown> | null> {
        const tree = FORMATIONS_AS_OF_SELECTION_TREE;

        const qb = this.formationRepository
            .createQueryBuilder('formation')
            .select(selectColumns('formation', tree, selection))
            .where('formation.id = :id', { id: params.id });
        this.#joinVehicleFormations(qb, selection);

        const model = await qb.getOne();
        if (!model) {
            return null;
        }
        return serializeSelection(model, tree, selection);
    }

    async findOneByAgencyIdAndFormationNumberAndDate(params: {
        agencyId: string;
        formationNumber: string;
        date: string;
    }): Promise<FormationDetailsDto | null> {
        const { agencyId, formationNumber, date } = params;

        const qb = this.formationRepository
            .createQueryBuilder('formation')
            .select('formation')
            .where('formation.agency_id = :agencyId', { agencyId })
            .andWhere('formation.formation_number = :formationNumber', {
                formationNumber,
            });
        this.#whereActiveOn(qb, date);
        const model = await qb.getOne();

        if (!model) {
            return null;
        }

        return FormationDtoBuilder.buildFromModel(model);
    }

    async findOneByAgencyIdAndVehicleNumberAndDate(params: {
        agencyId: string;
        vehicleNumber: string;
        date: string;
    }): Promise<FormationDetailsDto | null> {
        const { agencyId, vehicleNumber, date } = params;

        const qb = this.formationRepository
            .createQueryBuilder('formation')
            .select('formation')
            .leftJoin('formation.vehicleFormations', 'vehicleFormation')
            .leftJoin('vehicleFormation.vehicle', 'vehicle')
            .where('formation.agency_id = :agencyId', { agencyId })
            .andWhere('vehicle.vehicle_number = :vehicleNumber', {
                vehicleNumber,
            });
        this.#whereActiveOn(qb, date);
        const model = await qb.getOne();

        if (!model) {
            return null;
        }

        return FormationDtoBuilder.buildFromModel(model);
    }

    /**
     * `include` で選ばれた号車・車両・改造の記録だけを結合する。
     * 改造の記録は `modified_on` の古い順（NULL が先）に並べる（docs/adr/0020-vehicle-modifications.md）。
     */
    #joinVehicleFormations(
        qb: SelectQueryBuilder<FormationModel>,
        selection: Selection,
    ): void {
        const { vehicleFormations } = FORMATIONS_AS_OF_SELECTION_TREE.relations;
        if (selection.paths.has('vehicleFormations')) {
            qb.leftJoin(
                'formation.vehicleFormations',
                'vehicleFormations',
            ).addSelect(
                selectColumns(
                    'vehicleFormations',
                    vehicleFormations,
                    selection,
                ),
            );
        }
        if (selection.paths.has('vehicleFormations.vehicle')) {
            qb.leftJoin('vehicleFormations.vehicle', 'vehicle').addSelect(
                selectColumns(
                    'vehicle',
                    vehicleFormations.relations.vehicle,
                    selection,
                ),
            );
        }
        if (selection.paths.has('vehicleFormations.vehicle.modifications')) {
            qb.leftJoin('vehicle.modifications', 'modifications')
                .addSelect(
                    selectColumns(
                        'modifications',
                        vehicleFormations.relations.vehicle.relations
                            .modifications,
                        selection,
                    ),
                )
                .addOrderBy('modifications.modified_on', 'ASC', 'NULLS FIRST');
        }
    }

    /**
     * 指定日に在籍している編成だけに絞る（開始日・終了日が未設定なら無期限として扱う）。
     * 常に `andWhere` で足す。先頭で呼んでも `where` と同じ SQL になる（formation.query.sql.spec.ts）。
     */
    #whereActiveOn(
        qb: SelectQueryBuilder<FormationModel>,
        date: string,
    ): SelectQueryBuilder<FormationModel> {
        return qb
            .andWhere(
                '(formation.start_date <= :date OR formation.start_date IS NULL)',
                { date },
            )
            .andWhere(
                '(formation.end_date >= :date OR formation.end_date IS NULL)',
                { date },
            );
    }

    /**
     * 期間（両端を含む）のどこかで在籍している編成だけに絞る。日付は `YYYY-MM-DD` に整形して渡す。
     * 常に `andWhere` で足す（`#whereActiveOn` と同じ）。
     */
    #whereActiveBetween(
        qb: SelectQueryBuilder<FormationModel>,
        startDate: string,
        endDate: string,
    ): SelectQueryBuilder<FormationModel> {
        const format = 'YYYY-MM-DD';
        const startDateInstance = dayjs(startDate, format);
        const endDateInstance = dayjs(endDate, format);

        return qb
            .andWhere(
                '(formation.start_date <= :endDate OR formation.start_date IS NULL)',
                { endDate: endDateInstance.format(format) },
            )
            .andWhere(
                '(formation.end_date >= :startDate OR formation.end_date IS NULL)',
                { startDate: startDateInstance.format(format) },
            );
    }

    #whereFormationNumber(
        qb: SelectQueryBuilder<FormationModel>,
        formationNumber: string,
    ): SelectQueryBuilder<FormationModel> {
        return qb.andWhere('formation.formation_number = :formationNumber', {
            formationNumber,
        });
    }

    /** 始まりの日の古い順（空が先）。同じ日は id で安定させる */
    #orderByStartDate(
        qb: SelectQueryBuilder<FormationModel>,
    ): SelectQueryBuilder<FormationModel> {
        return qb
            .orderBy('formation.start_date', 'ASC', 'NULLS FIRST')
            .addOrderBy('formation.id', 'ASC');
    }

    /**
     * 系式（vehicle_type）→編成番号の数値順に並べる。
     * orderBy 不在だと返却順が非決定的で、クライアント側の会社内並び順（東急・相鉄の一部）が崩れるため、
     * 一覧系の取得はすべてこの並びで安定化する。`orderBy` で始めるので、先に並びを指定していない前提。
     */
    #orderByVehicleTypeAndNumber(
        qb: SelectQueryBuilder<FormationModel>,
    ): SelectQueryBuilder<FormationModel> {
        return qb
            .orderBy(
                "to_number(formation.vehicle_type, '9999999999999999')",
                'ASC',
            )
            .addOrderBy(
                "to_number(formation.formation_number, '9999999999999999')",
                'ASC',
            );
    }
}

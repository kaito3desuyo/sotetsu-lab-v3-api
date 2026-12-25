import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Selection } from '../../../../core/utils/selection/parse-selection.js';
import { selectColumns } from '../../../../core/utils/selection/select-columns.js';
import { serializeSelection } from '../../../../core/utils/selection/serialize-selection.js';
import {
    EntityManager,
    FindManyOptions,
    Repository,
    SelectQueryBuilder,
} from 'typeorm';
import { TripBlockDetailsDto } from '../../usecase/dtos/trip-block-details.dto.js';
import { TRIP_BLOCK_SELECTION_TREE } from '../../usecase/trip-block-selection.js';
import {
    TripBlockDtoBuilder,
    TripBlocksDtoBuilder,
} from '../builders/trip-block.dto.builder.js';
import { TripBlockModel } from '../models/trip-block.model.js';

@Injectable()
export class TripBlockQuery {
    constructor(
        @InjectRepository(TripBlockModel)
        private readonly tripBlockRepository: Repository<TripBlockModel>,
    ) {}

    async findMany(
        options?: FindManyOptions<TripBlockModel>,
    ): Promise<TripBlockDetailsDto[]> {
        const models = await this.tripBlockRepository.find(options);
        return TripBlocksDtoBuilder.buildFromModel(models);
    }

    // async findOne(): Promise<TripBlockDetailsDto> {
    //     const model = await this.tripBlockRepository.findOne();
    //     return TripBlockDtoBuilder.buildFromModel(model);
    // }

    // =========================================================================

    /** 書き込みのトランザクションの中で読むときは manager を渡す（接続は 1 本なので、外の接続を待つと詰まる） */
    #repository(manager?: EntityManager): Repository<TripBlockModel> {
        return manager
            ? manager.getRepository(TripBlockModel)
            : this.tripBlockRepository;
    }

    async findOneTripBlockByTripBlockId(
        tripBlockId: string,
        manager?: EntityManager,
    ): Promise<TripBlockDetailsDto | null> {
        const model = await this.#repository(manager)
            .createQueryBuilder('tripBlock')
            .select('tripBlock')
            .leftJoinAndSelect('tripBlock.trips', 'trips')
            .leftJoinAndSelect('trips.times', 'times')
            .leftJoinAndSelect('trips.tripOperationLists', 'tripOperationLists')
            .where('tripBlock.id = :tripBlockId', { tripBlockId })
            .getOne();
        if (!model) return null;
        return TripBlockDtoBuilder.buildFromModel(model);
    }

    async findOneTripBlockByTripId(
        tripId: string,
        manager?: EntityManager,
    ): Promise<TripBlockDetailsDto | null> {
        const model = await this.#repository(manager)
            .createQueryBuilder('tripBlock')
            .select('tripBlock')
            // 読み込む側の trips で絞ると block の列車がこの 1 本だけになるので、別名で絞る
            .innerJoin(
                'tripBlock.trips',
                'filterTrip',
                'filterTrip.id = :tripId',
                {
                    tripId,
                },
            )
            .leftJoinAndSelect('tripBlock.trips', 'trips')
            .leftJoinAndSelect('trips.times', 'times')
            .leftJoinAndSelect('trips.tripOperationLists', 'tripOperationLists')
            .getOne();
        if (!model) return null;
        return TripBlockDtoBuilder.buildFromModel(model);
    }

    async findManyByFilter(params: {
        calendarIds: string[];
        tripDirection: number;
    }): Promise<TripBlockDetailsDto[]> {
        const { calendarIds, tripDirection } = params;
        const models = await this.tripBlockRepository
            .createQueryBuilder('tripBlock')
            .select('tripBlock')
            .innerJoin(
                'tripBlock.trips',
                'filterTrip',
                'filterTrip.calendarId IN (:...calendarIds) AND filterTrip.tripDirection = :tripDirection',
                { calendarIds, tripDirection },
            )
            // 束ねた先のダイヤの列車だけを返す（同じ block にある別ダイヤの列車は返さない）
            .leftJoinAndSelect(
                'tripBlock.trips',
                'trips',
                'trips.calendarId IN (:...calendarIds)',
                { calendarIds },
            )
            .leftJoinAndSelect('trips.times', 'times')
            .leftJoinAndSelect('trips.tripOperationLists', 'tripOperationLists')
            .leftJoinAndSelect('tripOperationLists.operation', 'operation')
            .leftJoinAndSelect('trips.tripClass', 'tripClass')
            .orderBy('times.departureDays', 'ASC', 'NULLS LAST')
            .addOrderBy('times.departureTime', 'ASC', 'NULLS LAST')
            .getMany();
        return TripBlocksDtoBuilder.buildFromModel(models);
    }

    /**
     * `findManyByFilter` と同じ条件で、`include`・`fields` で選んだ関連・列だけを返す
     * （docs/adr/0010-v3-include-and-fields.md）。選ばれない関連は結合しない。
     * 関連を組み立てるため、結合した資源の主キーは常に選ぶ（応答には指定したときだけ出す）。
     */
    async findManyByFilterWithSelection(
        params: { calendarIds: string[]; tripDirection: number },
        selection: Selection,
    ): Promise<Record<string, unknown>[]> {
        const { calendarIds, tripDirection } = params;
        const tree = TRIP_BLOCK_SELECTION_TREE;

        const qb = this.tripBlockRepository
            .createQueryBuilder('tripBlock')
            .select(selectColumns('tripBlock', tree, selection))
            .innerJoin(
                'tripBlock.trips',
                'filterTrip',
                'filterTrip.calendarId IN (:...calendarIds) AND filterTrip.tripDirection = :tripDirection',
                { calendarIds, tripDirection },
            )
            .leftJoin(
                'tripBlock.trips',
                'trips',
                'trips.calendarId IN (:...calendarIds)',
                { calendarIds },
            )
            .addSelect(selectColumns('trips', tree.relations.trips, selection));
        this.#joinTripRelations(qb, selection);

        const models = await qb.getMany();
        return models.map((model) =>
            serializeSelection(model, tree, selection),
        );
    }

    async findOneById(
        params: {
            id: string;
        },
        manager?: EntityManager,
    ): Promise<TripBlockDetailsDto | null> {
        const { id } = params;
        const model = await this.#repository(manager)
            .createQueryBuilder('tripBlock')
            .select('tripBlock')
            .leftJoinAndSelect('tripBlock.trips', 'trips')
            .leftJoinAndSelect('trips.times', 'times')
            .leftJoinAndSelect('trips.tripOperationLists', 'tripOperationLists')
            .leftJoinAndSelect('tripOperationLists.operation', 'operation')
            .leftJoinAndSelect('trips.tripClass', 'tripClass')
            .where('tripBlock.id = :id', { id })
            .orderBy('times.departureDays', 'ASC', 'NULLS LAST')
            .addOrderBy('times.departureTime', 'ASC', 'NULLS LAST')
            .getOne();
        if (!model) return null;
        return TripBlockDtoBuilder.buildFromModel(model);
    }

    /**
     * `findOneById` の、`include`・`fields` で選んだ関連・列だけを返す版
     * （docs/adr/0010-v3-include-and-fields.md）。一覧と同じ木を使う。
     */
    async findOneByIdWithSelection(
        params: { id: string },
        selection: Selection,
    ): Promise<Record<string, unknown> | null> {
        const { id } = params;
        const tree = TRIP_BLOCK_SELECTION_TREE;

        const qb = this.tripBlockRepository
            .createQueryBuilder('tripBlock')
            .select(selectColumns('tripBlock', tree, selection))
            .leftJoin('tripBlock.trips', 'trips')
            .addSelect(selectColumns('trips', tree.relations.trips, selection))
            .where('tripBlock.id = :id', { id });
        this.#joinTripRelations(qb, selection);

        const model = await qb.getOne();
        return model ? serializeSelection(model, tree, selection) : null;
    }

    /** 列車の下の関連のうち選ばれたものを結合する。時刻を返すときだけ時刻順に並べる */
    #joinTripRelations(
        qb: SelectQueryBuilder<TripBlockModel>,
        selection: Selection,
    ): void {
        const trips = TRIP_BLOCK_SELECTION_TREE.relations.trips;

        if (selection.paths.has('trips.times')) {
            qb.leftJoin('trips.times', 'times').addSelect(
                selectColumns('times', trips.relations.times, selection),
            );
        }
        if (selection.paths.has('trips.tripOperationLists')) {
            qb.leftJoin(
                'trips.tripOperationLists',
                'tripOperationLists',
            ).addSelect(
                selectColumns(
                    'tripOperationLists',
                    trips.relations.tripOperationLists,
                    selection,
                ),
            );
        }
        if (selection.paths.has('trips.tripOperationLists.operation')) {
            qb.leftJoin('tripOperationLists.operation', 'operation').addSelect(
                selectColumns(
                    'operation',
                    trips.relations.tripOperationLists.relations.operation,
                    selection,
                ),
            );
        }
        if (selection.paths.has('trips.tripClass')) {
            qb.leftJoin('trips.tripClass', 'tripClass').addSelect(
                selectColumns(
                    'tripClass',
                    trips.relations.tripClass,
                    selection,
                ),
            );
        }
        if (selection.paths.has('trips.times')) {
            qb.orderBy('times.departureDays', 'ASC', 'NULLS LAST').addOrderBy(
                'times.departureTime',
                'ASC',
                'NULLS LAST',
            );
        }
    }
}

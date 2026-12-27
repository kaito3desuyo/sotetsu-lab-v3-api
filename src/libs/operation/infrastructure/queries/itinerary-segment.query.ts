import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { TripOperationListModel } from '../../../trip/infrastructure/models/trip-operation-list.model.js';
import { secondsOfServiceDay } from '../../../../core/utils/datetime.js';
import { EntityManager, Repository } from 'typeorm';
import { ItinerarySegment } from '../../domain/itinerary-link-rule.domain.js';

/** PostgreSQL の真偽値は raw では boolean か文字列（'t'・'true'）で返ることがある */
const toBoolean = (value: unknown): boolean =>
    value === true || value === 't' || value === 'true';

/** 行程表の材料（カレンダーの運用の区間すべて）を 1 回の問い合わせで引く */
@Injectable()
export class ItinerarySegmentQuery {
    constructor(
        @InjectRepository(TripOperationListModel)
        private readonly tripOperationListRepository: Repository<TripOperationListModel>,
    ) {}

    /** 書き込みのトランザクションの中で読むときは manager を渡す */
    async findManyByCalendarId(
        params: {
            calendarId: string;
        },
        manager?: EntityManager,
    ): Promise<ItinerarySegment[]> {
        const repository = manager
            ? manager.getRepository(TripOperationListModel)
            : this.tripOperationListRepository;
        const rows = await repository
            .createQueryBuilder('tol')
            .select('tol.id', 'id')
            .addSelect('tol.tripId', 'tripId')
            .addSelect('trip.tripBlockId', 'tripBlockId')
            .addSelect('tol.operationId', 'operationId')
            .addSelect('operation.operationNumber', 'operationNumber')
            .addSelect('tol.startStationId', 'startStationId')
            .addSelect('tol.endStationId', 'endStationId')
            .addSelect('startTime.departureDays', 'departureDays')
            .addSelect('startTime.departureTime', 'departureTime')
            .addSelect('endTime.arrivalDays', 'arrivalDays')
            .addSelect('endTime.arrivalTime', 'arrivalTime')
            .addSelect('tol.nextTripOperationListId', 'nextTripOperationListId')
            .addSelect('trip.depotIn', 'depotIn')
            .addSelect('trip.depotOut', 'depotOut')
            .addSelect('operation.calendarId', 'operationCalendarId')
            .addSelect('trip.calendarId', 'tripCalendarId')
            .addSelect(
                'EXISTS (SELECT 1 FROM calendar_special_settings s WHERE s.calendar_id = trip.calendar_id)',
                'tripCalendarSpecial',
            )
            .innerJoin('tol.trip', 'trip')
            .innerJoin('tol.operation', 'operation')
            .innerJoin('tol.startTime', 'startTime')
            .innerJoin('tol.endTime', 'endTime')
            .where('operation.calendarId = :calendarId', {
                calendarId: params.calendarId,
            })
            .getRawMany();

        return rows.flatMap((r) => {
            const startSeconds = secondsOfServiceDay(
                r.departureDays,
                r.departureTime,
            );
            const endSeconds = secondsOfServiceDay(
                r.arrivalDays,
                r.arrivalTime,
            );
            if (startSeconds === null || endSeconds === null) return [];
            return [
                {
                    id: r.id,
                    tripId: r.tripId,
                    tripBlockId: r.tripBlockId,
                    operationId: r.operationId,
                    operationNumber: r.operationNumber,
                    startStationId: r.startStationId,
                    endStationId: r.endStationId,
                    startSeconds,
                    endSeconds,
                    nextTripOperationListId: r.nextTripOperationListId ?? null,
                    depotIn: !!r.depotIn,
                    depotOut: !!r.depotOut,
                    operationCalendarId: r.operationCalendarId,
                    tripCalendarId: r.tripCalendarId ?? null,
                    tripCalendarSpecial: toBoolean(r.tripCalendarSpecial),
                },
            ];
        });
    }

    /** 渡した区間を「次の運用」に指している区間。ダイヤでは絞らない（「次」の一意索引もダイヤをまたぐ） */
    async findManyLinksTo(
        params: { tripOperationListIds: string[] },
        manager: EntityManager,
    ): Promise<{ id: string; nextTripOperationListId: string }[]> {
        const { tripOperationListIds } = params;
        if (tripOperationListIds.length === 0) return [];
        return manager
            .getRepository(TripOperationListModel)
            .createQueryBuilder('tol')
            .select('tol.id', 'id')
            .addSelect('tol.nextTripOperationListId', 'nextTripOperationListId')
            .where('tol.nextTripOperationListId IN (:...ids)', {
                ids: tripOperationListIds,
            })
            .getRawMany();
    }
}

import { UseCaseError } from '../../../core/classes/custom-error.js';
import type { ETripDirection } from '../../trip/special/enums/trip.enum.js';
import type { CreateTimeDto } from '../../trip/usecase/dtos/create-time.dto.js';
import type { CreateTripOperationListDto } from '../../trip/usecase/dtos/create-trip-operation-list.dto.js';
import type { CreateTripDto } from '../../trip/usecase/dtos/create-trip.dto.js';
import type { TripDetailsDto } from '../../trip/usecase/dtos/trip-details.dto.js';
import type { CreateTripBlockDto } from './dtos/create-trip-block.dto.js';

/**
 * 前のダイヤの列車を、新しいダイヤの 1 つのグループとして入れる書き込み用の形にする。
 * 前の id（列車・グループ・時刻・運用の区間）は 1 つも持ち込まない。
 * 運用は、指定があれば始発から終着までの 1 区間にする。「次の運用」は前のダイヤの区間を指すので写さない
 */
export function buildRevisionCopy(params: {
    trips: readonly TripDetailsDto[];
    calendarId: string;
    /** 前の tripId → 新しい運用。無い・null なら運用なし */
    operationIds: ReadonlyMap<string, string | null>;
}): CreateTripBlockDto {
    const { trips, calendarId, operationIds } = params;
    return {
        id: undefined,
        trips: trips.map((trip): CreateTripDto => {
            const times = [...(trip.times ?? [])]
                .sort((a, b) => a.stopSequence - b.stopSequence)
                .map((time): CreateTimeDto => ({
                    id: undefined,
                    tripId: undefined,
                    stationId: time.stationId,
                    stopId: time.stopId,
                    stopSequence: time.stopSequence,
                    pickupType: time.pickupType,
                    dropoffType: time.dropoffType,
                    arrivalDays: time.arrivalDays,
                    arrivalTime: time.arrivalTime,
                    departureDays: time.departureDays,
                    departureTime: time.departureTime,
                }));

            const operationId = operationIds.get(trip.id) ?? null;
            const tripOperationLists: CreateTripOperationListDto[] = [];
            if (operationId !== null) {
                if (times.length === 0) {
                    throw new UseCaseError(
                        '時刻の無い列車には運用を付けられません',
                        { tripId: trip.id },
                    );
                }
                tripOperationLists.push({
                    id: undefined,
                    tripId: undefined,
                    operationId,
                    startStationId: times[0].stationId,
                    endStationId: times[times.length - 1].stationId,
                    startTimeId: undefined,
                    endTimeId: undefined,
                    nextTripOperationListId: null,
                });
            }

            return {
                id: undefined,
                serviceId: trip.serviceId,
                tripNumber: trip.tripNumber,
                tripClassId: trip.tripClassId,
                tripName: trip.tripName ?? null,
                tripDirection: trip.tripDirection as ETripDirection,
                tripBlockId: undefined,
                depotIn: trip.depotIn,
                depotOut: trip.depotOut,
                calendarId,
                times,
                tripOperationLists,
            };
        }),
    };
}

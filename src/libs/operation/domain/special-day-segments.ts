import type { SpecialDayTripScope } from '../../calendar/domain/special-day.js';
import type { ItinerarySegment } from './itinerary-link-rule.domain.js';

/**
 * 臨時ダイヤ S の日の区間だけに絞る。OperationQuery の #notOtherSpecialTrip（scope あり）と同じ 2 つの条件。
 * - 列車のダイヤが臨時で、運用のダイヤとも S とも違えば外す
 * - 運用のダイヤが S でなく、列車のダイヤが S が運休させる運休日つきのダイヤなら外す
 * operationCalendarId・tripCalendarSpecial が無い区間は、その条件を当てずに残す。
 */
export function filterSegmentsForSpecialDay(
    segments: readonly ItinerarySegment[],
    scope: SpecialDayTripScope,
): ItinerarySegment[] {
    const { specialCalendarId, cancelledCalendarIds } = scope;
    return segments.filter((segment) => {
        const { operationCalendarId, tripCalendarId, tripCalendarSpecial } =
            segment;
        if (
            tripCalendarSpecial === true &&
            operationCalendarId !== undefined &&
            tripCalendarId != null &&
            tripCalendarId !== operationCalendarId &&
            tripCalendarId !== specialCalendarId
        ) {
            return false;
        }
        if (
            operationCalendarId !== undefined &&
            operationCalendarId !== specialCalendarId &&
            tripCalendarId != null &&
            cancelledCalendarIds.includes(tripCalendarId)
        ) {
            return false;
        }
        return true;
    });
}

/**
 * 臨時ダイヤの日でない日（定期だけの日）の区間に絞る。OperationQuery の #notOtherSpecialTrip（scope なし）と同じ条件。
 * - 列車のダイヤが臨時で、運用のダイヤと違えば外す
 * operationCalendarId・tripCalendarSpecial が無い区間は、その条件を当てずに残す。
 */
export function filterSegmentsForRegularDay(
    segments: readonly ItinerarySegment[],
): ItinerarySegment[] {
    return segments.filter((segment) => {
        const { operationCalendarId, tripCalendarId, tripCalendarSpecial } =
            segment;
        return !(
            tripCalendarSpecial === true &&
            operationCalendarId !== undefined &&
            tripCalendarId != null &&
            tripCalendarId !== operationCalendarId
        );
    });
}

/**
 * 区間を読む口は、ほかの臨時の列車を外すとき必ずこの入口を通す（ADR-0032）。
 * 臨時の日なら scope（resolveSpecialDay の tripScope）、定期の日なら null。
 */
export function filterSegmentsForDay(
    segments: readonly ItinerarySegment[],
    scope: SpecialDayTripScope | null,
): ItinerarySegment[] {
    return scope === null
        ? filterSegmentsForRegularDay(segments)
        : filterSegmentsForSpecialDay(segments, scope);
}

/**
 * filterSegmentsForDay を、区間以外の行（運用の列車 tripOperationLists など）にも当てる。
 * 行を区間に写して決まりを当て、残った区間の行だけを元の順で返す。決まりの中身は filterSegmentsForDay にしか無い。
 */
export function filterItemsForDay<T>(
    items: readonly T[],
    scope: SpecialDayTripScope | null,
    toSegment: (item: T) => ItinerarySegment,
): T[] {
    const pairs = items.map((item) => ({ item, segment: toSegment(item) }));
    const kept = new Set(
        filterSegmentsForDay(
            pairs.map((pair) => pair.segment),
            scope,
        ),
    );
    return pairs.filter((pair) => kept.has(pair.segment)).map((p) => p.item);
}

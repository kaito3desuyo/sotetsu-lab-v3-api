import type { SpecialDayTripScope } from '../../calendar/domain/special-day.js';
import type { ItinerarySegment } from './itinerary-link-rule.domain.js';

/**
 * 臨時ダイヤ S の日の区間だけに絞る。OperationQuery の #notOtherSpecialTrip（scope あり）と同じ 2 つの条件。
 * - 列車のダイヤが臨時で、運用のダイヤとも S とも違えば外す
 * - 運用のダイヤが S でなく、列車のダイヤが S が運休させる運休日つきのダイヤなら外す
 * operationCalendarId・tripCalendarSpecial が無い区間は、その条件を当てずに残す。
 *
 * 2 つ目の条件で外した区間（S の写しに置き換えた定期の列車）を「次」に指していた区間は、
 * 写しへ付け替える（retargetToReplacements）。付け替えた区間は写しを作り、元の値は書き換えない。
 */
export function filterSegmentsForSpecialDay(
    segments: readonly ItinerarySegment[],
    scope: SpecialDayTripScope,
): ItinerarySegment[] {
    const { kept, cancelled } = partitionForSpecialDay(segments, scope);
    return retargetToReplacements(kept, cancelled, scope.specialCalendarId);
}

/** S の日に残る区間と、S が運休させたので外れる区間に分ける（ほかの臨時の列車はどちらにも入れない） */
function partitionForSpecialDay(
    segments: readonly ItinerarySegment[],
    scope: SpecialDayTripScope,
): { kept: ItinerarySegment[]; cancelled: ItinerarySegment[] } {
    const { specialCalendarId, cancelledCalendarIds } = scope;
    const kept: ItinerarySegment[] = [];
    const cancelled: ItinerarySegment[] = [];
    for (const segment of segments) {
        const { operationCalendarId, tripCalendarId, tripCalendarSpecial } =
            segment;
        if (
            tripCalendarSpecial === true &&
            operationCalendarId !== undefined &&
            tripCalendarId != null &&
            tripCalendarId !== operationCalendarId &&
            tripCalendarId !== specialCalendarId
        ) {
            continue;
        }
        if (
            operationCalendarId !== undefined &&
            operationCalendarId !== specialCalendarId &&
            tripCalendarId != null &&
            cancelledCalendarIds.includes(tripCalendarId)
        ) {
            cancelled.push(segment);
            continue;
        }
        kept.push(segment);
    }
    return { kept, cancelled };
}

/**
 * 置き換えた定期の区間を「次」に指していた区間を、S の写しの区間へ付け替える。
 * 親の列車と写しを直につなぐ印は無い（ADR-0034。同じ列車番号で入れる）ので、
 * 同じ運番・同じ駅・同じ時刻に出る S の列車の区間を写しとみなす。
 * 写しが 1 つに決まらない、またはすでにほかの区間の「次」なら付け替えない（今までどおり切れる）。
 */
function retargetToReplacements(
    kept: ItinerarySegment[],
    cancelled: readonly ItinerarySegment[],
    specialCalendarId: string,
): ItinerarySegment[] {
    if (cancelled.length === 0) return kept;
    const cancelledById = new Map(cancelled.map((s) => [s.id, s]));
    const taken = new Set(
        kept
            .map((s) => s.nextTripOperationListId)
            .filter((id): id is string => !!id),
    );
    return kept.map((segment) => {
        const target = segment.nextTripOperationListId
            ? cancelledById.get(segment.nextTripOperationListId)
            : undefined;
        if (!target) return segment;
        const copies = kept.filter(
            (s) =>
                s.tripCalendarId === specialCalendarId &&
                s.operationId === target.operationId &&
                s.startStationId === target.startStationId &&
                s.startSeconds === target.startSeconds,
        );
        if (copies.length !== 1 || taken.has(copies[0].id)) return segment;
        taken.add(copies[0].id);
        return { ...segment, nextTripOperationListId: copies[0].id };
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
 * filterSegmentsForDay の絞り込みを、区間以外の行（運用の列車 tripOperationLists など）にも当てる。
 * 行を区間に写して決まりを当て、残った区間の行だけを元の順で返す。決まりの中身は partitionForSpecialDay と
 * filterSegmentsForRegularDay にしか無い。つながりの付け替え（retargetToReplacements）は行には当てない。
 */
export function filterItemsForDay<T>(
    items: readonly T[],
    scope: SpecialDayTripScope | null,
    toSegment: (item: T) => ItinerarySegment,
): T[] {
    const pairs = items.map((item) => ({ item, segment: toSegment(item) }));
    // 行は絞るだけで、つながりの付け替えはしない（付け替えは区間を返す filterSegmentsForDay だけ）
    const segments = pairs.map((pair) => pair.segment);
    const kept = new Set(
        scope === null
            ? filterSegmentsForRegularDay(segments)
            : partitionForSpecialDay(segments, scope).kept,
    );
    return pairs.filter((pair) => kept.has(pair.segment)).map((p) => p.item);
}

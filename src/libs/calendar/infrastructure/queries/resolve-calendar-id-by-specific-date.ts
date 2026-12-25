import {
    CALENDAR_DATE_EXCEPTION_TYPE_ADDED,
    CALENDAR_DATE_EXCEPTION_TYPE_REMOVED,
    CalendarDateExceptionType,
} from '../models/calendar-date.model.js';

export interface CalendarDateCandidate {
    id: string;
    dayOfWeekMatches: boolean;
}

export interface CalendarDateExceptionCandidate {
    calendarId: string;
    exceptionType: CalendarDateExceptionType;
}

/**
 * 「(曜日規則マッチ AND NOT EXISTS type2) OR EXISTS type1」の判定を行い、
 * 該当するカレンダー ID を candidates の順に全部返す。
 */
export function resolveActiveCalendarIds(params: {
    candidates: CalendarDateCandidate[];
    exceptions: CalendarDateExceptionCandidate[];
}): string[] {
    const { candidates, exceptions } = params;

    const addedCalendarIds = new Set(
        exceptions
            .filter(
                (e) => e.exceptionType === CALENDAR_DATE_EXCEPTION_TYPE_ADDED,
            )
            .map((e) => e.calendarId),
    );
    const removedCalendarIds = new Set(
        exceptions
            .filter(
                (e) => e.exceptionType === CALENDAR_DATE_EXCEPTION_TYPE_REMOVED,
            )
            .map((e) => e.calendarId),
    );

    return candidates
        .filter((candidate) => {
            const ruleMatch =
                candidate.dayOfWeekMatches &&
                !removedCalendarIds.has(candidate.id);
            const additionMatch = addedCalendarIds.has(candidate.id);

            return ruleMatch || additionMatch;
        })
        .map((candidate) => candidate.id);
}

/**
 * 該当するカレンダー ID の先頭を返す（先勝ち。既存の qb.getOne() の挙動を踏襲）。
 * exceptions が空の場合は曜日規則のみの従来判定と完全一致する。
 */
export function resolveCalendarIdBySpecificDate(params: {
    candidates: CalendarDateCandidate[];
    exceptions: CalendarDateExceptionCandidate[];
}): string | null {
    return resolveActiveCalendarIds(params)[0] ?? null;
}

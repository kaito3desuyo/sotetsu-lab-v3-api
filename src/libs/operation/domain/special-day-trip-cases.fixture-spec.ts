import type { SpecialDayTripScope } from '../../calendar/domain/special-day.js';

/**
 * 「ほかの臨時の列車を外す」決まりの共通の例（ADR-0032）。
 * 区間の絞り込み（special-day-segments.spec.ts）と一覧の SQL（operation.query.spec.ts）の両方がこれを読む。
 * 片方だけ決まりを変えると、もう片方の spec が落ちる。
 *
 * ダイヤ: P 定期 / S 臨時（親 P・運休させるのは C）/ T ほかの臨時 / C 運休日つき（臨時の設定は持たない）
 */
export const CASE_CALENDARS = {
    /** calendar_special_settings を持つダイヤ */
    special: ['S', 'T'],
} as const;

export const CASE_SCOPE_S: SpecialDayTripScope = {
    specialCalendarId: 'S',
    cancelledCalendarIds: ['C'],
};

export type TripCase = {
    name: string;
    /** 臨時の日なら S の scope、定期の日なら null */
    scope: SpecialDayTripScope | null;
    operationCalendarId: string;
    /** 列車のダイヤ。null は列車にダイヤが無い */
    tripCalendarId: string | null;
    /** 列車が一覧・つながりに残るか */
    kept: boolean;
};

export const TRIP_CASES: TripCase[] = [
    // 定期の日
    {
        name: '定期の日・定期の運用の定期の列車',
        scope: null,
        operationCalendarId: 'P',
        tripCalendarId: 'P',
        kept: true,
    },
    {
        name: '定期の日・定期の運用にほかの臨時 T の列車',
        scope: null,
        operationCalendarId: 'P',
        tripCalendarId: 'T',
        kept: false,
    },
    {
        name: '定期の日・定期の運用に臨時 S の列車（親の運用に載せた列車）',
        scope: null,
        operationCalendarId: 'P',
        tripCalendarId: 'S',
        kept: false,
    },
    {
        name: '定期の日・定期の運用に運休日つき C の列車',
        scope: null,
        operationCalendarId: 'P',
        tripCalendarId: 'C',
        kept: true,
    },
    {
        name: '定期の日・臨時 S の運用の S の列車',
        scope: null,
        operationCalendarId: 'S',
        tripCalendarId: 'S',
        kept: true,
    },
    {
        name: '定期の日・ダイヤの無い列車',
        scope: null,
        operationCalendarId: 'P',
        tripCalendarId: null,
        kept: true,
    },
    // 臨時 S の日
    {
        name: 'S の日・親の運用の定期の列車',
        scope: CASE_SCOPE_S,
        operationCalendarId: 'P',
        tripCalendarId: 'P',
        kept: true,
    },
    {
        name: 'S の日・親の運用に S の列車（親の運用に載せた列車）',
        scope: CASE_SCOPE_S,
        operationCalendarId: 'P',
        tripCalendarId: 'S',
        kept: true,
    },
    {
        name: 'S の日・親の運用にほかの臨時 T の列車',
        scope: CASE_SCOPE_S,
        operationCalendarId: 'P',
        tripCalendarId: 'T',
        kept: false,
    },
    {
        name: 'S の日・親の運用に S が運休させる C の列車',
        scope: CASE_SCOPE_S,
        operationCalendarId: 'P',
        tripCalendarId: 'C',
        kept: false,
    },
    {
        name: 'S の日・S の運用に C の列車',
        scope: CASE_SCOPE_S,
        operationCalendarId: 'S',
        tripCalendarId: 'C',
        kept: true,
    },
    {
        name: 'S の日・S の運用にほかの臨時 T の列車',
        scope: CASE_SCOPE_S,
        operationCalendarId: 'S',
        tripCalendarId: 'T',
        kept: false,
    },
    {
        name: 'S の日・ダイヤの無い列車',
        scope: CASE_SCOPE_S,
        operationCalendarId: 'P',
        tripCalendarId: null,
        kept: true,
    },
];

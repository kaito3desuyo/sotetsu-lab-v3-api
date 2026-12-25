export const CALENDAR_KINDS = ['regular', 'special', 'cancellable'] as const;
export type CalendarKind = (typeof CALENDAR_KINDS)[number];

export const OPERATION_MODES = ['replace', 'append', 'none'] as const;
export type OperationMode = (typeof OPERATION_MODES)[number];

/**
 * カレンダーの種類を決める。
 * 臨時の設定を持てば special、親（定期）を持つだけなら cancellable、どちらも無ければ regular。
 */
export function resolveCalendarKind(params: {
    hasSpecialSetting: boolean;
    parentCount: number;
}): CalendarKind {
    if (params.hasSpecialSetting) {
        return 'special';
    }
    if (params.parentCount > 0) {
        return 'cancellable';
    }
    return 'regular';
}

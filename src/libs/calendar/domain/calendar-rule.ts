export interface CalendarRule {
    sunday: boolean;
    monday: boolean;
    tuesday: boolean;
    wednesday: boolean;
    thursday: boolean;
    friday: boolean;
    saturday: boolean;
    /** YYYY-MM-DD */
    startDate: string | null;
    /** YYYY-MM-DD */
    endDate: string | null;
}

export interface CalendarDateRow {
    /** YYYY-MM-DD */
    date: string;
    /** 1: 追加, 2: 除外 */
    exceptionType: 1 | 2;
}

const WEEKDAY_KEYS = [
    'sunday',
    'monday',
    'tuesday',
    'wednesday',
    'thursday',
    'friday',
    'saturday',
] as const;

function matchesWeekday(rule: CalendarRule, date: string): boolean {
    // YYYY-MM-DD は暦の日付なので UTC で曜日を読めば時差に左右されない
    const day = new Date(`${date}T00:00:00Z`).getUTCDay();
    return rule[WEEKDAY_KEYS[day]];
}

function isInPeriod(rule: CalendarRule, date: string): boolean {
    return (
        (rule.startDate === null || rule.startDate <= date) &&
        (rule.endDate === null || date <= rule.endDate)
    );
}

/**
 * 期間の外は無効。期間の中は
 * 「(曜日が合う AND その日の type2 が無い) OR その日の type1 がある」。
 * resolveActiveCalendarIds と同じ式。
 */
export function isActiveOn(
    rule: CalendarRule,
    rows: readonly CalendarDateRow[],
    date: string,
): boolean {
    if (!isInPeriod(rule, date)) {
        return false;
    }
    const added = rows.some((r) => r.date === date && r.exceptionType === 1);
    const removed = rows.some((r) => r.date === date && r.exceptionType === 2);
    return (matchesWeekday(rule, date) && !removed) || added;
}

/**
 * 運休日つきのカレンダー（親の曜日規則の写し）に要る最小の行を作る。
 * 各日について「親が有効 AND 運休日でない」を有効とし、
 * 曜日が合うのに無効なら type2、曜日が合わないのに有効なら type1。
 * 対象は親の行の日と運休日だけ。日付の昇順で返す。
 */
export function buildCancellableRows(params: {
    parentRule: CalendarRule;
    parentRows: readonly CalendarDateRow[];
    cancelledDates: readonly string[];
}): CalendarDateRow[] {
    const { parentRule, parentRows, cancelledDates } = params;
    const cancelled = new Set(cancelledDates);
    const dates = [
        ...new Set([...parentRows.map((r) => r.date), ...cancelledDates]),
    ].sort();

    const rows: CalendarDateRow[] = [];
    for (const date of dates) {
        if (!isInPeriod(parentRule, date)) {
            continue;
        }
        const active =
            isActiveOn(parentRule, parentRows, date) && !cancelled.has(date);
        const weekdayMatch = matchesWeekday(parentRule, date);
        if (weekdayMatch && !active) {
            rows.push({ date, exceptionType: 2 });
        } else if (!weekdayMatch && active) {
            rows.push({ date, exceptionType: 1 });
        }
    }
    return rows;
}

export type DayPattern = 'weekday' | 'holiday' | 'other';

/** 曜日の形。月〜金だけ true なら平日、土日だけ true なら土休日、それ以外は other */
export function dayPatternOf(rule: CalendarRule): DayPattern {
    const weekdays = [
        rule.monday,
        rule.tuesday,
        rule.wednesday,
        rule.thursday,
        rule.friday,
    ];
    const weekend = [rule.saturday, rule.sunday];
    if (weekdays.every(Boolean) && !weekend.some(Boolean)) return 'weekday';
    if (weekend.every(Boolean) && !weekdays.some(Boolean)) return 'holiday';
    return 'other';
}

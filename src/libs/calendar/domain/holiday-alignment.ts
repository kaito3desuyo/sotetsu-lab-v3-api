export type HolidayStatus = 'aligned' | 'weekday-only' | 'holiday-only' | 'type-mismatch' | 'no-pair';

export interface HolidaySourceCalendar {
    id: string;
    dayPattern: 'weekday' | 'holiday';
    startDate: string;
    endDate: string | null;
}

export interface HolidaySourceRow {
    calendarId: string;
    calendarDateId: string;
    date: string;
    exceptionType: 1 | 2;
    memo: string | null;
}

export interface HolidayRowView {
    calendarDateId: string;
    exceptionType: 1 | 2;
    memo: string | null;
}

export interface HolidayEntry {
    date: string;
    memo: string | null;
    status: HolidayStatus;
    weekdayCalendarId: string | null;
    holidayCalendarId: string | null;
    weekdayRow: HolidayRowView | null;
    holidayRow: HolidayRowView | null;
}

const covers = (calendar: HolidaySourceCalendar, date: string): boolean =>
    calendar.startDate <= date && (calendar.endDate === null || date <= calendar.endDate);

const pickCalendar = (
    calendars: HolidaySourceCalendar[],
    pattern: 'weekday' | 'holiday',
    date: string,
): HolidaySourceCalendar | null => {
    let picked: HolidaySourceCalendar | null = null;
    for (const c of calendars) {
        if (c.dayPattern !== pattern || !covers(c, date)) continue;
        if (picked === null || c.startDate > picked.startDate) picked = c;
    }
    return picked;
};

/** 平日ダイヤと土休日ダイヤの祝日の行を、日ごとに突き合わせる */
export function alignHolidays(input: {
    calendars: HolidaySourceCalendar[];
    rows: HolidaySourceRow[];
    from: string;
    to: string;
}): HolidayEntry[] {
    const byId = new Map(input.calendars.map((c) => [c.id, c]));
    const dates = new Set<string>();
    for (const r of input.rows) {
        const own = byId.get(r.calendarId);
        if (!own || !covers(own, r.date)) continue;
        if (r.date < input.from || r.date > input.to) continue;
        dates.add(r.date);
    }

    const view = (r: HolidaySourceRow | undefined): HolidayRowView | null =>
        r ? { calendarDateId: r.calendarDateId, exceptionType: r.exceptionType, memo: r.memo } : null;

    const entries: HolidayEntry[] = [];
    for (const date of [...dates].sort()) {
        const w = pickCalendar(input.calendars, 'weekday', date);
        const h = pickCalendar(input.calendars, 'holiday', date);
        const wRow = w ? input.rows.find((r) => r.calendarId === w.id && r.date === date) : undefined;
        const hRow = h ? input.rows.find((r) => r.calendarId === h.id && r.date === date) : undefined;

        // 選ばれたカレンダーに行が 1 つも無い日（期間が重なって外れた古いほうだけに行がある日）は出さない
        if (!wRow && !hRow) continue;

        let status: HolidayStatus;
        if (!w || !h) status = 'no-pair';
        else if (wRow && !hRow) status = 'weekday-only';
        else if (!wRow && hRow) status = 'holiday-only';
        else if (wRow && hRow && wRow.exceptionType === 2 && hRow.exceptionType === 1) status = 'aligned';
        else status = 'type-mismatch';

        entries.push({
            date,
            memo: wRow?.memo ?? hRow?.memo ?? null,
            status,
            weekdayCalendarId: w?.id ?? null,
            holidayCalendarId: h?.id ?? null,
            weekdayRow: view(wRow),
            holidayRow: view(hRow),
        });
    }
    return entries;
}

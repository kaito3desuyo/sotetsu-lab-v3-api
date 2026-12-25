import { UseCaseError } from '../../../core/classes/custom-error.js';
import type { DayPattern } from './calendar-rule.js';
import type { RegularCalendar } from './calendar.domain.js';

export interface RevisionPair {
    weekday: RegularCalendar;
    holiday: RegularCalendar;
}

/** YYYY-MM-DD の前日 */
export function previousDay(date: string): string {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
}

const SHAPE_LABEL = { weekday: '平日', holiday: '土休日' } as const;

/** 形ごとに、start_date が before より前（省略なら制限なし）でいちばん新しい定期を 1 つ返す */
function newestOf(
    regulars: readonly RegularCalendar[],
    pattern: Exclude<DayPattern, 'other'>,
    before?: string,
): RegularCalendar {
    const candidates = regulars.filter(
        (r) =>
            r.dayPattern() === pattern &&
            (before === undefined ||
                (r.props.rule.startDate !== null &&
                    r.props.rule.startDate < before)),
    );
    if (candidates.length === 0) {
        throw new UseCaseError(
            `${SHAPE_LABEL[pattern]}の定期ダイヤが見つかりません`,
            { pattern, before },
        );
    }
    const startOf = (r: RegularCalendar) => r.props.rule.startDate ?? '';
    const max = candidates.reduce(
        (m, r) => (startOf(r) > m ? startOf(r) : m),
        '',
    );
    const newest = candidates.filter((r) => startOf(r) === max);
    if (newest.length > 1) {
        throw new UseCaseError(
            `${SHAPE_LABEL[pattern]}の定期ダイヤで、始まりの日がいちばん新しいものが 2 つ以上あります`,
            { pattern, startDate: max },
        );
    }
    return newest[0];
}

/** 平日と土休日それぞれで start_date がいちばん新しい定期の組 */
export function findCurrentPair(
    regulars: readonly RegularCalendar[],
): RevisionPair {
    return {
        weekday: newestOf(regulars, 'weekday'),
        holiday: newestOf(regulars, 'holiday'),
    };
}

/**
 * startDate に始まる今の組（end_date は NULL）と、その前の組を返す。
 * 前の組の end_date は startDate の前日でなければならない
 */
export function findRevision(
    regulars: readonly RegularCalendar[],
    startDate: string,
): { latest: RevisionPair; previous: RevisionPair } {
    const latest = findCurrentPair(regulars);
    for (const r of [latest.weekday, latest.holiday]) {
        if (
            r.props.rule.startDate !== startDate ||
            r.props.rule.endDate !== null
        ) {
            throw new UseCaseError(
                '指定の日に始まる、いちばん新しい改正が見つかりません',
                { startDate },
            );
        }
    }
    const previous: RevisionPair = {
        weekday: newestOf(regulars, 'weekday', startDate),
        holiday: newestOf(regulars, 'holiday', startDate),
    };
    const expected = previousDay(startDate);
    for (const r of [previous.weekday, previous.holiday]) {
        if (r.props.rule.endDate !== expected) {
            throw new UseCaseError(
                '前の組の終わりの日が、改正の前日になっていません',
                { calendarId: r.id.value, startDate },
            );
        }
    }
    return { latest, previous };
}

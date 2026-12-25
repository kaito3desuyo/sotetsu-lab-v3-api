import type { CalendarKind, OperationMode } from './calendar-kind.js';

export type ActiveCalendarSummary = {
    id: string;
    kind: CalendarKind;
    parentCalendarIds: string[];
    operationMode: OperationMode | null;
};

/**
 * その日の運用を取るカレンダーの id を昇順で返す。
 * 有効な replace の臨時は親の定期を外して自分を入れ、append の臨時は親と並べて入れる。
 * none の臨時と運休日つきは運用を持たないので入らない。
 */
export function resolveDailyOperationCalendarIds(
    active: readonly ActiveCalendarSummary[],
): string[] {
    const replacedParentIds = new Set<string>();
    for (const calendar of active) {
        if (calendar.kind === 'special' && calendar.operationMode === 'replace') {
            for (const parentId of calendar.parentCalendarIds) {
                replacedParentIds.add(parentId);
            }
        }
    }

    const ids = new Set<string>();
    for (const calendar of active) {
        if (calendar.kind === 'regular') {
            if (!replacedParentIds.has(calendar.id)) {
                ids.add(calendar.id);
            }
            continue;
        }
        if (
            calendar.kind === 'special' &&
            (calendar.operationMode === 'replace' ||
                calendar.operationMode === 'append')
        ) {
            ids.add(calendar.id);
        }
    }

    // id は UUID なので、既定の並び（文字列の昇順）で足りる
    return [...ids].sort();
}

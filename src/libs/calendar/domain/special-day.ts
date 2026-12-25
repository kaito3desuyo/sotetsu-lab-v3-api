import { UseCaseError } from '../../../core/classes/custom-error.js';
import type { CalendarKind, OperationMode } from './calendar-kind.js';

export type SpecialDaySource = {
    id: string;
    kind: CalendarKind;
    parentCalendarIds: string[];
    operationMode: OperationMode | null;
    /** S が運休させる運休日つきのダイヤ。昇順 */
    cancelledCalendarIds: string[];
};

export type SpecialDayTripScope = {
    specialCalendarId: string;
    cancelledCalendarIds: string[];
};

/** 臨時が 2 件以上当たる日の「列車を絞らない」。SQL に明示するときだけ使い、scope なし（定期の日）と取り違えない */
export type UnfilteredDay = { unfiltered: true };

export type TripDayScope = SpecialDayTripScope | UnfilteredDay;

export function isUnfilteredDay(scope: TripDayScope): scope is UnfilteredDay {
    return 'unfiltered' in scope;
}

/** 日付から決まる、その日の列車の絞り方。定期の日・臨時 1 件の日・絞らない日（2 件以上） */
export type DayRule =
    | { kind: 'regular' }
    | { kind: 'special'; scope: SpecialDayTripScope }
    | { kind: 'unfiltered' };

export type SpecialDay = {
    /** 昇順 */
    operationCalendarIds: string[];
    tripScope: SpecialDayTripScope;
};

function assertSpecial(
    source: SpecialDaySource,
    context: Record<string, unknown> = {},
): void {
    if (source.kind !== 'special') {
        throw new UseCaseError('臨時ダイヤが見つかりません', context);
    }
}

/**
 * 臨時ダイヤ S の日の運用のダイヤと、列車を外す範囲を決める。
 * 置き換えは S だけ。追加は親と S、運用なしは親だけ。
 * 追加・運用なしで calendarId が S のときは、親が 1 つならその親を使う（0 件や 2 つ以上なら 422）。
 */
export function resolveSpecialDay(
    source: SpecialDaySource,
    calendarId: string,
): SpecialDay {
    const context = { calendarId, specialCalendarId: source.id };
    assertSpecial(source, context);

    const tripScope: SpecialDayTripScope = {
        specialCalendarId: source.id,
        cancelledCalendarIds: source.cancelledCalendarIds,
    };
    const isSpecial = calendarId === source.id;
    const isParent = source.parentCalendarIds.includes(calendarId);
    if (!isSpecial && !isParent) {
        throw new UseCaseError('ダイヤが臨時ダイヤの親ではありません', context);
    }

    if (source.operationMode === 'replace') {
        return { operationCalendarIds: [source.id], tripScope };
    }

    let parentId = calendarId;
    if (isSpecial) {
        if (source.parentCalendarIds.length !== 1) {
            throw new UseCaseError(
                '親を 1 つに決められません。親のダイヤを calendarId に指定してください',
            );
        }
        parentId = source.parentCalendarIds[0];
    }

    const ids =
        source.operationMode === 'append' ? [parentId, source.id] : [parentId];
    return { operationCalendarIds: ids.sort(), tripScope };
}

/**
 * 親を決めずに、S の日の運用になりうるダイヤを全部、昇順で返す。
 */
export function specialDayOperationCalendarIds(
    source: SpecialDaySource,
): string[] {
    assertSpecial(source);

    if (source.operationMode === 'replace') {
        return [source.id];
    }
    const ids =
        source.operationMode === 'append'
            ? [...source.parentCalendarIds, source.id]
            : [...source.parentCalendarIds];
    return ids.sort();
}

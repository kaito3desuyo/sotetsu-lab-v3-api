import { AggregatedRoot } from '../../../core/classes/aggregated-root.js';
import { UseCaseError } from '../../../core/classes/custom-error.js';
import { UnexpectedError } from '../../../core/classes/unexpected-error.js';
import { UniqueEntityId } from '../../../core/classes/unique-entity-id.js';
import type { CalendarKind, OperationMode } from './calendar-kind.js';
import {
    buildCancellableRows,
    dayPatternOf,
    isActiveOn,
    type DayPattern,
    type CalendarDateRow,
    type CalendarRule,
} from './calendar-rule.js';

export interface CalendarProps {
    serviceId: string;
    calendarName: string;
    rule: CalendarRule;
    rows: CalendarDateRow[];
}

export interface SpecialCalendarProps extends CalendarProps {
    parentIds: string[];
    operationMode: OperationMode;
    /** YYYY-MM-DD・昇順・重複なし */
    operatingDates: string[];
}

export interface CancellableCalendarProps extends CalendarProps {
    parentId: string;
    /** 昇順 */
    sourceSpecialIds: string[];
}

/**
 * カレンダー（集約ルートはカレンダー 1 行）。種類は定期・臨時・運休日つきの 3 つ。
 * 複数のカレンダーにまたがる決まりは TimetablePolicy が守る。
 */
export abstract class Calendar<
    T extends CalendarProps = CalendarProps,
> extends AggregatedRoot<T> {
    abstract readonly kind: CalendarKind;

    get props(): Readonly<T> {
        return this._props;
    }

    isActiveOn(date: string): boolean {
        return isActiveOn(this._props.rule, this._props.rows, date);
    }
}

/** 同じ日が重なっていれば、その日を返す */
function findDuplicateDate(rows: readonly CalendarDateRow[]): string | null {
    const seen = new Set<string>();
    for (const row of rows) {
        if (seen.has(row.date)) return row.date;
        seen.add(row.date);
    }
    return null;
}

export class RegularCalendar extends Calendar<CalendarProps> {
    readonly kind = 'regular' as const;

    private constructor(props: CalendarProps, id?: UniqueEntityId) {
        super(props, id);
    }

    static create(props: CalendarProps): RegularCalendar {
        const date = findDuplicateDate(props.rows);
        if (date !== null) {
            throw new UseCaseError(
                '同じ日の calendar_dates の行が 2 つあります',
                { date },
            );
        }
        return new RegularCalendar(props);
    }

    /** DB から組み立てる。同じ日の行が重なっていたらデータの不整合 */
    static reconstruct(
        props: CalendarProps,
        id: UniqueEntityId,
    ): RegularCalendar {
        const date = findDuplicateDate(props.rows);
        if (date !== null) {
            throw new UnexpectedError(
                '定期のカレンダーに同じ日の calendar_dates の行が 2 つあります',
                { calendarId: id.value, date },
            );
        }
        return new RegularCalendar(props, id);
    }

    dayPattern(): DayPattern {
        return dayPatternOf(this._props.rule);
    }

    /** 足す日（定期の曜日に合わない日）の exception_type。平日は 2、土休日は 1 */
    addedDateExceptionType(): 1 | 2 {
        const pattern = this.dayPattern();
        if (pattern === 'weekday') return 2;
        if (pattern === 'holiday') return 1;
        throw new UseCaseError(
            '曜日の形が平日でも土休日でもない定期ダイヤには、日付を足せません',
            { calendarId: this.id.value },
        );
    }

    changeStartDate(date: string): void {
        this.assertPeriod(date, this._props.rule.endDate);
        this._props.rule.startDate = date;
    }

    changeEndDate(date: string | null): void {
        this.assertPeriod(this._props.rule.startDate, date);
        this._props.rule.endDate = date;
    }

    private assertPeriod(start: string | null, end: string | null): void {
        if (start !== null && end !== null && end < start) {
            throw new UseCaseError('終わりの日が始まりの日より前になります', {
                calendarId: this.id.value,
                startDate: start,
                endDate: end,
            });
        }
    }

    replaceRows(rows: CalendarDateRow[]): void {
        const date = findDuplicateDate(rows);
        if (date !== null) {
            throw new UseCaseError(
                '同じ日の calendar_dates の行が 2 つあります',
                { calendarId: this.id.value, date },
            );
        }
        this._props.rows = rows.map((r) => ({ ...r }));
    }
}

const ALL_FALSE_WEEKDAYS = {
    sunday: false,
    monday: false,
    tuesday: false,
    wednesday: false,
    thursday: false,
    friday: false,
    saturday: false,
} as const;

interface SpecialInput {
    calendarName: string;
    parents: RegularCalendar[];
    operationMode: OperationMode;
    operatingDates: string[];
}

interface SpecialDerived {
    parentIds: string[];
    rule: CalendarRule;
    rows: CalendarDateRow[];
    operatingDates: string[];
}

function assertReplaceSingleParent(
    mode: OperationMode,
    parentIds: readonly string[],
    calendarId: string | null,
): void {
    if (mode === 'replace' && parentIds.length > 1) {
        throw new UseCaseError('置き換えの臨時の親は 1 つだけです', {
            calendarId,
            parentIds,
        });
    }
}

/** 昇順にそろえた運転日を返す。重複があれば拒む */
function sortedUniqueDates(
    dates: readonly string[],
    calendarId: string | null,
): string[] {
    const sorted = [...dates].sort();
    for (let i = 1; i < sorted.length; i++) {
        if (sorted[i] === sorted[i - 1]) {
            throw new UseCaseError('運転日が重なっています', {
                calendarId,
                date: sorted[i],
            });
        }
    }
    return sorted;
}

function rowsFromDates(sorted: readonly string[]): CalendarDateRow[] {
    return sorted.map((date) => ({ date, exceptionType: 1 as const }));
}

function deriveSpecial(
    serviceId: string | null,
    input: SpecialInput,
    calendarId: string | null,
): SpecialDerived {
    const { parents, operationMode, operatingDates } = input;
    if (parents.length === 0) {
        throw new UseCaseError('臨時カレンダーには親の定期が要ります', {
            calendarId,
        });
    }
    const parentServiceId = parents[0].props.serviceId;
    for (const p of parents) {
        if (p.props.serviceId !== parentServiceId) {
            throw new UseCaseError('親の定期の service_id がそろっていません', {
                calendarId,
                parentId: p.id.value,
            });
        }
    }
    if (serviceId !== null && serviceId !== parentServiceId) {
        throw new UseCaseError('親の定期の service_id が変わっています', {
            calendarId,
            serviceId,
        });
    }
    assertReplaceSingleParent(
        operationMode,
        parents.map((p) => p.id.value),
        calendarId,
    );
    const sorted = sortedUniqueDates(operatingDates, calendarId);

    const starts = parents.map((p) => p.props.rule.startDate);
    const ends = parents.map((p) => p.props.rule.endDate);
    const startDate = starts.some((s) => s === null)
        ? null
        : starts.reduce<string | null>(
              (min, s) => (min === null || (s !== null && s < min) ? s : min),
              null,
          );
    const endDate = ends.some((e) => e === null)
        ? null
        : ends.reduce<string | null>(
              (max, e) => (max === null || (e !== null && e > max) ? e : max),
              null,
          );

    return {
        parentIds: parents.map((p) => p.id.value),
        rule: { ...ALL_FALSE_WEEKDAYS, startDate, endDate },
        rows: rowsFromDates(sorted),
        operatingDates: sorted,
    };
}

export class SpecialCalendar extends Calendar<SpecialCalendarProps> {
    readonly kind = 'special' as const;

    private constructor(props: SpecialCalendarProps, id?: UniqueEntityId) {
        super(props, id);
    }

    static create(input: {
        serviceId: string;
        calendarName: string;
        parents: RegularCalendar[];
        operationMode: OperationMode;
        operatingDates: string[];
    }): SpecialCalendar {
        const d = deriveSpecial(input.serviceId, input, null);
        return new SpecialCalendar({
            serviceId: input.serviceId,
            calendarName: input.calendarName,
            rule: d.rule,
            rows: d.rows,
            parentIds: d.parentIds,
            operationMode: input.operationMode,
            operatingDates: d.operatingDates,
        });
    }

    static reconstruct(
        props: SpecialCalendarProps,
        id: UniqueEntityId,
    ): SpecialCalendar {
        return new SpecialCalendar(props, id);
    }

    update(
        patch: Partial<{
            calendarName: string;
            parents: RegularCalendar[];
            operationMode: OperationMode;
            operatingDates: string[];
        }>,
    ): void {
        const next = {
            calendarName: patch.calendarName ?? this._props.calendarName,
            operationMode: patch.operationMode ?? this._props.operationMode,
            operatingDates: patch.operatingDates ?? this._props.operatingDates,
        };
        // 親を渡されなければ親の期間は変わらないので、親の検査は渡されたときだけ行う
        if (patch.parents === undefined) {
            assertReplaceSingleParent(
                next.operationMode,
                this._props.parentIds,
                this.id.value,
            );
            const sorted = sortedUniqueDates(
                next.operatingDates,
                this.id.value,
            );
            this._props.calendarName = next.calendarName;
            this._props.operationMode = next.operationMode;
            this._props.operatingDates = sorted;
            this._props.rows = rowsFromDates(sorted);
            return;
        }
        const d = deriveSpecial(
            this._props.serviceId,
            { ...next, parents: patch.parents },
            this.id.value,
        );
        this._props.calendarName = next.calendarName;
        this._props.operationMode = next.operationMode;
        this._props.parentIds = d.parentIds;
        this._props.rule = d.rule;
        this._props.rows = d.rows;
        this._props.operatingDates = d.operatingDates;
    }
}

function cancellableName(
    parent: RegularCalendar,
    sources: readonly SpecialCalendar[],
): string {
    const names = sources.map((s) => s.props.calendarName).join('・');
    return `${parent.props.calendarName}（${names}の日は運休）`;
}

function deriveCancellable(
    parent: RegularCalendar,
    sources: readonly SpecialCalendar[],
) {
    if (sources.length === 0) {
        // 結ぶ臨時がなければ運休日つきは持たない（TimetablePolicy は消す）。呼ぶ側の誤り
        throw new UnexpectedError('運休日つきの元の臨時が空です', {
            parentId: parent.id.value,
        });
    }
    const ordered = [...sources].sort((a, b) =>
        a.id.value < b.id.value ? -1 : a.id.value > b.id.value ? 1 : 0,
    );
    const cancelled = [
        ...new Set(ordered.flatMap((s) => s.props.operatingDates)),
    ].sort();
    return {
        calendarName: cancellableName(parent, ordered),
        serviceId: parent.props.serviceId,
        rule: { ...parent.props.rule },
        rows: buildCancellableRows({
            parentRule: parent.props.rule,
            parentRows: parent.props.rows,
            cancelledDates: cancelled,
        }),
        parentId: parent.id.value,
        sourceSpecialIds: ordered.map((s) => s.id.value),
    };
}

export class CancellableCalendar extends Calendar<CancellableCalendarProps> {
    readonly kind = 'cancellable' as const;

    private constructor(props: CancellableCalendarProps, id?: UniqueEntityId) {
        super(props, id);
    }

    static createFor(
        parent: RegularCalendar,
        sources: SpecialCalendar[],
    ): CancellableCalendar {
        return new CancellableCalendar(deriveCancellable(parent, sources));
    }

    static reconstruct(
        props: CancellableCalendarProps,
        id: UniqueEntityId,
    ): CancellableCalendar {
        return new CancellableCalendar(props, id);
    }

    /** 親・結んだ臨時が変わったあとに、名前・rule・rows・sourceSpecialIds を作り直す */
    rebuild(parent: RegularCalendar, sources: SpecialCalendar[]): void {
        const d = deriveCancellable(parent, sources);
        if (d.parentId !== this._props.parentId) {
            throw new UseCaseError('運休日つきの親は変えられません', {
                calendarId: this.id.value,
                parentId: d.parentId,
            });
        }
        Object.assign(this._props, d);
    }

    sourceKey(): string {
        return [this._props.parentId, ...this._props.sourceSpecialIds].join(
            '|',
        );
    }
}

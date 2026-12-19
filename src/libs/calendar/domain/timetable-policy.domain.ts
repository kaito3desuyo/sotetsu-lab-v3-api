import { UseCaseError } from '../../../core/classes/custom-error.js';
import { UnexpectedError } from '../../../core/classes/unexpected-error.js';
import type { OperationMode } from './calendar-kind.js';
import {
    CancellableCalendar,
    type Calendar,
    RegularCalendar,
    SpecialCalendar,
} from './calendar.domain.js';
import {
    findCurrentPair,
    findRevision,
    previousDay,
    type RevisionPair,
} from './regular-revision.js';

export interface TimetableSnapshot {
    /** 書き込みに関わる定期 */
    regulars: RegularCalendar[];
    /** 関わる定期の子と、関わる日に有効な臨時 */
    specials: SpecialCalendar[];
    cancellables: CancellableCalendar[];
    /**
     * カレンダーの id → 運用番号。臨時に加えて、定期（親）の id も入れてよい。
     * 運用を足すときの「親の定期と同じ番号は断る」は、親の id のエントリを見る
     * （親の分を別の項目にせず、既存の形に寄せた）
     */
    operationNumbers: ReadonlyMap<string, string[]>;
    /** 列車の id → 今の calendarId（運休日つきに属する列車と、指定された列車） */
    tripCalendarIds: ReadonlyMap<string, string>;
}

export interface TimetableChanges {
    saved: Calendar[];
    deleted: Calendar[];
    tripMoves: { tripId: string; calendarId: string }[];
    /** 作った・直した・消したカレンダーとその親（失効に使う）。重複なし */
    touchedCalendarIds: string[];
    /** 運用を足す（呼び出し側が id を振って書く）。運用の変更でだけ入る */
    operationsToCreate?: { calendarId: string; operationNumber: string }[];
    /** 消す運用の id。運用の変更でだけ入る */
    operationIdsToDelete?: string[];
    /**
     * 親の運用を臨時へ写す指示。運用と trip_operation_lists の複製は呼び出し側が行う
     * （置き換えの臨時の親は 1 つだけ）
     */
    operationCopy?: { fromCalendarId: string; toCalendarId: string };
    /** 改正で写した祝日の memo を、元の行から新しい行へ写す指示（形ごと） */
    calendarDateMemoCopies?: {
        fromCalendarId: string;
        toCalendarId: string;
        dates: string[];
    }[];
}

export interface OperationUsage {
    operationId: string;
    operationNumber: string;
    tripOperationListCount: number;
    sightingCount: number;
}

export interface RevisionOutcome {
    /** 新しい組（weekday・holiday の順） */
    created: RegularCalendar[];
    /** 終わりの日を動かした前の組（weekday・holiday の順） */
    ended: RegularCalendar[];
    /** 写した祝日の日。昇順・重なりなし */
    copiedHolidayDates: string[];
}

interface PairIds {
    weekdayId: string;
    holidayId: string;
}

export interface SpecialPatch {
    calendarName?: string;
    parentCalendarIds?: string[];
    operationMode?: OperationMode;
    operatingDates?: string[];
}

interface TripAssign {
    parentId: string;
    sources: Set<string>;
}

interface Work {
    snapshot: TimetableSnapshot;
    before: Map<string, string>;
    /** 書き込み前の臨時の親（付け替えで外れた親のキャッシュも捨てるため） */
    beforeParentIds: Map<string, string[]>;
    specials: Map<string, SpecialCalendar>;
    deletedSpecialIds: Set<string>;
    tripAssign: Map<string, TripAssign>;
}

/** 保存する中身が変わったかを比べる文字列。キーの並びに左右されないよう、項目を決めた順で組む */
function fingerprint(c: Calendar): string {
    const { serviceId, calendarName, rule, rows } = c.props;
    const parts: unknown[] = [
        c.kind,
        serviceId,
        calendarName,
        [
            rule.sunday,
            rule.monday,
            rule.tuesday,
            rule.wednesday,
            rule.thursday,
            rule.friday,
            rule.saturday,
            rule.startDate,
            rule.endDate,
        ],
        [...rows]
            .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
            .map((r) => [r.date, r.exceptionType]),
    ];
    if (c instanceof SpecialCalendar) {
        parts.push(
            [...c.props.parentIds].sort(),
            c.props.operationMode,
            [...c.props.operatingDates].sort(),
        );
    } else if (c instanceof CancellableCalendar) {
        parts.push(c.props.parentId, [...c.props.sourceSpecialIds].sort());
    }
    return JSON.stringify(parts);
}

function sameSet(a: string[], b: string[]): boolean {
    const sa = new Set(a);
    return sa.size === new Set(b).size && b.every((x) => sa.has(x));
}

function begin(snapshot: TimetableSnapshot): Work {
    const before = new Map<string, string>();
    for (const c of [
        ...snapshot.regulars,
        ...snapshot.specials,
        ...snapshot.cancellables,
    ]) {
        before.set(c.id.value, fingerprint(c));
    }
    const cancellableById = new Map(
        snapshot.cancellables.map((c) => [c.id.value, c]),
    );
    const regularIds = new Set(snapshot.regulars.map((r) => r.id.value));
    const tripAssign = new Map<string, TripAssign>();
    for (const [tripId, calendarId] of snapshot.tripCalendarIds) {
        const c = cancellableById.get(calendarId);
        if (c) {
            tripAssign.set(tripId, {
                parentId: c.props.parentId,
                sources: new Set(c.props.sourceSpecialIds),
            });
        } else if (regularIds.has(calendarId)) {
            tripAssign.set(tripId, {
                parentId: calendarId,
                sources: new Set(),
            });
        }
    }
    return {
        snapshot,
        before,
        beforeParentIds: new Map(
            snapshot.specials.map((s) => [s.id.value, [...s.props.parentIds]]),
        ),
        specials: new Map(snapshot.specials.map((s) => [s.id.value, s])),
        deletedSpecialIds: new Set(),
        tripAssign,
    };
}

function findRegular(snapshot: TimetableSnapshot, id: string): RegularCalendar {
    const r = snapshot.regulars.find((x) => x.id.value === id);
    if (!r) {
        throw new UseCaseError('定期のカレンダーが見つかりません', {
            calendarId: id,
        });
    }
    return r;
}

function findSpecial(work: Work, id: string): SpecialCalendar {
    const s = work.specials.get(id);
    if (!s) {
        throw new UseCaseError('臨時のカレンダーが見つかりません', {
            calendarId: id,
        });
    }
    return s;
}

const keyOf = (parentId: string, sources: Iterable<string>): string =>
    [parentId, ...[...sources].sort()].join('|');

function validate(work: Work, targetSpecialId: string | null): void {
    const { snapshot } = work;
    const regulars = new Map(snapshot.regulars.map((r) => [r.id.value, r]));
    const live = [...work.specials.values()].filter(
        (s) => !work.deletedSpecialIds.has(s.id.value),
    );

    // 運転日はどれかの親が有効な日だけ
    for (const s of live) {
        const parents = s.props.parentIds.map((id) => regulars.get(id));
        if (parents.some((p) => p === undefined)) {
            if (s.id.value === targetSpecialId) {
                throw new UseCaseError('親の定期が見つかりません', {
                    calendarId: s.id.value,
                    parentIds: s.props.parentIds,
                });
            }
            throw new UnexpectedError(
                '臨時の親の定期がスナップショットに入っていません',
                {
                    specialId: s.id.value,
                    missingParentIds: s.props.parentIds.filter(
                        (_, i) => parents[i] === undefined,
                    ),
                },
            );
        }
        for (const date of s.props.operatingDates) {
            if (!parents.some((p) => p?.isActiveOn(date))) {
                throw new UseCaseError(
                    'どの親の定期も有効でない日は運転日にできません',
                    { calendarId: s.id.value, date },
                );
            }
        }
    }

    // 同じ日に replace の臨時が 2 つ有効になるのは拒否
    const replaceByDate = new Map<string, string>();
    for (const s of live) {
        if (s.props.operationMode !== 'replace') continue;
        for (const date of s.props.operatingDates) {
            const other = replaceByDate.get(date);
            if (other !== undefined) {
                throw new UseCaseError(
                    '同じ日に置き換えの臨時を 2 つ有効にはできません',
                    { calendarIds: [other, s.id.value], date },
                );
            }
            replaceByDate.set(date, s.id.value);
        }
    }

    // append どうしで同じ日に同じ運用番号は拒否
    const numbersByDate = new Map<string, Map<string, string>>();
    for (const s of live) {
        if (s.props.operationMode !== 'append') continue;
        const numbers = snapshot.operationNumbers.get(s.id.value) ?? [];
        for (const date of s.props.operatingDates) {
            const seen = numbersByDate.get(date) ?? new Map<string, string>();
            numbersByDate.set(date, seen);
            for (const n of new Set(numbers)) {
                const other = seen.get(n);
                if (other !== undefined && other !== s.id.value) {
                    throw new UseCaseError(
                        '同じ日に同じ運用番号の臨時が重なっています',
                        {
                            calendarIds: [other, s.id.value],
                            date,
                            operationNumber: n,
                        },
                    );
                }
                seen.set(n, s.id.value);
            }
        }
    }
}

/**
 * 追加の臨時と置き換えの臨時が同じ日に有効なとき、運用番号が重なる書き込みを断る
 * （仕様 2.3 章。validate には入れない: 既存のデータの無関係な編集を止めないため・ADR-0027）。
 * target の番号を、同じ日に有効な、逆の扱いの臨時の番号と突き合わせる
 */
function assertNoCrossModeClash(
    snapshot: TimetableSnapshot,
    target: SpecialCalendar,
    numbers: string[],
): void {
    const mode = target.props.operationMode;
    if (mode === 'none' || numbers.length === 0) return;
    const mine = new Set(numbers);
    const dates = new Set(target.props.operatingDates);
    for (const other of snapshot.specials) {
        if (other.id.value === target.id.value) continue;
        if (
            other.props.operationMode === 'none' ||
            other.props.operationMode === mode
        ) {
            continue;
        }
        const date = other.props.operatingDates.find((d) => dates.has(d));
        if (date === undefined) continue;
        const clash = (
            snapshot.operationNumbers.get(other.id.value) ?? []
        ).find((n) => mine.has(n));
        if (clash !== undefined) {
            throw new UseCaseError(
                '同じ日に有効な、追加と置き換えの臨時で運用番号が重なっています',
                {
                    calendarIds: [target.id.value, other.id.value],
                    date,
                    operationNumber: clash,
                },
            );
        }
    }
}

function finalize(
    work: Work,
    opts: {
        targetSpecialId: string | null;
        extraSaved?: Calendar[];
        extraDeleted?: Calendar[];
    },
): TimetableChanges {
    validate(work, opts.targetSpecialId);
    const { snapshot } = work;
    const regulars = new Map(snapshot.regulars.map((r) => [r.id.value, r]));

    const existingByKey = new Map<string, CancellableCalendar>();
    const relevant = snapshot.cancellables.filter((c) =>
        regulars.has(c.props.parentId),
    );
    for (const c of relevant) {
        if (!existingByKey.has(c.sourceKey())) {
            existingByKey.set(c.sourceKey(), c);
        }
    }

    const sourcesOf = (ids: string[], parentId: string): SpecialCalendar[] =>
        ids.map((id) => {
            const s = findSpecial(work, id);
            if (!s.props.parentIds.includes(parentId)) {
                throw new UseCaseError(
                    '臨時の親から外せません。先に置き換える列車から外してください',
                    { specialId: id, parentId },
                );
            }
            return s;
        });

    const tripMoves: { tripId: string; calendarId: string }[] = [];
    const used = new Set<string>();
    const created: CancellableCalendar[] = [];
    const createdByKey = new Map<string, CancellableCalendar>();

    for (const [tripId, a] of work.tripAssign) {
        const ids = [...a.sources].sort();
        let targetId: string;
        if (ids.length === 0) {
            targetId = a.parentId;
        } else {
            const key = keyOf(a.parentId, ids);
            let c = existingByKey.get(key) ?? createdByKey.get(key);
            if (!c) {
                c = CancellableCalendar.createFor(
                    findRegular(snapshot, a.parentId),
                    sourcesOf(ids, a.parentId),
                );
                created.push(c);
                createdByKey.set(key, c);
            }
            used.add(c.id.value);
            targetId = c.id.value;
        }
        if (snapshot.tripCalendarIds.get(tripId) !== targetId) {
            tripMoves.push({ tripId, calendarId: targetId });
        }
    }

    const saved: Calendar[] = [...(opts.extraSaved ?? [])];
    const deleted: Calendar[] = [...(opts.extraDeleted ?? [])];
    for (const c of relevant) {
        if (!used.has(c.id.value)) {
            deleted.push(c);
            continue;
        }
        c.rebuild(
            regulars.get(c.props.parentId) as RegularCalendar,
            sourcesOf(c.props.sourceSpecialIds, c.props.parentId),
        );
    }
    saved.push(...created);
    for (const c of [
        ...snapshot.regulars,
        ...work.specials.values(),
        ...relevant,
    ]) {
        const was = work.before.get(c.id.value);
        if (
            was !== undefined &&
            was !== fingerprint(c) &&
            !saved.includes(c) &&
            !deleted.includes(c)
        ) {
            saved.push(c);
        }
    }

    const touched = new Set<string>();
    const everyCancellable = [...snapshot.cancellables, ...created];
    const touchCalendar = (c: Calendar): void => {
        touched.add(c.id.value);
        if (c instanceof SpecialCalendar) {
            for (const p of c.props.parentIds) touched.add(p);
            // 付け替えで外れた前の親も捨てる（親ごとの子の一覧のキャッシュに残らないように）
            for (const p of work.beforeParentIds.get(c.id.value) ?? []) {
                touched.add(p);
            }
        } else if (c instanceof CancellableCalendar) {
            touched.add(c.props.parentId);
            for (const sid of c.props.sourceSpecialIds) touched.add(sid);
        }
    };
    for (const c of [...saved, ...deleted]) touchCalendar(c);
    // 付け替えた列車の元と先（運休日つきなら、その親と元の臨時も）
    for (const move of tripMoves) {
        for (const id of [
            snapshot.tripCalendarIds.get(move.tripId),
            move.calendarId,
        ]) {
            if (id === undefined) continue;
            touched.add(id);
            const c = everyCancellable.find((x) => x.id.value === id);
            if (c) touchCalendar(c);
        }
    }
    if (opts.targetSpecialId !== null) touched.add(opts.targetSpecialId);
    return {
        saved,
        deleted,
        tripMoves,
        touchedCalendarIds: [...touched],
    };
}

function pairOf(snapshot: TimetableSnapshot, ids: PairIds): RevisionPair {
    return {
        weekday: findRegular(snapshot, ids.weekdayId),
        holiday: findRegular(snapshot, ids.holidayId),
    };
}

function assertSamePair(
    actual: RevisionPair,
    ids: PairIds,
    message: string,
): void {
    if (
        actual.weekday.id.value !== ids.weekdayId ||
        actual.holiday.id.value !== ids.holidayId
    ) {
        throw new UseCaseError(message, { ids });
    }
}

function sortedUnique(dates: Iterable<string>): string[] {
    return [...new Set(dates)].sort();
}

function dateList(dates: readonly string[]): string {
    return sortedUnique(dates).join(', ');
}

function rejectDates(message: string, dates: string[], ctx: object): never {
    throw new UseCaseError(`${message}: ${dateList(dates)}`, {
        ...ctx,
        dates: sortedUnique(dates),
    });
}

/** 日付をまとめて足す・消す（定期の行と臨時の運転日）。どれか 1 つでも断れば何も変えない */
function changeDates(
    snapshot: TimetableSnapshot,
    input: { calendarId: string; dates: string[] },
    mode: 'add' | 'remove' | 'replace',
): TimetableChanges {
    const { calendarId, dates } = input;
    const ctx = { calendarId };
    const work = begin(snapshot);
    const regular = snapshot.regulars.find((r) => r.id.value === calendarId);
    const special = regular ? undefined : work.specials.get(calendarId);
    if (!regular && !special) {
        throw new UseCaseError(
            '日付を書けるのは定期ダイヤと臨時ダイヤだけです',
            ctx,
        );
    }
    const dup = dates.filter((d, i) => dates.indexOf(d) !== i);
    if (dup.length > 0) rejectDates('同じ日付が重なっています', dup, ctx);

    const have = new Set(
        regular
            ? regular.props.rows.map((r) => r.date)
            : (special as SpecialCalendar).props.operatingDates,
    );
    // replace は一覧どおりにする。今ある日との差から、足す日と消す日を出して 1 回で書く
    const wanted = new Set(dates);
    const toAdd =
        mode === 'replace' ? dates.filter((d) => !have.has(d)) : dates;
    const toDrop =
        mode === 'replace' ? [...have].filter((d) => !wanted.has(d)) : dates;
    if (mode === 'add') {
        const exists = dates.filter((d) => have.has(d));
        if (exists.length > 0) {
            rejectDates('すでに日付があります', exists, ctx);
        }
    } else if (mode === 'remove') {
        const missing = dates.filter((d) => !have.has(d));
        if (missing.length > 0) {
            rejectDates('日付がありません', missing, ctx);
        }
    }

    if (regular) {
        // 先に type を決める（other の定期はここで 422）
        const type = regular.addedDateExceptionType();
        if (mode === 'replace') {
            // 足す日だけ期間を見る（今ある行は、期間の外でもそのまま残せる）
            const { startDate, endDate } = regular.props.rule;
            const outside = toAdd.filter(
                (d) =>
                    (startDate !== null && d < startDate) ||
                    (endDate !== null && d > endDate),
            );
            if (outside.length > 0) {
                rejectDates('ダイヤの期間の外の日付です', outside, ctx);
            }
            const drop = new Set(toDrop);
            regular.replaceRows(
                [
                    ...regular.props.rows.filter((r) => !drop.has(r.date)),
                    ...toAdd.map((date) => ({ date, exceptionType: type })),
                ].sort((a, b) =>
                    a.date < b.date ? -1 : a.date > b.date ? 1 : 0,
                ),
            );
        } else if (mode === 'add') {
            const { startDate, endDate } = regular.props.rule;
            const outside = dates.filter(
                (d) =>
                    (startDate !== null && d < startDate) ||
                    (endDate !== null && d > endDate),
            );
            if (outside.length > 0) {
                rejectDates('ダイヤの期間の外の日付です', outside, ctx);
            }
            regular.replaceRows(
                [
                    ...regular.props.rows,
                    ...dates.map((date) => ({ date, exceptionType: type })),
                ].sort((a, b) =>
                    a.date < b.date ? -1 : a.date > b.date ? 1 : 0,
                ),
            );
        } else {
            const drop = new Set(dates);
            regular.replaceRows(
                regular.props.rows.filter((r) => !drop.has(r.date)),
            );
        }
        return finalize(work, { targetSpecialId: null });
    }

    const sp = special as SpecialCalendar;
    const next =
        mode === 'replace'
            ? [...dates]
            : mode === 'add'
              ? [...sp.props.operatingDates, ...dates]
              : sp.props.operatingDates.filter((d) => !dates.includes(d));
    if (next.length === 0) {
        throw new UseCaseError(
            '運転日をすべては外せません。臨時ダイヤを消してください',
            ctx,
        );
    }
    sp.update({
        operatingDates: next,
        parents: sp.props.parentIds.map((id) => findRegular(snapshot, id)),
    });
    assertNoCrossModeClash(
        snapshot,
        sp,
        snapshot.operationNumbers.get(calendarId) ?? [],
    );
    return finalize(work, { targetSpecialId: calendarId });
}

/** 組を親に持つ臨時の期間を、親から計算し直す（spec 7.15） */
function recomputeSpecialPeriods(
    work: Work,
    parentIds: ReadonlySet<string>,
): void {
    for (const s of work.specials.values()) {
        if (!s.props.parentIds.some((id) => parentIds.has(id))) continue;
        s.update({
            parents: s.props.parentIds.map((id) =>
                findRegular(work.snapshot, id),
            ),
        });
    }
}

/** 臨時・運休日つきの書き込みにまたがる決まり（spec 2・3）。I/O を持たない */
export class TimetablePolicy {
    private constructor() {}

    static createSpecial(
        snapshot: TimetableSnapshot,
        input: {
            calendarName: string;
            parentCalendarIds: string[];
            operationMode: OperationMode;
            operatingDates: string[];
        },
    ): { special: SpecialCalendar; changes: TimetableChanges } {
        const work = begin(snapshot);
        const parents = input.parentCalendarIds.map((id) =>
            findRegular(snapshot, id),
        );
        if (parents.length === 0) {
            throw new UseCaseError('臨時カレンダーには親の定期が要ります', {});
        }
        const special = SpecialCalendar.create({
            serviceId: parents[0].props.serviceId,
            calendarName: input.calendarName,
            parents,
            operationMode: input.operationMode,
            operatingDates: input.operatingDates,
        });
        work.specials.set(special.id.value, special);
        const changes = finalize(work, {
            targetSpecialId: special.id.value,
            extraSaved: [special],
        });
        return { special, changes };
    }

    static updateSpecial(
        snapshot: TimetableSnapshot,
        id: string,
        patch: SpecialPatch,
    ): TimetableChanges {
        const work = begin(snapshot);
        const special = findSpecial(work, id);
        if (
            patch.operationMode !== undefined &&
            patch.operationMode !== special.props.operationMode &&
            (snapshot.operationNumbers.get(id) ?? []).length > 0
        ) {
            throw new UseCaseError(
                '運用が残っている臨時は、運用の扱いを替えられません。先に運用を消してください',
                {
                    calendarId: id,
                    from: special.props.operationMode,
                    to: patch.operationMode,
                },
            );
        }
        if (
            patch.parentCalendarIds !== undefined &&
            special.props.operationMode === 'replace' &&
            (snapshot.operationNumbers.get(id) ?? []).length > 0 &&
            !sameSet(patch.parentCalendarIds, special.props.parentIds)
        ) {
            throw new UseCaseError(
                '運用が残っている置き換えの臨時は、親を替えられません。先に運用を消してください',
                { calendarId: id, parentCalendarIds: patch.parentCalendarIds },
            );
        }
        // 追加の臨時の運用番号が、新しい親の運用番号と同じになる付け替えは拒む
        // （親の運用番号は snapshot.operationNumbers に親の id で入っている）
        const ownNumbers = snapshot.operationNumbers.get(id) ?? [];
        if (
            patch.parentCalendarIds !== undefined &&
            special.props.operationMode === 'append' &&
            ownNumbers.length > 0
        ) {
            const parentNumbers = new Set(
                patch.parentCalendarIds.flatMap(
                    (pid) => snapshot.operationNumbers.get(pid) ?? [],
                ),
            );
            const clash = ownNumbers.find((n) => parentNumbers.has(n));
            if (clash !== undefined) {
                throw new UseCaseError(
                    '運用番号が新しい親の定期の運用番号と同じになるため、親を付け替えられません',
                    { calendarId: id, operationNumber: clash },
                );
            }
        }
        special.update({
            calendarName: patch.calendarName,
            operationMode: patch.operationMode,
            operatingDates: patch.operatingDates,
            parents: patch.parentCalendarIds?.map((pid) =>
                findRegular(snapshot, pid),
            ),
        });
        // 運転日を替えたら、新しい日に有効な逆の扱いの臨時と運用番号が重ならないかを見る
        if (patch.operatingDates !== undefined) {
            assertNoCrossModeClash(snapshot, special, ownNumbers);
        }
        return finalize(work, { targetSpecialId: id });
    }

    static deleteSpecial(
        snapshot: TimetableSnapshot,
        id: string,
        usage: { tripCount: number; sightingCount: number },
    ): TimetableChanges {
        const work = begin(snapshot);
        const special = findSpecial(work, id);
        if (usage.tripCount > 0) {
            throw new UseCaseError('列車が残っている臨時は消せません', {
                calendarId: id,
                ...usage,
            });
        }
        // 運用（と写した運用の行）はいっしょに消す。目撃が付いた運用だけは消せない
        if (usage.sightingCount > 0) {
            throw new UseCaseError(
                '目撃が残っている運用がある臨時は消せません',
                { calendarId: id, ...usage },
            );
        }
        work.deletedSpecialIds.add(id);
        for (const a of work.tripAssign.values()) a.sources.delete(id);
        return finalize(work, {
            targetSpecialId: null,
            extraDeleted: [special],
        });
    }

    static setReplacedTrips(
        snapshot: TimetableSnapshot,
        specialId: string,
        tripIds: string[],
        /** この臨時自身の運用が trip_operation_lists で指している列車（渡した列車のうち） */
        ownOperationTripIds: ReadonlySet<string> = new Set(),
    ): TimetableChanges {
        const work = begin(snapshot);
        const special = findSpecial(work, specialId);
        const wanted = new Set(tripIds);
        for (const tripId of wanted) {
            if (ownOperationTripIds.has(tripId)) {
                throw new UseCaseError(
                    'この臨時の運用が割り当てられている列車は、置き換えの対象にできません。先に運用の割り当てを外してください',
                    { tripId, specialId },
                );
            }
            if (!snapshot.tripCalendarIds.has(tripId)) {
                throw new UseCaseError('列車が見つかりません', { tripId });
            }
            const a = work.tripAssign.get(tripId);
            if (!a) {
                const calendarId = snapshot.tripCalendarIds.get(tripId);
                if (calendarId !== undefined && work.specials.has(calendarId)) {
                    throw new UseCaseError(
                        '定期か運休日つきの列車だけを置き換えの対象にできます',
                        { tripId, calendarId },
                    );
                }
                // スナップショットは臨時の親の定期とその子だけを読む。ここに来るのは、
                // それ以外の定期（臨時の親ではない）か、読んでいない臨時の列車
                throw new UseCaseError(
                    '列車の定期ダイヤが、この臨時の親の定期ではありません',
                    { tripId, specialId, calendarId },
                );
            }
            if (!special.props.parentIds.includes(a.parentId)) {
                throw new UseCaseError(
                    '列車の親の定期が、臨時の親に入っていません',
                    { tripId, specialId, parentId: a.parentId },
                );
            }
        }
        for (const [tripId, a] of work.tripAssign) {
            if (wanted.has(tripId)) a.sources.add(specialId);
            else a.sources.delete(specialId);
        }
        return finalize(work, { targetSpecialId: specialId });
    }

    /** 定期の行か臨時の運転日に、日付をまとめて足す（定期は type を API が決める） */
    static addDates(
        snapshot: TimetableSnapshot,
        input: { calendarId: string; dates: string[] },
    ): TimetableChanges {
        return changeDates(snapshot, input, 'add');
    }

    /** 定期の行か臨時の運転日から、日付をまとめて消す */
    static removeDates(
        snapshot: TimetableSnapshot,
        input: { calendarId: string; dates: string[] },
    ): TimetableChanges {
        return changeDates(snapshot, input, 'remove');
    }

    /**
     * 定期の行か臨時の運転日を、渡した一覧どおりにする（足す日・消す日を 1 回で適用し、
     * 書き終えた後の状態を 1 回だけ検査する）
     */
    static replaceDates(
        snapshot: TimetableSnapshot,
        input: { calendarId: string; dates: string[] },
    ): TimetableChanges {
        return changeDates(snapshot, input, 'replace');
    }

    /** 臨時に運用を足す。運用の id は呼び出し側が振る */
    static addOperations(
        snapshot: TimetableSnapshot,
        input: { specialId: string; operationNumbers: string[] },
    ): TimetableChanges {
        const sp = snapshot.specials.find(
            (s) => s.id.value === input.specialId,
        );
        if (!sp) {
            throw new UseCaseError('臨時のカレンダーが見つかりません', {
                calendarId: input.specialId,
            });
        }
        if (sp.props.operationMode === 'none') {
            throw new UseCaseError('運用を持たない臨時には運用を足せません', {
                calendarId: input.specialId,
            });
        }
        const existing = snapshot.operationNumbers.get(input.specialId) ?? [];
        const seen = new Set(existing);
        for (const n of input.operationNumbers) {
            if (seen.has(n)) {
                throw new UseCaseError(
                    '同じ臨時の中で運用番号が重なっています',
                    {
                        calendarId: input.specialId,
                        operationNumber: n,
                    },
                );
            }
            seen.add(n);
        }
        if (sp.props.operationMode === 'append') {
            const parentNumbers = new Set(
                sp.props.parentIds.flatMap(
                    (pid) => snapshot.operationNumbers.get(pid) ?? [],
                ),
            );
            for (const n of input.operationNumbers) {
                if (parentNumbers.has(n)) {
                    throw new UseCaseError(
                        '親の定期と同じ運用番号は、追加の臨時には使えません',
                        { calendarId: input.specialId, operationNumber: n },
                    );
                }
            }
        }
        assertNoCrossModeClash(snapshot, sp, [...seen]);
        // 足したあとの番号で、append どうしの重なりも見る
        const merged = new Map(snapshot.operationNumbers);
        merged.set(input.specialId, [...seen]);
        const work = begin({ ...snapshot, operationNumbers: merged });
        const changes = finalize(work, { targetSpecialId: input.specialId });
        return {
            ...changes,
            touchedCalendarIds: [
                ...new Set([
                    ...changes.touchedCalendarIds,
                    ...sp.props.parentIds,
                ]),
            ],
            operationsToCreate: input.operationNumbers.map((n) => ({
                calendarId: input.specialId,
                operationNumber: n,
            })),
        };
    }

    /** 定期に運用を足す。運用の id は呼び出し側が振る */
    static addRegularOperations(
        snapshot: TimetableSnapshot,
        input: { regularId: string; operationNumbers: string[] },
    ): TimetableChanges {
        const regular = findRegular(snapshot, input.regularId);
        const seen = new Set(snapshot.operationNumbers.get(regular.id.value));
        const dup: string[] = [];
        for (const n of input.operationNumbers) {
            if (seen.has(n)) dup.push(n);
            seen.add(n);
        }
        if (dup.length > 0) {
            throw new UseCaseError(
                `同じダイヤの中で運用番号が重なっています: ${[...new Set(dup)].join(', ')}`,
                { calendarId: input.regularId },
            );
        }
        const children = snapshot.specials.filter((s) =>
            s.props.parentIds.includes(input.regularId),
        );
        const clash = new Set(
            children
                .filter((s) => s.props.operationMode === 'append')
                .flatMap(
                    (s) => snapshot.operationNumbers.get(s.id.value) ?? [],
                ),
        );
        const clashed = input.operationNumbers.filter((n) => clash.has(n));
        if (clashed.length > 0) {
            throw new UseCaseError(
                `追加の臨時ダイヤと同じ運用番号は、親の定期ダイヤには足せません: ${clashed.join(', ')}`,
                { calendarId: input.regularId },
            );
        }
        return {
            saved: [],
            deleted: [],
            tripMoves: [],
            touchedCalendarIds: [
                ...new Set([
                    input.regularId,
                    ...children.map((s) => s.id.value),
                ]),
            ],
            operationsToCreate: input.operationNumbers.map((n) => ({
                calendarId: input.regularId,
                operationNumber: n,
            })),
        };
    }

    /**
     * 定期か臨時の運用をまとめて消す。1 つでも列車か目撃が残っていれば何も消さずに断る。
     * 運用がそのカレンダーのものかは呼び出し側が確かめる
     */
    static removeOperations(
        snapshot: TimetableSnapshot,
        input: { calendarId: string; operations: OperationUsage[] },
    ): TimetableChanges {
        const { calendarId } = input;
        const regular = snapshot.regulars.find(
            (r) => r.id.value === calendarId,
        );
        const special = regular
            ? undefined
            : snapshot.specials.find((s) => s.id.value === calendarId);
        if (!regular && !special) {
            throw new UseCaseError(
                '運用を消せるのは定期ダイヤと臨時ダイヤだけです',
                { calendarId },
            );
        }
        const used = input.operations.filter(
            (o) => o.tripOperationListCount > 0 || o.sightingCount > 0,
        );
        if (used.length > 0) {
            throw new UseCaseError(
                `列車か目撃が残っている運用は削除できません: ${used.map((o) => o.operationNumber).join(', ')}`,
                { calendarId },
            );
        }
        const related = special
            ? special.props.parentIds
            : snapshot.specials
                  .filter((s) => s.props.parentIds.includes(calendarId))
                  .map((s) => s.id.value);
        return {
            saved: [],
            deleted: [],
            tripMoves: [],
            touchedCalendarIds: [...new Set([calendarId, ...related])],
            operationIdsToDelete: input.operations.map((o) => o.operationId),
        };
    }

    /** 親の定期の運用を、同じ番号で臨時へ写す指示を返す（replace で運用が空のときだけ） */
    static copyParentOperations(
        snapshot: TimetableSnapshot,
        input: { specialId: string },
    ): TimetableChanges {
        const work = begin(snapshot);
        const sp = findSpecial(work, input.specialId);
        if (sp.props.operationMode !== 'replace') {
            throw new UseCaseError(
                '親から運用を写せるのは、置き換えの臨時だけです',
                {
                    calendarId: input.specialId,
                    operationMode: sp.props.operationMode,
                },
            );
        }
        if ((snapshot.operationNumbers.get(input.specialId) ?? []).length > 0) {
            throw new UseCaseError(
                '運用が既にある臨時には写せません。先に運用を消してください',
                { calendarId: input.specialId },
            );
        }
        const [parentId] = sp.props.parentIds;
        if (sp.props.parentIds.length !== 1 || parentId === undefined) {
            throw new UnexpectedError(
                '置き換えの臨時の親が 1 つではありません',
                { calendarId: input.specialId, parentIds: sp.props.parentIds },
            );
        }
        const changes = finalize(work, { targetSpecialId: input.specialId });
        return {
            ...changes,
            touchedCalendarIds: [
                ...new Set([
                    ...changes.touchedCalendarIds,
                    ...sp.props.parentIds,
                ]),
            ],
            operationCopy: {
                fromCalendarId: parentId,
                toCalendarId: input.specialId,
            },
        };
    }

    /** 今の組の次の改正（平日・土休日の新しい 2 行）を作る */
    static createRevision(
        snapshot: TimetableSnapshot,
        input: {
            currentIds: PairIds;
            startDate: string;
            today: string;
            copyOperations: boolean;
            copyHolidays: boolean;
        },
    ): { changes: TimetableChanges; revision: RevisionOutcome } {
        const { startDate } = input;
        if (startDate <= input.today) {
            throw new UseCaseError(
                '改正の始まりの日は今日より後にしてください',
                {
                    startDate,
                },
            );
        }
        assertSamePair(
            findCurrentPair(snapshot.regulars),
            input.currentIds,
            '今の組が変わっています。開き直してください',
        );
        const current = pairOf(snapshot, input.currentIds);
        for (const r of [current.weekday, current.holiday]) {
            const start = r.props.rule.startDate;
            if (start !== null && startDate <= start) {
                throw new UseCaseError(
                    '改正の始まりの日は、今の組の始まりの日より後にしてください',
                    { calendarId: r.id.value, startDate },
                );
            }
            if (r.props.rule.endDate !== null) {
                throw new UseCaseError(
                    '今の組に終わりの日が入っているため、改正を作れません',
                    { calendarId: r.id.value },
                );
            }
        }
        const work = begin(snapshot);
        const makeNext = (from: RegularCalendar): RegularCalendar =>
            RegularCalendar.create({
                serviceId: from.props.serviceId,
                calendarName: from.props.calendarName,
                rule: { ...from.props.rule, startDate, endDate: null },
                rows: input.copyHolidays
                    ? from.props.rows
                          .filter((r) => r.date >= startDate)
                          .map((r) => ({ ...r }))
                    : [],
            });
        const created = [makeNext(current.weekday), makeNext(current.holiday)];
        const ended = [current.weekday, current.holiday];
        const dayBefore = previousDay(startDate);
        for (const r of ended) r.changeEndDate(dayBefore);

        const parentIds = new Set(ended.map((r) => r.id.value));
        recomputeSpecialPeriods(work, parentIds);

        const changes = finalize(work, {
            targetSpecialId: null,
            extraSaved: created,
        });
        if (input.copyOperations) {
            changes.operationsToCreate = ended.flatMap((from, i) =>
                (snapshot.operationNumbers.get(from.id.value) ?? []).map(
                    (n) => ({
                        calendarId: created[i].id.value,
                        operationNumber: n,
                    }),
                ),
            );
        }
        const copiedHolidayDates = sortedUnique(
            created.flatMap((r) => r.props.rows.map((x) => x.date)),
        );
        if (input.copyHolidays) {
            changes.calendarDateMemoCopies = ended
                .map((from, i) => ({
                    fromCalendarId: from.id.value,
                    toCalendarId: created[i].id.value,
                    dates: created[i].props.rows.map((x) => x.date).sort(),
                }))
                .filter((c) => c.dates.length > 0);
        }
        return { changes, revision: { created, ended, copiedHolidayDates } };
    }

    /** 改正の始まりの日を動かす（新しい組の start_date と前の組の end_date が一緒に動く） */
    static moveRevision(
        snapshot: TimetableSnapshot,
        input: {
            latestIds: PairIds;
            previousIds: PairIds;
            from: string;
            to: string;
            today: string;
        },
    ): { changes: TimetableChanges; revision: RevisionOutcome } {
        const { from, to } = input;
        if (from <= input.today || to <= input.today) {
            throw new UseCaseError(
                '改正の日を動かせるのは、動かす前と後のどちらも今日より後のときだけです',
                { from, to },
            );
        }
        if (to === from) {
            throw new UseCaseError('動かす先が今の日と同じです', { from, to });
        }
        const found = findRevision(snapshot.regulars, from);
        assertSamePair(
            found.latest,
            input.latestIds,
            '新しい組が変わっています。開き直してください',
        );
        assertSamePair(
            found.previous,
            input.previousIds,
            '前の組が変わっています。開き直してください',
        );
        const { latest, previous } = found;
        for (const r of [previous.weekday, previous.holiday]) {
            const start = r.props.rule.startDate;
            if (start !== null && to <= start) {
                throw new UseCaseError(
                    '動かす先は、前の組の始まりの日より後にしてください',
                    { calendarId: r.id.value, to },
                );
            }
        }
        const work = begin(snapshot);
        const newer = [latest.weekday, latest.holiday];
        const older = [previous.weekday, previous.holiday];
        const copies: NonNullable<TimetableChanges['calendarDateMemoCopies']> =
            [];
        const copiedDates: string[] = [];
        for (let i = 0; i < 2; i++) {
            newer[i].changeStartDate(to);
            older[i].changeEndDate(previousDay(to));
            if (to < from) {
                const have = new Set(newer[i].props.rows.map((r) => r.date));
                const add = older[i].props.rows.filter(
                    (r) => r.date >= to && r.date < from && !have.has(r.date),
                );
                if (add.length > 0) {
                    newer[i].replaceRows(
                        [...newer[i].props.rows, ...add].sort((a, b) =>
                            a.date < b.date ? -1 : a.date > b.date ? 1 : 0,
                        ),
                    );
                    copies.push({
                        fromCalendarId: older[i].id.value,
                        toCalendarId: newer[i].id.value,
                        dates: add.map((r) => r.date).sort(),
                    });
                    copiedDates.push(...add.map((r) => r.date));
                }
            }
            if (to > from) {
                // 後ろへ動かすと [from, to) は前の組になる。新しい組にだけある祝日を前の組へ写す
                const have = new Set(older[i].props.rows.map((r) => r.date));
                const type = older[i].addedDateExceptionType();
                const add = newer[i].props.rows
                    .filter(
                        (r) =>
                            r.date >= from && r.date < to && !have.has(r.date),
                    )
                    .map((r) => ({ date: r.date, exceptionType: type }));
                if (add.length > 0) {
                    older[i].replaceRows(
                        [...older[i].props.rows, ...add].sort((a, b) =>
                            a.date < b.date ? -1 : a.date > b.date ? 1 : 0,
                        ),
                    );
                    copies.push({
                        fromCalendarId: newer[i].id.value,
                        toCalendarId: older[i].id.value,
                        dates: add.map((r) => r.date).sort(),
                    });
                    copiedDates.push(...add.map((r) => r.date));
                }
            }
        }
        recomputeSpecialPeriods(
            work,
            new Set([...newer, ...older].map((r) => r.id.value)),
        );
        const changes = finalize(work, { targetSpecialId: null });
        if (copies.length > 0) changes.calendarDateMemoCopies = copies;
        return {
            changes,
            revision: {
                created: newer,
                ended: older,
                copiedHolidayDates: sortedUnique(copiedDates),
            },
        };
    }

    /** まだ始まっていない改正を取り消す（新しい組を消し、前の組の end_date を NULL に戻す） */
    static cancelRevision(
        snapshot: TimetableSnapshot,
        input: {
            latestIds: PairIds;
            previousIds: PairIds;
            startDate: string;
            today: string;
            usage: {
                tripCount: number;
                tripOperationListCount: number;
                sightingCount: number;
            };
        },
    ): TimetableChanges {
        const { startDate, usage } = input;
        if (startDate <= input.today) {
            throw new UseCaseError('すでに始まっている改正は取り消せません', {
                startDate,
            });
        }
        const found = findRevision(snapshot.regulars, startDate);
        assertSamePair(
            found.latest,
            input.latestIds,
            '新しい組が変わっています。開き直してください',
        );
        assertSamePair(
            found.previous,
            input.previousIds,
            '前の組が変わっています。開き直してください',
        );
        if (usage.tripCount > 0) {
            throw new UseCaseError('列車が残っている改正は取り消せません', {
                startDate,
                tripCount: usage.tripCount,
            });
        }
        const doomed = [found.latest.weekday, found.latest.holiday];
        const doomedIds = new Set(doomed.map((r) => r.id.value));
        if (
            snapshot.specials.some((s) =>
                s.props.parentIds.some((id) => doomedIds.has(id)),
            ) ||
            snapshot.cancellables.some((c) => doomedIds.has(c.props.parentId))
        ) {
            throw new UseCaseError(
                '臨時ダイヤか運休日つきのダイヤが残っている改正は取り消せません',
                { startDate },
            );
        }
        if (usage.sightingCount > 0) {
            throw new UseCaseError('目撃が残っている改正は取り消せません', {
                startDate,
                sightingCount: usage.sightingCount,
            });
        }
        if (usage.tripOperationListCount > 0) {
            throw new UseCaseError(
                '運用の割り当てが残っている改正は取り消せません',
                {
                    startDate,
                    tripOperationListCount: usage.tripOperationListCount,
                },
            );
        }
        const work = begin(snapshot);
        found.previous.weekday.changeEndDate(null);
        found.previous.holiday.changeEndDate(null);
        recomputeSpecialPeriods(
            work,
            new Set([
                found.previous.weekday.id.value,
                found.previous.holiday.id.value,
            ]),
        );
        return finalize(work, { targetSpecialId: null, extraDeleted: doomed });
    }
}

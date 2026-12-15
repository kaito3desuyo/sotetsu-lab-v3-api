import { UseCaseError } from '../../../core/classes/custom-error.js';
import { UnexpectedError } from '../../../core/classes/unexpected-error.js';
import type { OperationMode } from './calendar-kind.js';
import type { CalendarDateRow } from './calendar-rule.js';
import {
    CancellableCalendar,
    type Calendar,
    type RegularCalendar,
    SpecialCalendar,
} from './calendar.domain.js';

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

    static replaceRegularRows(
        snapshot: TimetableSnapshot,
        regularId: string,
        rows: CalendarDateRow[],
    ): TimetableChanges {
        const work = begin(snapshot);
        findRegular(snapshot, regularId).replaceRows(rows);
        return finalize(work, { targetSpecialId: null });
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

    /** 臨時の運用を 1 つ消す。その運用が臨時のものかは呼び出し側が確かめる */
    static removeOperation(
        snapshot: TimetableSnapshot,
        input: {
            specialId: string;
            operationId: string;
            usage: { tripOperationListCount: number; sightingCount: number };
        },
    ): TimetableChanges {
        const work = begin(snapshot);
        const sp = findSpecial(work, input.specialId);
        if (
            input.usage.tripOperationListCount > 0 ||
            input.usage.sightingCount > 0
        ) {
            throw new UseCaseError(
                '運用の割り当てか目撃が残っている運用は消せません',
                {
                    calendarId: input.specialId,
                    operationId: input.operationId,
                    ...input.usage,
                },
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
            operationIdsToDelete: [input.operationId],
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
}

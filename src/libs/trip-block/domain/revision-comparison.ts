export interface RevisionTrip {
    tripId: string;
    tripNumber: string;
    tripDirection: number;
    tripBlockId: string;
    firstStationId: string | null;
    firstDays: number | null; // 1 始まり
    firstTime: string | null; // 'HH:mm:ss'
    contentKey: string; // 同じ内容なら同じ値
}

export type RevisionGroupStatus =
    'remaining' | 'partial' | 'dismissed' | 'same' | 'changed';

export interface RevisionPairing {
    previousTripId: string;
    currentTripId: string | null;
    isSame: boolean | null;
    dismissed: boolean;
}

export interface RevisionGroup {
    tripBlockId: string;
    tripDirection: number; // 始発がいちばん早い列車の向き
    status: RevisionGroupStatus;
    trips: RevisionPairing[]; // 始発の早い順
}

// 始発の時刻を秒にする。無ければ null
const startSeconds = (trip: RevisionTrip): number | null => {
    if (trip.firstDays === null || trip.firstTime === null) return null;
    const [h, m, s] = trip.firstTime.split(':').map(Number);
    return (trip.firstDays - 1) * 86400 + h * 3600 + m * 60 + (s ?? 0);
};

// 始発の早い順、時刻が無いものは最後、同じなら id の順
const compareByStart = (a: RevisionTrip, b: RevisionTrip): number => {
    const sa = startSeconds(a);
    const sb = startSeconds(b);
    if (sa !== sb) {
        if (sa === null) return 1;
        if (sb === null) return -1;
        return sa - sb;
    }
    return a.tripId < b.tripId ? -1 : a.tripId > b.tripId ? 1 : 0;
};

const timeDiff = (a: RevisionTrip, b: RevisionTrip): number => {
    const sa = startSeconds(a);
    const sb = startSeconds(b);
    return sa === null || sb === null ? Infinity : Math.abs(sa - sb);
};

// tsconfig の lib に Map.groupBy が無いため自前で束ねる
const groupBy = <T>(
    items: readonly T[],
    keyOf: (item: T) => string,
): Map<string, T[]> => {
    const map = new Map<string, T[]>();
    for (const item of items) {
        const key = keyOf(item);
        const list = map.get(key);
        if (list) list.push(item);
        else map.set(key, [item]);
    }
    return map;
};

const compareText = (a: string, b: string): number =>
    a < b ? -1 : a > b ? 1 : 0;

// 同じ番号・向きの列車どうしを 3 段で組にする。戻り値は前の id から新しい列車
const pairTrips = (
    previous: RevisionTrip[],
    current: RevisionTrip[],
): Map<string, RevisionTrip> => {
    const pairs = new Map<string, RevisionTrip>();
    const freePrevious = new Set(previous);
    const freeCurrent = new Set(current);

    const run = (
        isCandidate: (p: RevisionTrip, c: RevisionTrip) => boolean,
        byDiff: boolean,
    ) => {
        const candidates: [RevisionTrip, RevisionTrip][] = [];
        for (const p of freePrevious) {
            for (const c of freeCurrent) {
                if (isCandidate(p, c)) candidates.push([p, c]);
            }
        }
        candidates.sort(([pa, ca], [pb, cb]) => {
            if (byDiff) {
                const d = timeDiff(pa, ca);
                const e = timeDiff(pb, cb);
                if (d !== e) return d < e ? -1 : 1;
            }
            return (
                compareByStart(pa, pb) ||
                compareText(pa.tripId, pb.tripId) ||
                compareText(ca.tripId, cb.tripId)
            );
        });
        for (const [p, c] of candidates) {
            if (!freePrevious.has(p) || !freeCurrent.has(c)) continue;
            pairs.set(p.tripId, c);
            freePrevious.delete(p);
            freeCurrent.delete(c);
        }
    };

    run((p, c) => p.contentKey === c.contentKey, false);
    run(
        (p, c) =>
            p.firstStationId !== null && p.firstStationId === c.firstStationId,
        true,
    );
    run(() => true, true);
    return pairs;
};

export function compareRevision(params: {
    previous: readonly RevisionTrip[];
    current: readonly RevisionTrip[];
    dismissedTripIds: ReadonlySet<string>;
}): { groups: RevisionGroup[]; addedTripIds: string[] } {
    const { previous, current, dismissedTripIds } = params;
    const keyOf = (t: RevisionTrip) =>
        `${t.tripNumber}\u0000${t.tripDirection}`;

    const previousByKey = groupBy(previous, keyOf);
    const currentByKey = groupBy(current, keyOf);

    const pairs = new Map<string, RevisionTrip>();
    const matchedCurrentIds = new Set<string>();
    for (const [key, prevTrips] of previousByKey) {
        const result = pairTrips(prevTrips, currentByKey.get(key) ?? []);
        for (const [prevId, cur] of result) {
            pairs.set(prevId, cur);
            matchedCurrentIds.add(cur.tripId);
        }
    }

    const byBlock = groupBy(previous, (t) => t.tripBlockId);
    const groups: { first: RevisionTrip; group: RevisionGroup }[] = [];
    for (const [tripBlockId, blockTrips] of byBlock) {
        const sorted = [...blockTrips].sort(compareByStart);
        const trips: RevisionPairing[] = sorted.map((p) => {
            const c = pairs.get(p.tripId);
            return {
                previousTripId: p.tripId,
                currentTripId: c?.tripId ?? null,
                isSame: c ? c.contentKey === p.contentKey : null,
                dismissed: !c && dismissedTripIds.has(p.tripId),
            };
        });
        const neither = trips.filter((t) => !t.currentTripId && !t.dismissed);
        let status: RevisionGroupStatus;
        if (neither.length === trips.length) status = 'remaining';
        else if (neither.length > 0) status = 'partial';
        else if (trips.some((t) => t.dismissed)) status = 'dismissed';
        else status = trips.every((t) => t.isSame) ? 'same' : 'changed';
        groups.push({
            first: sorted[0],
            group: {
                tripBlockId,
                tripDirection: sorted[0].tripDirection,
                status,
                trips,
            },
        });
    }
    groups.sort((a, b) => compareByStart(a.first, b.first));

    const addedTripIds = current
        .filter((t) => !matchedCurrentIds.has(t.tripId))
        .sort(compareByStart)
        .map((t) => t.tripId);

    return { groups: groups.map((g) => g.group), addedTripIds };
}

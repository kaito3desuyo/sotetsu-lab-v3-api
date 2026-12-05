import {
    compareSegmentsByTime,
    isMidDepotBoundary,
    ItineraryLink,
    ItineraryLinkRule,
    ItinerarySegment,
    partitionPoint,
} from '../../domain/itinerary-link-rule.domain.js';

/**
 * 車両の行程表の読み取り用モデル（spec 3.6）。区間の一覧から、車両 1 台ぶんの 1 日の行程を組み立てて引けるようにする。
 * 区間のつなぎ方（決まり 1 → 2 → 3）は domain の ItineraryLinkRule が決める。ここは索引と引く口だけ。
 */

/**
 * 受け持ち中 → 直前に終わった区間 → 最初の区間（時刻順の配列から選ぶ）。
 * アクティブな区間は半開区間 [startSeconds, endSeconds) を使用（到着時刻は次の区間に属する）
 */
function pickAt(
    sorted: ItinerarySegment[],
    seconds: number,
): ItinerarySegment | null {
    if (!sorted.length) return null;
    const active = sorted.find(
        (s) => s.startSeconds <= seconds && seconds < s.endSeconds,
    );
    if (active) return active;
    const ended = sorted.filter((s) => s.endSeconds <= seconds);
    return ended.length ? ended[ended.length - 1] : sorted[0];
}

/**
 * 目撃を結び付ける区間。受け持ち中 → 次に始まる → 直前に終わった（時刻順の配列から選ぶ）。
 * 先回りの入力（X を走っている最中に、次に受け持つ Y と入れる）を次の Y に付けるため、検索時刻用の pickAt と順を替える
 */
function pickForSighting(
    sorted: ItinerarySegment[],
    seconds: number,
): ItinerarySegment | null {
    if (!sorted.length) return null;
    const active = sorted.find(
        (s) => s.startSeconds <= seconds && seconds < s.endSeconds,
    );
    if (active) return active;
    const upcoming = sorted.find((s) => s.startSeconds > seconds);
    if (upcoming) return upcoming;
    return sorted[sorted.length - 1];
}

/** 1 本の行程（車両がたどる区間の連なり）。VehicleItineraryReadModel.create が作る */
export class VehicleItinerary {
    private readonly timeOrdered: ItinerarySegment[];
    private readonly runList: ItinerarySegment[][] = [];

    private constructor(private readonly chain: ItinerarySegment[]) {
        this.timeOrdered = [...chain].sort(compareSegmentsByTime);
        for (const s of chain) {
            const last = this.runList[this.runList.length - 1];
            if (last && last[0].operationNumber === s.operationNumber)
                last.push(s);
            else this.runList.push([s]);
        }
    }

    static create(chain: ItinerarySegment[]): VehicleItinerary {
        return new VehicleItinerary(chain);
    }

    /** つながり順の区間 */
    get segments(): ItinerarySegment[] {
        return this.chain;
    }

    /** この行程が受け持つ運番（重複なし） */
    operationNumbers(): string[] {
        return [...new Set(this.chain.map((s) => s.operationNumber))];
    }

    /** 運番が切り替わるまとまり（つながり順）。18K → 17K → 18K と戻る行程なら 3 つ。同じ配列を返す */
    runs(): ItinerarySegment[][] {
        return this.runList;
    }

    /** 区間が入っている枠 */
    runOf(segment: ItinerarySegment): ItinerarySegment[] | undefined {
        return this.runList.find((r) => r.includes(segment));
    }

    /** 時刻順の最後の区間 */
    get lastSegment(): ItinerarySegment | undefined {
        return this.timeOrdered[this.timeOrdered.length - 1];
    }

    /** その時刻に受け持っている区間 → 直前に終わった区間 → 最初の区間 */
    segmentAt(seconds: number): ItinerarySegment | null {
        return pickAt(this.timeOrdered, seconds);
    }
}

export class VehicleItineraryReadModel {
    private constructor(
        private readonly itineraryList: VehicleItinerary[],
        private readonly itineraryById: Map<string, VehicleItinerary>,
        private readonly next: Map<string, ItineraryLink>,
        private readonly previous: Map<string, ItineraryLink>,
        private readonly byOperation: Map<string, ItinerarySegment[]>,
        /** 区間の id → 同じ運番の時刻順の一覧の中の位置 */
        private readonly positionInOperation: Map<string, number>,
    ) {}

    static create(segments: ItinerarySegment[]): VehicleItineraryReadModel {
        const sorted = [...segments].sort(compareSegmentsByTime);
        const { next, previous } = ItineraryLinkRule.resolve(sorted);

        const byOperation = new Map<string, ItinerarySegment[]>();
        const positionInOperation = new Map<string, number>();
        for (const s of sorted) {
            if (!byOperation.has(s.operationNumber))
                byOperation.set(s.operationNumber, []);
            const list = byOperation.get(s.operationNumber)!;
            positionInOperation.set(s.id, list.length);
            list.push(s);
        }

        // 頭（前の無い区間）からたどる。輪になって頭の無いものは、いちばん早い区間で切る
        const itineraryList: VehicleItinerary[] = [];
        const itineraryById = new Map<string, VehicleItinerary>();
        const walk = (head: ItinerarySegment) => {
            const chain: ItinerarySegment[] = [];
            const inChain = new Set<string>();
            let cur: ItinerarySegment | undefined = head;
            while (cur && !itineraryById.has(cur.id) && !inChain.has(cur.id)) {
                inChain.add(cur.id);
                chain.push(cur);
                cur = next.get(cur.id)?.segment;
            }
            const itinerary = VehicleItinerary.create(chain);
            for (const s of chain) itineraryById.set(s.id, itinerary);
            itineraryList.push(itinerary);
        };
        for (const s of sorted)
            if (!previous.has(s.id) && !itineraryById.has(s.id)) walk(s);
        for (const s of sorted) if (!itineraryById.has(s.id)) walk(s);

        return new VehicleItineraryReadModel(
            itineraryList,
            itineraryById,
            next,
            previous,
            byOperation,
            positionInOperation,
        );
    }

    /** すべての行程 */
    all(): VehicleItinerary[] {
        return this.itineraryList;
    }

    /** すべての区間（行程ごと・つながり順） */
    segments(): ItinerarySegment[] {
        return this.itineraryList.flatMap((i) => i.segments);
    }

    /** 区間が入っている行程 */
    itineraryOf(segmentId: string): VehicleItinerary | undefined {
        return this.itineraryById.get(segmentId);
    }

    /** 区間の前後のつながり */
    linksOf(segmentId: string): {
        previous: ItineraryLink | null;
        next: ItineraryLink | null;
    } {
        return {
            previous: this.previous.get(segmentId) ?? null,
            next: this.next.get(segmentId) ?? null,
        };
    }

    /** その時刻にその運番を受け持っている区間 */
    segmentOfOperationAt(
        operationNumber: string,
        seconds: number,
    ): ItinerarySegment | null {
        return pickAt(this.byOperation.get(operationNumber) ?? [], seconds);
    }

    /**
     * その運番に、afterSeconds 以後・untilSeconds 以前に始まる区間（両端を含む。入庫の到着と出庫の発車が同じ時刻でも数える）があるか。
     * 入庫のあとの続き（出庫）がもう始まったかの判定。運番ごとの配列は時刻順なので二分探索する
     */
    hasSegmentOfOperationStartedBetween(
        operationNumber: string,
        afterSeconds: number,
        untilSeconds: number,
    ): boolean {
        const list = this.byOperation.get(operationNumber) ?? [];
        const i = partitionPoint(list, (s) => s.startSeconds < afterSeconds);
        return i < list.length && list[i].startSeconds <= untilSeconds;
    }

    /** 目撃（その時刻にその運番と入力された）を結び付ける区間 */
    segmentOfSightingAt(
        operationNumber: string,
        seconds: number,
    ): ItinerarySegment | null {
        return pickForSighting(
            this.byOperation.get(operationNumber) ?? [],
            seconds,
        );
    }

    /** その時刻にその運番を受け持っている区間の行程 */
    itineraryOfOperationAt(
        operationNumber: string,
        seconds: number,
    ): VehicleItinerary | undefined {
        const segment = this.segmentOfOperationAt(operationNumber, seconds);
        return segment ? this.itineraryOf(segment.id) : undefined;
    }

    /**
     * 途中入庫でつながらなかった、あとの行程。行程の最後の区間のすぐ次（同じ運番・時刻順）が出庫で、
     * その区間が行程の先頭のときだけ返す
     */
    depotSuccessorOf(
        itinerary: VehicleItinerary,
    ): VehicleItinerary | undefined {
        const last = itinerary.lastSegment;
        if (!last) return undefined;
        const list = this.byOperation.get(last.operationNumber) ?? [];
        const n = list[(this.positionInOperation.get(last.id) ?? -2) + 1];
        if (!n || !isMidDepotBoundary(last, n)) return undefined;
        const found = this.itineraryOf(n.id);
        return found?.segments[0] === n ? found : undefined;
    }

    /**
     * 途中出庫でつながらなかった、まえの行程。行程の先頭の区間のすぐ前（同じ運番・時刻順）が入庫で、
     * その区間が行程の最後（時刻順）のときだけ返す
     */
    depotPredecessorOf(
        itinerary: VehicleItinerary,
    ): VehicleItinerary | undefined {
        const first = itinerary.segments[0];
        if (!first) return undefined;
        const list = this.byOperation.get(first.operationNumber) ?? [];
        const i = this.positionInOperation.get(first.id) ?? -1;
        const p = i > 0 ? list[i - 1] : undefined;
        if (!p || !isMidDepotBoundary(p, first)) return undefined;
        const found = this.itineraryOf(p.id);
        return found?.lastSegment === p ? found : undefined;
    }
}

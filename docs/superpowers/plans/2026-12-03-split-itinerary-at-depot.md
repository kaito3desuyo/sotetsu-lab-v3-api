# 車両の行程を途中入出庫で区切る Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 決まり 3 が途中入出庫（入庫の列車のすぐ次が出庫の列車）をつながないようにし、リアルタイムのカードと過去の運用情報の割り当てが入出庫をまたがないようにする。

**Architecture:** 区切りの判定は `ItineraryLinkRule`（domain）の 1 か所に置く。区間に `depotIn`・`depotOut` を持たせ、`ItinerarySegmentQuery` が trips から引く。行程が区切られれば、`SightingCarryOver` の割り当て・写しは手を入れずに区切りに従う。編成カードだけ、入庫で行程が終わったあとに同じ運番が残っていれば不明を返す。

**Tech Stack:** NestJS 12 / TypeScript 6 / TypeORM 1.x / Vitest（SWC。サンドボックスの外で流す）

**Spec:** `docs/superpowers/specs/2026-12-03-split-itinerary-at-depot-design.md`

## Global Constraints

- 区切るのは決まり 3 だけ。決まり 1・2 のつながりは入出庫をまたいでも残す
- 判定は同じ運番の区間を時刻順に並べた隣り合う 2 つ（`list[i]`・`list[i+1]`）だけを見る: `list[i].depotIn && list[i + 1].depotOut` なら区切る
- `depotIn`・`depotOut` は `ItinerarySegment` の任意の項目（`?: boolean`）。`NextOperationPolicy` の仮の区間は渡さなくてよい
- 編成カードの不明: 検索の時刻が行程の最後の区間（時刻順）の終わり以後で、その区間が `depotIn`、かつそのダイヤの同じ運番に、その区間の終わりより後に始まる区間があるとき `null`。日の終わりの入庫は今のまま
- 相対 import に `.js`。`as any`・`@ts-ignore` は使わない
- テストは `npx vitest run <spec のパス>` をサンドボックスの外で流す
- コミットは Conventional Commits＋絵文字。ドメイン名は日本語（運用・目撃情報）。メッセージは `.context/commit-msg.txt` に書いて `git commit -F`、署名付き

## Review Focus

1. 入庫と出庫の両方の印が付いた列車（本番 331 本）: その列車の前後の隣り合う組ごとに判定する。`[A(in), B(in,out), C(out)]` なら A→B も B→C も区切る
2. 入庫の次が出庫でない所（本番 22 か所）: つなぐ（今のまま）
3. 決まり 2 で入庫の区間から別の運番の区間へつながっているとき: 決まり 2 が先に効くので、決まり 3 の区切りは関係しない
4. 入出庫の間（車庫にいる時間）の運用カード: `segmentOfOperationAt` は直前に終わった入庫の区間を返すので、入庫の前の割り当てを出す（今のまま）
5. 深夜 0:00〜4:00 をまたぐ運用の途中入出庫: 秒は鉄道日の 0 時からなので、比べ方は変わらない

---

### Task 1: 区間に入出庫の印を持たせ、決まり 3 で区切る

**Files:**
- Modify: `src/libs/operation/domain/itinerary-link-rule.domain.ts`（`ItinerarySegment` と決まり 3）
- Modify: `src/libs/operation/infrastructure/queries/itinerary-segment.query.ts`
- Test: `src/libs/operation/domain/itinerary-link-rule.domain.spec.ts`
- Test: `src/libs/operation/infrastructure/queries/itinerary-segment.query.spec.ts`

**Interfaces:**
- Produces: `ItinerarySegment.depotIn?: boolean`、`ItinerarySegment.depotOut?: boolean`。`export function isMidDepotBoundary(prev: ItinerarySegment, next: ItinerarySegment): boolean`（`itinerary-link-rule.domain.ts`。`!!prev.depotIn && !!next.depotOut`）

- [ ] **Step 1: 決まり 3 の失敗するテストを書く**（`itinerary-link-rule.domain.spec.ts` に `describe('決まり 3 と途中入出庫')`。既存の `seg`・`t`・`edges` を使う）

```ts
it('入庫の区間のすぐ次が同じ運番の出庫の区間なら、つながない', () => {
    const links = ItineraryLinkRule.resolve([
        seg('a', '59', { startSeconds: t('09:00'), endSeconds: t('11:31'), depotIn: true }),
        seg('b', '59', { startSeconds: t('16:15'), endSeconds: t('16:18'), depotOut: true }),
        seg('c', '59', { startSeconds: t('16:23'), endSeconds: t('17:03') }),
    ]);
    expect(edges(links)).toEqual({ b: 'c/3' });
});
it('入庫の次が出庫でなければ、今までどおりつなぐ', () => {
    const links = ItineraryLinkRule.resolve([
        seg('a', '59', { startSeconds: t('09:00'), endSeconds: t('11:31'), depotIn: true }),
        seg('b', '59', { startSeconds: t('16:15'), endSeconds: t('16:18') }),
    ]);
    expect(edges(links)).toEqual({ a: 'b/3' });
});
it('入庫と出庫の両方の印がある区間は、前とも後ともつながない', () => {
    const links = ItineraryLinkRule.resolve([
        seg('a', '59', { startSeconds: t('09:00'), endSeconds: t('10:00'), depotIn: true }),
        seg('b', '59', { startSeconds: t('12:00'), endSeconds: t('12:10'), depotIn: true, depotOut: true }),
        seg('c', '59', { startSeconds: t('15:00'), endSeconds: t('15:10'), depotOut: true }),
    ]);
    expect(edges(links)).toEqual({});
});
it('決まり 2 のつながりは、入出庫をまたいでも残す', () => {
    const links = ItineraryLinkRule.resolve([
        seg('a', '59', { startSeconds: t('09:00'), endSeconds: t('11:31'), depotIn: true, nextTripOperationListId: 'b' }),
        seg('b', '59', { startSeconds: t('16:15'), endSeconds: t('16:18'), depotOut: true }),
    ]);
    expect(edges(links)).toEqual({ a: 'b/2' });
});
```

- [ ] **Step 2: 流して落ちるのを見る**

Run: `npx vitest run src/libs/operation/domain/itinerary-link-rule.domain.spec.ts`
Expected: 1 本目と 3 本目が FAIL（`a: 'b/3'` が出る）。型エラーで落ちるなら Step 3 の型を先に足してから見る

- [ ] **Step 3: `ItinerarySegment` に `depotIn?`・`depotOut?` を足し、`isMidDepotBoundary` を書き、決まり 3 のループで `isMidDepotBoundary(list[i], list[i + 1])` なら `link` を呼ばない**。ファイル先頭のコメントの決まり 3 の説明にも「入庫の区間のすぐ次が出庫の区間ならつながない」を足す

- [ ] **Step 4: 流して通るのを見る**

Run: `npx vitest run src/libs/operation/domain/`
Expected: PASS（`next-operation-policy.domain.spec.ts` も通る）

- [ ] **Step 5: query の失敗するテストを書く**（`itinerary-segment.query.spec.ts` の既存の形に合わせ、`getRawMany` が `depotIn: true, depotOut: false` を返すとき、戻り値の区間が `depotIn: true, depotOut: false` を持つこと。`addSelect('trip.depotIn', 'depotIn')`・`addSelect('trip.depotOut', 'depotOut')` を呼ぶことも確かめる）

- [ ] **Step 6: 流して落ちるのを見る**

Run: `npx vitest run src/libs/operation/infrastructure/queries/itinerary-segment.query.spec.ts`
Expected: FAIL

- [ ] **Step 7: query に 2 つの `addSelect` を足し、戻り値に `depotIn: !!r.depotIn, depotOut: !!r.depotOut` を入れる**

- [ ] **Step 8: 流して通るのを見る**

Run: `npx vitest run src/libs/operation/`
Expected: PASS

- [ ] **Step 9: コミット**

メッセージ: `feat: :sparkles: 運用の行程を途中入出庫で区切る`

---

### Task 2: 割り当てが入出庫をまたがないことを押さえ、編成カードを不明にする

**Files:**
- Modify: `src/libs/operation/usecase/read-models/vehicle-itinerary.read-model.ts`
- Modify: `src/libs/operation-sighting/usecase/read-models/sighting-carry-over.read-model.ts`（`resolveForFormation`）
- Test: `src/libs/operation/usecase/read-models/vehicle-itinerary.read-model.spec.ts`
- Test: `src/libs/operation-sighting/usecase/read-models/sighting-carry-over.read-model.spec.ts`

**Interfaces:**
- Consumes: Task 1 の `depotIn`・`depotOut`
- Produces: `VehicleItineraryReadModel.hasLaterSegmentOfOperation(operationNumber: string, afterSeconds: number): boolean`（その運番に `startSeconds >= afterSeconds` の区間があるか。既存の `byOperation` を使う）

- [ ] **Step 1: 失敗するテストを書く**

`vehicle-itinerary.read-model.spec.ts`:
```ts
it('hasLaterSegmentOfOperation: 入庫のあとに同じ運番の区間があれば true、無ければ false', () => {
    const m = VehicleItineraryReadModel.create([
        seg({ id: 'a', operationNumber: '59', startSeconds: t('09:00'), endSeconds: t('11:31'), depotIn: true }),
        seg({ id: 'b', operationNumber: '59', startSeconds: t('16:15'), endSeconds: t('23:00'), depotOut: true, depotIn: true }),
    ]);
    expect(m.hasLaterSegmentOfOperation('59', t('11:31'))).toBe(true);
    expect(m.hasLaterSegmentOfOperation('59', t('23:00'))).toBe(false);
});
```

`sighting-carry-over.read-model.spec.ts` に `describe('SightingCarryOver（途中入出庫）')`。行程表は 59 を `a`（09:00〜11:31・depotIn）、`b`（16:15〜16:18・depotOut）、`c`（16:23〜23:00・depotIn）で作る:
```ts
it('入庫の前だけに目撃があれば、出庫のあとの運用カードは unsighted', () => {
    expect(SightingCarryOver.create(m).resolveForOperation({
        sightings: [sighting('s1', '59', '20104', '09:30')],
        operationNumber: '59', searchTime: at('17:00'),
    })).toBe('unsighted');
});
it('入出庫の間（車庫にいる時間）の運用カードは、入庫の前の目撃のまま', () => {
    const r = SightingCarryOver.create(m).resolveForOperation({
        sightings: [sighting('s1', '59', '20104', '09:30')],
        operationNumber: '59', searchTime: at('13:00'),
    });
    expect(r && r !== 'unsighted' ? r.sighting.id : r).toBe('s1');
});
it('出庫のあとに別の編成を目撃すれば、その編成が割り当たる', () => {
    const r = SightingCarryOver.create(m).resolveForOperation({
        sightings: [sighting('s1', '59', '20104', '09:30'), sighting('s2', '59', '20102', '16:57')],
        operationNumber: '59', searchTime: at('17:00'),
    });
    expect(r && r !== 'unsighted' ? r.sighting.id : r).toBe('s2');
});
it('入庫したあと、同じ運番がまだ残っていれば編成カードは不明', () => {
    expect(SightingCarryOver.create(m).resolveForFormation({
        sightings: [sighting('s1', '59', '20104', '09:30')],
        formationNumber: '20104', searchTime: at('13:00'),
    })).toBeNull();
});
it('日の終わりの入庫のあとは、編成カードは最後の運番のまま', () => {
    const r = SightingCarryOver.create(m).resolveForFormation({
        sightings: [sighting('s3', '59', '20102', '17:00')],
        formationNumber: '20102', searchTime: at('23:30'),
    });
    expect(r?.operationNumber).toBe('59');
});
it('過去の運用情報の写しは入出庫をまたがない', () => {
    // 59 の朝の区間 a から運番変更で 61 へ移る形を足し、a の目撃が 59 の夕方の枠に写らないこと
});
```
最後の 1 本は、59 の朝の区間 `a` の前に 58（`z`・`nextTripOperationListId: 'a'`）を置き、58 で目撃した編成の写しが `a` の枠にだけでき、`b`・`c` の枠にはできないことを `buildCarried` で確かめる形に書く（運番 58→59 の行程は `a` で終わる）。

- [ ] **Step 2: 流して落ちるのを見る**

Run: `npx vitest run src/libs/operation/usecase/read-models/vehicle-itinerary.read-model.spec.ts src/libs/operation-sighting/usecase/read-models/sighting-carry-over.read-model.spec.ts`
Expected: `hasLaterSegmentOfOperation` が無いので FAIL。「入庫したあと…編成カードは不明」が FAIL（59 が返る）。ほかの新しいテストは Task 1 の区切りだけで通ってよい（通ったら、区切りが効いている証拠として残す）

- [ ] **Step 3: `hasLaterSegmentOfOperation` を書き、`resolveForFormation` で、行程の時刻順の最後の区間を `last` として、`検索の秒 >= last.endSeconds && last.depotIn && this.itineraries.hasLaterSegmentOfOperation(last.operationNumber, last.endSeconds)` なら `null` を返す**。`VehicleItinerary` に時刻順の最後の区間を返す口が無ければ `get lastSegment(): ItinerarySegment | undefined` を足す

- [ ] **Step 4: 流して通るのを見る**

Run: `npx vitest run src/libs/operation src/libs/operation-sighting`
Expected: PASS（`sighting-carry-over.perf.spec.ts` も通る）

- [ ] **Step 5: コミット**

メッセージ: `feat: :sparkles: 入庫したあとの編成カードを不明にする`

---

### Task 3: ADR と手元の実データでの確認

**Files:**
- Create: `docs/adr/0022-itinerary-ends-at-mid-depot.md`

- [ ] **Step 1: ADR を書く**（題「行程は途中入出庫で終わる」。背景に設計書の割合の表、決定に Global Constraints の 1〜4 行目、結果に「出庫のあとの運用カードは目撃が無ければ unsighted」「入庫のあとの編成カードは不明」「人が入れた次の区間は残す（本番で 2 か所）」。natural-japanese で書き、yomiyasu で推敲する）

- [ ] **Step 2: 手元の api を本番の写しの DB で立てて確かめる**（DB が古ければ `npm run db:copy-from-prod`。写すかはユーザーに聞く）。59 などの途中入出庫のある運用で、`/v3/operation-sightings/time-cross-section` の答えが入庫の前と出庫の後で変わること、過去の日の `includeCarriedOver=true` の写しが入出庫をまたがないことを見る

Expected: 出庫のあとの時刻で、入庫の前だけに目撃がある運用は「実目撃なし」の形になる

- [ ] **Step 3: lint と型と全体のテスト**

Run: `npm run lint && npx tsc --noEmit -p tsconfig.json && npx vitest run`
Expected: すべて通る

- [ ] **Step 4: コミット**

メッセージ: `docs: :memo: 行程は途中入出庫で終わることを ADR に書く`

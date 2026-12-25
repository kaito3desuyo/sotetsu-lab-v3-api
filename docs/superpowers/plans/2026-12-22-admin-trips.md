# 管理の「列車」ページ（api）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 管理の「列車」ページの一覧とグループの窓のために、列車ごとの始発・終着だけを返す読み取りの口を 2 つ足す。

**Architecture:** trip-block モジュールに、要約の行を返す query（`TripSummaryQuery`）を足す。`TripBlockV3Service` が、今の `#expandCalendarIds`（臨時を含めない広げ方）でダイヤを広げてから query を呼ぶ。controller に `GET /trip-summaries` と `GET /:id/trip-summaries` を足す。書き込みの口は変えない。

**Tech Stack:** NestJS 12・TypeORM 1.x（`createQueryBuilder`）・Vitest + SWC・class-validator

**Spec:** client リポの `docs/superpowers/specs/2026-12-22-admin-trips-design.md`（branch feat/admin-trips）。api の章は「データ」の「api に足す口」。

## Global Constraints

- query は `createQueryBuilder` だけで書く。`repository.find`・`findOne` は使わない。
- 相対 import に `.js` を付ける（ESM）。`as any`・`@ts-ignore` は使わない。
- 権限は `@RBAC(Role.EDITOR, Role.MANAGER)`。
- 一覧の口の `Cache-Control` は `CACHE_CONTROL.TIMETABLE`。
- 対象のダイヤは `GET /v3/trip-blocks` が `includeSpecials` を付けないときと同じ広げ方（定期なら運休日つきの子も、臨時ならそのダイヤだけ）。
- テストはサンドボックスの外で流す（SWC）。`npm run test -- <名前>`。
- コミットは Conventional Commits＋絵文字・日本語・GPG 署名・メッセージは `.context/` のファイルから `-F`。ドメイン名は日本語（trip-block → 列車のブロック）。

## Review Focus

- 時刻が 1 行も無い列車: 行は返し、始発・終着の項目は null にする（落とさない）。Task 1 に spec を足す。
- 始発の行の `departure_time` が null（着時刻だけの行）: 始発の時刻は `departure` が無ければ `arrival` を使う。終着は `arrival` が無ければ `departure`。Task 1 に spec を足す。
- 日をまたぐ列車（`departure_days` が 2）: 並びは日数→時刻→列車番号の順。Task 1 の並びの spec に入れる。
- 同じブロックに向きやダイヤの違う列車がある: `groupSize` はブロックの全列車を数える。`/:id/trip-summaries` は向きやダイヤで絞らない。Task 1 に spec を足す。
- 存在しない、または列車の無いブロック id: `/:id/trip-summaries` は 200 で空の配列。Task 2 に spec を足す。

---

### Task 1: 要約の行を返す query

**Files:**
- Create: `src/libs/trip-block/usecase/dtos/trip-summary.dto.ts`
- Create: `src/libs/trip-block/infrastructure/queries/trip-summary.query.ts`
- Test: `src/libs/trip-block/infrastructure/queries/trip-summary.query.spec.ts`
- Modify: `src/libs/trip-block/trip-block.libs.module.ts`（または query を provide している module）に `TripSummaryQuery` を足す

**Interfaces:**
- Produces:
  ```ts
  export interface TripSummaryDto {
      tripId: string;
      tripNumber: string;
      tripBlockId: string;
      calendarId: string | null;
      tripDirection: number;
      tripClassId: string;
      tripClassName: string;
      tripClassColor: string;
      firstStationId: string | null;
      firstDays: number | null;
      firstTime: string | null;   // 'HH:mm:ss'
      lastStationId: string | null;
      lastDays: number | null;
      lastTime: string | null;
      groupSize: number;          // 同じ trip_block_id の列車の数
  }
  class TripSummaryQuery {
      findManyByCalendarIds(params: { calendarIds: string[]; tripDirection: number }): Promise<TripSummaryDto[]>;
      findManyByTripBlockId(tripBlockId: string): Promise<TripSummaryDto[]>;
  }
  ```
- 種別の名前と色は api が返す（Ruling: client に種別の一覧の global state が無いため。spec の「client の基本のデータから引く」を変えた。駅の名前は client の `RouteStationListState` から引く）。

- [ ] **Step 1: spec を書く。** 既存の `src/libs/trip/infrastructure/queries/trip.query.spec.ts` と同じく query builder をモックし、組み立てを確かめる。
  - `findManyByCalendarIds`: `trip.calendar_id IN (:...calendarIds)` と `trip.trip_direction = :tripDirection` で絞る。並びは `firstDays ASC NULLS LAST`・`firstTime ASC NULLS LAST`・`trip.trip_number ASC`。
  - `findManyByTripBlockId`: `trip.trip_block_id = :tripBlockId` だけで絞る（向き・ダイヤで絞らない）。
  - 行から DTO への変換（別の純粋な関数 `toTripSummaryDto(raw)` を export して確かめる）: 始発は `departure` が null なら `arrival`、終着は `arrival` が null なら `departure`。時刻の行が無ければ 4 項目とも null。`groupSize` は数値にする（raw の count は文字列で来る）。
- [ ] **Step 2: 流して落ちるのを見る。** `npm run test -- trip-summary.query`（サンドボックスの外）。Expected: FAIL（モジュールが無い）。
- [ ] **Step 3: 実装する。** `getRawMany` で取る。始発と終着は、`times` の `stop_sequence` が最小と最大の行を相関サブクエリ（`LIMIT 1`）で取る。`groupSize` は `trips` の `trip_block_id` ごとの件数のサブクエリ。`trip_classes` を内部結合する。
- [ ] **Step 4: 流して通るのを見る。** Expected: PASS。
- [ ] **Step 5: コミット。** `feat: :sparkles: 列車の始発と終着だけを返す一覧の query を足す`

### Task 2: usecase と口

**Files:**
- Modify: `src/libs/trip-block/usecase/trip-block.v3.service.ts`
- Create: `src/libs/trip-block/usecase/params/trip-summary-find-many.query.ts`（＋ spec）
- Modify: `src/libs/trip-block/presentation/trip-block.v3.controller.ts`
- Test: `src/libs/trip-block/usecase/trip-block.v3.service.spec.ts`・controller の spec（あれば同じファイルに足す）

**Interfaces:**
- Consumes: Task 1 の `TripSummaryQuery`・`TripSummaryDto`
- Produces:
  - `GET /v3/trip-blocks/trip-summaries?calendarId=<uuid>&tripDirection=<0|1>` → `TripSummaryDto[]`
  - `GET /v3/trip-blocks/:id/trip-summaries` → `TripSummaryDto[]`
  - `TripBlockV3Service.findTripSummaries(params: { calendarId: string; tripDirection: number; bypassCache?: boolean }): Promise<TripSummaryDto[]>`
  - `TripBlockV3Service.findTripSummariesByTripBlockId(id: string): Promise<TripSummaryDto[]>`

- [ ] **Step 1: spec を書く。**
  - `findTripSummaries` は `#expandCalendarIds({ calendarId }, bypassCache)`（`includeSpecials` なし）で広げた id を query に渡す。共有キャッシュは namespace `trip-summaries-v1`、key `[calendarIds.join(','), tripDirection]`、tags `calendarCacheTags(calendarIds)`、`bypass: bypassCache`。
  - `findTripSummariesByTripBlockId` は query の結果をそのまま返す（共有キャッシュに載せない）。列車が無ければ空の配列。
  - `TripSummaryFindManyQuery`: `calendarId` は UUID 必須、`tripDirection` は文字列から数に変えて 0 か 1 必須（既存の `TripBlockFindManyByFilterQuery` の spec と同じ書き方）。
- [ ] **Step 2: 流して落ちるのを見る。** `npm run test -- trip-block.v3.service trip-summary-find-many`
- [ ] **Step 3: 実装する。** controller の 2 つの `@Get` は `@Get('/:id')` より前に置く（`trip-summaries` が `:id` に食われないように）。一覧の口は `@CacheControl(CACHE_CONTROL.TIMETABLE)` と `wantsFreshRead({ cacheControl, pragma })` を今の `findManyByFilter` と同じに付ける。2 つとも `@RBAC(Role.EDITOR, Role.MANAGER)`。`/:id/trip-summaries` の `:id` は既存の `TripBlockIdParam` で UUID を検める。
- [ ] **Step 4: 流して通るのを見る。** 加えて `npm run lint`・`npx tsc --noEmit -p tsconfig.json`。
- [ ] **Step 5: 手元で叩く。** 手元の api（コンテナ）を再起動し、dev-editor のトークンで `GET /v3/trip-blocks/trip-summaries?calendarId=de94e6b3-6d6c-445e-9c35-c8f39bacf3fb&tripDirection=0` が 200 で 900 前後の行を返し、`GET /v3/trip-blocks/<その中の tripBlockId>/trip-summaries` がブロックの列車を返すのを見る。
- [ ] **Step 6: コミット。** `feat: :sparkles: 列車の一覧とグループの列車を始発と終着だけで返す口を足す`

### Task 3: ADR

**Files:**
- Create: `docs/adr/0031-trip-summaries.md`

- [ ] **Step 1:** 背景（管理の「列車」ページ・全駅の時刻は編集画面で取る）、決定（2 つの口・広げ方・種別は api が返す・キャッシュ）、結果を書く。natural-japanese で書き、yomiyasu で推敲する。
- [ ] **Step 2: コミット。** `docs: :memo: 列車の一覧の口の ADR を足す`

# 管理の列車の一覧に運用と停車駅を足す Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `GET /v3/trip-blocks/trip-summaries` と `GET /v3/trip-blocks/:id/trip-summaries` が列車ごとに `operationIds` を返し、一覧の口は `stationId` で停車駅の絞り込みとその駅の時刻を返す。

**Architecture:** 今の `TripSummaryQuery` の相関サブクエリに 1 列（運用の id の配列）を足し、`stationId` があれば `EXISTS` で絞って駅の時刻の 4 列を足す。サービスの共有キャッシュは名前空間を v2 に上げ、キーに `stationId` を入れる。

**Tech Stack:** NestJS 12・TypeORM 1.x の `createQueryBuilder`・Vitest＋SWC（サンドボックスの外で流す）・ESM（相対 import に `.js`）

**Spec:** /home/seapolis/Projects/sotetsu-lab-v3/wt-client-adsense/docs/superpowers/specs/2026-12-23-admin-trips-search-design.md（「api」「運用番号の引き方」の節）

## Global Constraints

- query は `createQueryBuilder` だけで書く。`repository.find` は使わない。
- 共有キャッシュの名前空間は `trip-summaries-v2`。タグは今と同じ `calendarCacheTags(calendarIds)`。キーは `[calendarIds.join(','), tripDirection, stationId ?? '']`。
- `operationIds` は、その列車の `trip_operation_lists.operation_id` を重複なしで昇順に並べた配列。無ければ `[]`。
- 停車駅の条件: その列車の `times` に、`station_id = :stationId` で、`arrival_time` か `departure_time` のどちらかがあり、`pickup_type = 1 AND dropoff_type = 1`（通過）ではない行がある。
- 駅の時刻: 上の条件に合う行のうち `stop_sequence` が最小の 1 行。発車の時刻（`departure_days`・`departure_time`）があればそれ、無ければ着いた時刻。`stationId` を渡さないときは `stationDays`・`stationTime` とも `null`。
- `stationId` は任意。`@IsOptional() @IsUUID()`。
- テストとコミットはサンドボックスの外。コミットは GPG 署名・`.context/` のファイルから `-F`・末尾に `Co-Authored-By`。
- コミットメッセージ中のドメイン名は日本語（列車・運用）。

## Review Focus

- 1 本の列車が 2 つの運用に載る（区間ごと）→ `operationIds` に 2 つとも、重複なしで入る。
- 運用の付いていない列車 → `operationIds` は `[]`（null ではない）。
- 停車駅が通過（pickup 1・dropoff 1・時刻なし）だけの列車 → 一覧に出ない。
- ループして同じ駅を 2 回通る列車 → 駅の時刻は stop_sequence が小さいほう。
- `stationId` 無しで呼んだとき → 今と同じ列車の集合と並び（運用の列が足されるだけ）。

---

### Task 1: 一覧の query に運用と停車駅を足す

**Files:**
- Modify: `src/libs/trip-block/usecase/dtos/trip-summary.dto.ts`
- Modify: `src/libs/trip-block/infrastructure/queries/trip-summary.query.ts`
- Test: `src/libs/trip-block/infrastructure/queries/trip-summary.query.spec.ts`

**Interfaces:**
- Produces: `TripSummaryDto` に `operationIds: string[]`・`stationDays: number | null`・`stationTime: string | null` を足す。`TripSummaryQuery.findManyByCalendarIds(params: { calendarIds: string[]; tripDirection: number; stationId?: string })`。`findManyByTripBlockId(tripBlockId)` は引数を変えず、`operationIds` を返し駅の時刻は null。

- [ ] **Step 1: 失敗するテストを書く**（今の spec の qb モックの書き方に合わせる）
  - `toTripSummaryDto`:
    - `operationIds: ['o1','o2']` の raw → DTO も `['o1','o2']`。`operationIds: null` の raw → `[]`。
    - 駅の列（`stationArrivalDays/Time`・`stationDepartureDays/Time`）が出発ありなら出発の組、出発 null なら到着の組。raw に駅の列が無い（undefined）なら `stationDays: null, stationTime: null`。
  - `findManyByCalendarIds`:
    - `stationId` なし → `andWhere` に `EXISTS` を含む呼び出しが無い。`addSelect` に `operationIds` の別名がある。
    - `stationId: 's5'` → `andWhere` に `EXISTS` を含む条件と `{ stationId: 's5' }` の引数。`addSelect` に `stationDepartureTime` などの別名がある。
- [ ] **Step 2: 流して落ちるのを確かめる**
  Run: `npx vitest run src/libs/trip-block/infrastructure/queries/trip-summary.query.spec.ts`（サンドボックスの外）
  Expected: FAIL
- [ ] **Step 3: 実装する**
  - `operationIds` は `ARRAY(SELECT DISTINCT tol.operation_id::text FROM trip_operation_lists tol WHERE tol.trip_id = trip.id ORDER BY 1)` を `#baseQuery` に足す（`::text` で pg が文字列の配列として返す）。
  - 駅の 4 列は、`stationId` があるときだけ足す相関サブクエリ（条件は Global Constraints、`ORDER BY stop_sequence ASC LIMIT 1`）。パラメータ名は `:stationId`。絞り込みは同じ条件の `EXISTS`。
  - `TripSummaryRaw` に `operationIds: string[] | null` と駅の 4 列（任意）を足す。
- [ ] **Step 4: 流して通るのを確かめる**（同じコマンド）Expected: PASS
- [ ] **Step 5: 手元の DB で SQL が通るのを確かめる**
  `wt-api-regular` で、ブランチの api を立ち上げずに済ませるなら、query の SQL を `getQuery()` で書き出し、`docker exec -i supabase_db_sotetsu-lab-v3-api psql -U postgres -d postgres` に平日ダイヤ（`de94e6b3-6d6c-445e-9c35-c8f39bacf3fb`）・上り・二俣川の駅の id を入れて流し、行数と先頭の数行を報告に書く。二俣川の id は `SELECT id FROM stations WHERE station_name = '二俣川'` で引く。
- [ ] **Step 6: コミット**
  `feat: :sparkles: 管理の列車の一覧に運用と停車駅の時刻を足す`

### Task 2: サービスと口に stationId を通す

**Files:**
- Modify: `src/libs/trip-block/usecase/params/trip-summary-find-many.query.ts`
- Modify: `src/libs/trip-block/usecase/trip-block.v3.service.ts`（`findTripSummaries`）
- Modify: `src/libs/trip-block/presentation/trip-block.v3.controller.ts`（`findTripSummaries`）
- Test: 既存のサービスと controller の spec（`trip-summaries` を扱っているもの。`grep -rl findTripSummaries src test`）

**Interfaces:**
- Consumes: Task 1 の `findManyByCalendarIds({ calendarIds, tripDirection, stationId })`
- Produces: `TripBlockV3Service.findTripSummaries(params: { calendarId: string; tripDirection: number; stationId?: string; bypassCache?: boolean })`。`GET /v3/trip-blocks/trip-summaries?calendarId&tripDirection&stationId`

- [ ] **Step 1: 失敗するテストを書く**
  - サービス: `stationId: 's5'` を渡すと、`sharedCache.getOrLoad` が `namespace: 'trip-summaries-v2'`・`key: [<ids>, 0, 's5']` で呼ばれ、`load` が query に `stationId: 's5'` を渡す。`stationId` 無しはキーの 3 つ目が `''`。
  - controller: `stationId` をサービスへそのまま渡す。
  - 引数の型: `stationId` が UUID でなければ検証で落ちる・無ければ通る（class-validator の `validate` で確かめる既存の書き方があれば合わせる）。
- [ ] **Step 2: 落ちるのを確かめる**（`npx vitest run <spec のパス>`）
- [ ] **Step 3: 実装する**
- [ ] **Step 4: 通るのを確かめ、`npm run test` 全体と `npm run lint`・`npx tsc --noEmit` を流す**（サンドボックスの外）
- [ ] **Step 5: コミット**
  `feat: :sparkles: 管理の列車の一覧を停車駅で絞れるようにする`

### Task 3: ADR-0031 に書き足す

**Files:**
- Modify: `docs/adr/0031-trip-summaries.md`

- [ ] **Step 1:** 「2026-12-23 の追加」の節を足す。書くこと: `operationIds` を返す理由（client が運用の一覧から番号を引く・ユーザー判断「operation の一覧を取ればいい」）、`stationId` の停車駅の条件と駅の時刻の決め方、名前空間を v2 に上げた理由（形が変わった値を古いキャッシュから返さない）、時間帯などほかの絞り込みは client で行うこと。natural-japanese で書き、yomiyasu で推敲する。
- [ ] **Step 2: コミット**
  `docs: :memo: 列車の一覧の口に運用と停車駅を足した決定を書く`

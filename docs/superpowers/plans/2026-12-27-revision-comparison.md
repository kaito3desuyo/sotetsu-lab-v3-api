# 前のダイヤとの照合（M20・api） 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 新しい定期ダイヤと 1 つ前の定期ダイヤの列車を突き合わせて返し、人が確かめた 1 グループを写し、前の列車に対象外の印を付けられるようにする。

**Architecture:** 突き合わせは I/O の無い domain 関数 1 つに置き、`GET` と `POST` の両方が同じ関数を使う。比べるダイヤの範囲（前のダイヤと運休日つきの子）は `calendar` の reader が決める。書き込みは `lockTimetableWrites` の中で読み取り・検査・書き込みを行い、失効と socket の合図はコミットのあとに送る。

**Tech Stack:** NestJS 12（ESM）・TypeORM 1.x・PostgreSQL（Supabase）・class-validator・Vitest

**Spec:** `docs/superpowers/specs/2026-12-27-revision-comparison-design.md`

## Global Constraints

- 権限は 3 つとも `@RBAC(Role.EDITOR, Role.MANAGER)`。
- `GET` は `CACHE_CONTROL.REALTIME`（`no-store`）。`SharedCache` には載せない。
- 422 は `UseCaseError`、409 は `ConflictException`。
- トランザクションの中の読み取りは、すべて `manager` を渡す。接続は 1 本なので、外の接続を待つと詰まる。
- SELECT は `createQueryBuilder` で書く。GTFS のメインテーブルに列を足さない。制約と索引の名前は TypeORM の既定のまま。migration は `migration:generate` で作る。
- 相対 import は `.js` を付ける。4 スペース。
- `npm install` はしない。worktree の直下で `ln -s ../sotetsu-lab-v3-api/node_modules node_modules` を 1 回だけ行う（`package-lock.json` が同じことは確認済み）。
- Vitest は `npx vitest run <spec>` で関係する spec だけを流す。SWC がサンドボックスで落ちたら、サンドボックスの外で流す。
- `git stash` は使わない。push しない。本番の DB に書かない。本番の migration はユーザーが流す。
- コミットは Conventional Commits＋絵文字のテキスト形式・日本語。メッセージは `.context/` のファイルに書いて `git commit -S -F` で渡す。署名のためサンドボックスの外で行う。

## Review Focus

1. 同じ番号の 2 本のうち、遅いほうだけを先に入れた → 遅いほうが入力済み、早いほうが `remaining` になる（Task 2）
2. 番線や到着時刻が null の列車を比べる → null の位置がずれて「同じ」と判定しない（Task 3 の e2e）
3. 前のグループの時刻の行が停車順でない並びで読まれる → 運用の区間は停車順の最初と最後の駅になる（Task 5）
4. 運休日つきのダイヤに移した前の列車を写す → 新しいダイヤの定期の列車として入る（Task 5）
5. 2 人が同時に同じグループを写す → 片方は 409 で、列車は 1 組だけ入る（Task 7 の e2e）

## ファイル

| ファイル | 役目 |
|---|---|
| `src/libs/calendar/infrastructure/models/revision-dismissed-trip.model.ts` | 対象外の印の表 |
| `src/libs/calendar/infrastructure/queries/revision-dismissed-trip.query.ts` | 印を読む |
| `src/libs/calendar/infrastructure/command/revision-dismissed-trip.command.ts` | 印を足す・消す |
| `src/libs/calendar/usecase/revision-scope.reader.ts` | 比べるダイヤの範囲を決める |
| `src/libs/calendar/usecase/revision-dismissed-trips.v3.service.ts` | `PATCH` |
| `src/libs/trip-block/domain/revision-comparison.ts` | 突き合わせと状態の判定 |
| `src/libs/trip-block/infrastructure/queries/revision-trip.query.ts` | 突き合わせに使う軽い行を読む |
| `src/libs/trip-block/usecase/revision-copy.ts` | 写す列車の組み立て |
| `src/libs/trip-block/usecase/revision-comparison.v3.service.ts` | `GET` と `POST` |

---

### Task 1: 対象外の印の表

**Files:**
- Create: `src/libs/calendar/infrastructure/models/revision-dismissed-trip.model.ts`、`db/migrations/<生成された時刻>-RevisionDismissedTrips.ts`
- Modify: `src/core/configs/entities.ts`、`src/libs/calendar/calendar.libs.module.ts`（`forFeature`）
- Test: `src/core/configs/entities.spec.ts`（今あるもの）

**Interfaces:**
- Produces: `RevisionDismissedTripModel { id: string; calendarId: string; tripId: string; createdAt: Date; updatedAt: Date }`

- [ ] **Step 1: モデルを書く。** 形は `calendar-special-setting.model.ts` にならう。表の名前は `revision_dismissed_trips`。`@Index(['calendarId', 'tripId'], { unique: true })` と `@Index(['tripId'])`。`calendar` と `trip` への `ManyToOne` はどちらも `onDelete: 'CASCADE'`。日時は `timestamptz` の `precision: 3`
- [ ] **Step 2: 漏れの検査が落ちるのを見る。** Run: `npx vitest run src/core/configs/entities.spec.ts` / Expected: `RevisionDismissedTripModel` が無いと言って FAIL
- [ ] **Step 3: `ENTITIES` と `forFeature` に足し、同じ spec を流す。** Expected: PASS
- [ ] **Step 4: migration を作る。** Run: `npm run migration:generate -- db/migrations/RevisionDismissedTrips`。`up` が `CREATE TABLE`・索引 2 つ・外部キー 2 つだけであることを見る。ほかの表の変更が混ざったら止めて報告する
- [ ] **Step 5: `up` の最後に RLS を足す。** `ALTER TABLE "revision_dismissed_trips" ENABLE ROW LEVEL SECURITY` と `REVOKE ALL ON "revision_dismissed_trips" FROM anon, authenticated`
- [ ] **Step 6: 手元の DB で往復させる。** Run: `npm run migration:run`、`npm run migration:revert`、`npm run migration:run` / Expected: 3 回とも成功
- [ ] **Step 7: コミットする。** `feat: :sparkles: 前のダイヤの列車を対象外にする印の表を足す`

### Task 2: 突き合わせの domain 関数

**Files:**
- Create: `src/libs/trip-block/domain/revision-comparison.ts`
- Test: `src/libs/trip-block/domain/revision-comparison.spec.ts`

**Interfaces:**
- Produces:

```ts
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
    | 'remaining' | 'partial' | 'dismissed' | 'same' | 'changed';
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
export function compareRevision(params: {
    previous: readonly RevisionTrip[];
    current: readonly RevisionTrip[];
    dismissedTripIds: ReadonlySet<string>;
}): { groups: RevisionGroup[]; addedTripIds: string[] };
```

- [ ] **Step 1: 落ちる試験を書く。** `trip(id, 番号, 上書き)` の補助関数を置き、既定は向き 0・グループ `b-<id>`・始発駅 `s1`・1 日目 `06:00:00`・`contentKey: 'k'` とする。1 行が 1 つの `it`。

| `it` の名前 | 前 | 新 | 期待 |
|---|---|---|---|
| 相手が無ければ残り | p1=100 | なし | `remaining`、`isSame: null` |
| 内容が同じなら違いなし | p1=100 | c1=100 | `same`、`isSame: true` |
| 内容が違えば違いあり | p1=100/k | c1=100/x | `changed`、`isSame: false` |
| 向きが違えば相手にしない | p1=100/向き 0 | c1=100/向き 1 | `remaining`、`addedTripIds: ['c1']` |
| 番号を変えると残りと新しい列車になる | p1=100 | c1=200 | `remaining`、`addedTripIds: ['c1']` |
| 重なる番号の遅いほうだけを入れた | p1=100/6:00/a、p2=100/6:13/b | c2=100/6:13/b | p1 は `remaining`、p2 は `same` |
| 重なる番号の遅いほうを直して入れた | p1=100/s1/6:00/a、p2=100/s2/6:13/b | c2=100/s2/6:05/x | p1 は `remaining`、p2 は `changed` で相手は c2 |
| 重なる番号の両方を同じだけずらした | p1=100/6:00/a、p2=100/6:20/b | c1=100/6:05/x、c2=100/6:25/y | p1–c1、p2–c2 |
| 新しい側だけ 2 本ある | p1=100/6:00/k | c1=100/6:00/k、c2=100/7:00/x | p1–c1、`addedTripIds: ['c2']` |
| グループの一部だけ入れた | p1・p2 が同じグループ | c1 だけ | `partial` |
| 残りを全部対象外にした | p1・p2 が同じグループ、印は p2 | c1 だけ | `dismissed` |
| 対象外が一部でも、残りがあれば一部 | p1・p2 が同じグループ、印は p2 | なし | `partial` |
| 印があっても相手があれば相手を使う | p1、印は p1 | c1 が同じ内容 | `same`、`dismissed: false` |
| グループの向きは始発の早い列車で決まる | p1=向き 1/6:00、p2=向き 0/7:00 が同じグループ | なし | `tripDirection: 1`、`trips` は p1・p2 の順 |
| 翌日の 0 時台は 23 時台より後 | p1=1 日目 23:50、p2=2 日目 00:10 | なし | `groups` は p1・p2 の順 |
| 始発の時刻が無い列車は最後 | p1=時刻なし、p2=6:00 | なし | `groups` は p2・p1 の順 |

- [ ] **Step 2: 落ちるのを見る。** Run: `npx vitest run src/libs/trip-block/domain/revision-comparison.spec.ts` / Expected: 関数が無くて FAIL
- [ ] **Step 3: `compareRevision` を書く。** 番号＋向きごとに、次の 3 段で組にする。各段で決まった列車は次の段から外す
  1. `contentKey` が同じ組
  2. `firstStationId` が同じ（null どうしは含めない）組を、始発の時刻の差が小さい順に
  3. 残りを、始発の時刻の差が小さい順に

  差が同じなら前の始発の早い順、次に前の id、新しい側の id の順。時刻は `(days - 1) * 86400 + 秒` にし、無ければ差を `Infinity` として扱う。`groups` と `addedTripIds` は始発の早い順、同じなら id の順。状態の判定は設計の「グループの状態」の順のとおり
- [ ] **Step 4: 通るのを見る。** Expected: PASS
- [ ] **Step 5: コミットする。** `feat: :sparkles: 前のダイヤと新しいダイヤの列車を突き合わせる関数を足す`

### Task 3: 比べる範囲と列車の読み取り

**Files:**
- Create: `src/libs/calendar/usecase/revision-scope.reader.ts`、`src/libs/calendar/infrastructure/queries/revision-dismissed-trip.query.ts`、`src/libs/trip-block/infrastructure/queries/revision-trip.query.ts`
- Modify: `src/libs/calendar/infrastructure/queries/calendar.query.ts`、`src/libs/calendar/calendar.libs.module.ts`、`src/libs/trip-block/trip-block.libs.module.ts`
- Test: `src/libs/calendar/usecase/revision-scope.reader.spec.ts`、`test/revision-comparison.e2e-spec.ts`

**Interfaces:**
- Consumes: Task 1 の `RevisionDismissedTripModel`、Task 2 の `RevisionTrip`
- Produces:

```ts
// calendar.query.ts に足す。2 つとも manager を省ける
findRegularsForRevision(manager?: EntityManager): Promise<
    { id: string; dayPattern: DayPattern; startDate: string }[]>;
findChildCalendarIds(params, manager?: EntityManager): Promise<string[]>; // 引数を足すだけ

export interface RevisionScope {
    calendarIds: string[]; // 新しいダイヤと、その運休日つきの子
    previous: { calendarId: string; startDate: string; calendarIds: string[] } | null;
}
// RevisionScopeReader（CalendarLibsModule から export）
read(calendarId: string, manager?: EntityManager): Promise<RevisionScope>;

// RevisionDismissedTripQuery（CalendarLibsModule から export）
findTripIds(calendarId: string, manager?: EntityManager): Promise<string[]>;

// RevisionTripQuery（TripBlockLibsModule から export）
findMany(params: { calendarIds: string[]; tripNumbers?: string[] },
    manager?: EntityManager): Promise<RevisionTrip[]>;
```

- [ ] **Step 1: reader の落ちる試験を書く。** query は mock にする
  - 同じ形で `startDate` が 1 つ前のダイヤを選ぶ（平日 2025-03-15・2026-03-14・2027-03-13 と土休日 2026-03-14 があり、平日 2027 を渡すと平日 2026）
  - 前が無ければ `previous: null`
  - 新旧とも、`findChildCalendarIds` を `kinds: ['cancellable']` で呼び、子を `calendarIds` に含める
  - 一覧に無い id（臨時・運休日つき・存在しない id）と `dayPattern: 'other'` は `UseCaseError`
  - `manager` を渡すと、すべての query に同じ `manager` を渡す
- [ ] **Step 2: 落ちるのを見てから実装し、通るのを見る。** Run: `npx vitest run src/libs/calendar/usecase/revision-scope.reader.spec.ts`。`findRegularsForRevision` は `findManyRegular` と同じ条件（親が無い・臨時の設定が無い）で `calendars` だけを読む。`UseCaseError` の文は「平日か土休日の定期ダイヤではないので、前のダイヤと比べられません」
- [ ] **Step 3: `RevisionTripQuery` の e2e を書く。** `test/regular-timetable.e2e-spec.ts` と同じく、手元の DB で、必ずロールバックするトランザクションの中で動かす。平日ダイヤの列車 1 本を同じダイヤに複製してから、次を見る
  - 複製は元と `contentKey` が同じ
  - 複製の次の 1 か所だけを変えると、どれも `contentKey` が変わる: 種別、`depot_in`、`depot_out`、途中の駅の `stop_id`、`pickup_type`、`dropoff_type`、`arrival_days`、`arrival_time`、`departure_days`、`departure_time`、駅
  - 到着だけに時刻がある行と、出発だけに同じ時刻がある行は `contentKey` が違う
  - `stop_sequence` を全部 +10 しても `contentKey` は同じ
  - `firstTime` は出発があれば出発、無ければ到着
  - `tripNumbers` を渡すと、その番号だけを返す。空の配列なら SQL を流さず `[]`
- [ ] **Step 4: 落ちるのを見る。** Run: `npx vitest run --config vitest.config.e2e.ts test/revision-comparison.e2e-spec.ts` / Expected: FAIL
- [ ] **Step 5: `RevisionTripQuery` と `RevisionDismissedTripQuery` を書く。** `trips` と `times` を結んで列車ごとに集計する。`contentKey` は、種別・入庫・出庫と、`string_agg(… ORDER BY stop_sequence)` の `md5` をつないだ値。null は落とさず `COALESCE(列::text, '-')` で書く（`concat_ws` は null を飛ばすので使わない）。始発の駅・日数・時刻は `(array_agg(… ORDER BY stop_sequence))[1]` で取る
- [ ] **Step 6: 通るのを見て、コミットする。** `feat: :sparkles: 改正の前後のダイヤの列車を読む query を足す`

### Task 4: GET revision-comparison

**Files:**
- Create: `src/libs/trip-block/usecase/revision-comparison.v3.service.ts`、`src/libs/trip-block/usecase/dtos/revision-comparison.dto.ts`、`src/libs/trip-block/usecase/params/revision-comparison.query.ts`
- Modify: `src/libs/trip-block/presentation/trip-block.v3.controller.ts`、`src/libs/trip-block/trip-block.v3.module.ts`
- Test: `src/libs/trip-block/usecase/revision-comparison.v3.service.spec.ts`、`src/libs/trip-block/presentation/trip-block.v3.controller.spec.ts`

**Interfaces:**
- Consumes: `RevisionScopeReader.read`、`RevisionTripQuery.findMany`、`RevisionDismissedTripQuery.findTripIds`、`compareRevision`、今ある `TripSummaryQuery.findManyByCalendarIds({ calendarIds })`（向きを省くと両方）
- Produces: `RevisionComparisonV3Service.find(params: { calendarId: string; tripDirection: number }): Promise<RevisionComparisonDto>`。`RevisionComparisonDto` は設計の「GET の応答」と同じ interface

- [ ] **Step 1: service の落ちる試験を書く**
  - 両方の向きの列車を突き合わせてから、`groups` を `RevisionGroup.tripDirection` で絞る（向き 1 と 0 が混ざるグループは、始発の早い列車の向きでだけ返り、列車は 2 本とも入る）
  - `addedTrips` は列車自身の `tripDirection` で絞る
  - `previous`・`current` には `tripId` で引いた `TripSummaryDto` が入る
  - 前のダイヤが無ければ `{ calendarId, previousCalendar: null, groups: [], addedTrips: [] }` を返し、列車を読まない
- [ ] **Step 2: controller の落ちる試験を書く**
  - EDITOR と MANAGER は 200、役割なしは 403
  - `cache-control` は `no-store`
  - `calendarId` が uuid でない、`tripDirection` が 0・1 でない、`tripDirection` が無い → 422
  - `findOneById` が呼ばれない（`/:id` に取られていない）
- [ ] **Step 3: 落ちるのを見る。** Run: `npx vitest run src/libs/trip-block/usecase/revision-comparison.v3.service.spec.ts src/libs/trip-block/presentation/trip-block.v3.controller.spec.ts` / Expected: FAIL
- [ ] **Step 4: 実装する。** `@Get('/revision-comparison')` は `@Get('/:id')` より前に書く。service は `TripBlockV3Service` に足さず別のクラスにする
- [ ] **Step 5: 通るのを見て、コミットする。** `feat: :sparkles: 前のダイヤとの照合を返すエンドポイントを足す`

### Task 5: POST copy-to-revision

**Files:**
- Create: `src/libs/trip-block/usecase/revision-copy.ts`、`src/libs/trip-block/usecase/dtos/copy-to-revision.dto.ts`
- Modify: `src/libs/trip-block/usecase/revision-comparison.v3.service.ts`、`src/libs/trip-block/presentation/trip-block.v3.controller.ts`
- Test: `src/libs/trip-block/usecase/revision-copy.spec.ts`、Task 4 の 2 つの spec

**Interfaces:**
- Consumes: Task 3・4 の全部、`TripBlockQuery.findOneTripBlockByTripBlockId(id, manager)`、`OperationQuery.findCalendarIdByOperationIds({ operationIds }, manager)`、`TripBlocksDomainBuilder.buildFromCreateDto`、`TripBlockCommand.bulkCreate(domains, manager)`
- Produces:

```ts
export function buildRevisionCopy(params: {
    trips: readonly TripDetailsDto[];
    calendarId: string;
    operationIds: ReadonlyMap<string, string | null>; // 前の tripId → 新しい運用
}): CreateTripBlockDto;

class CopyToRevisionDto {
    calendarId: string;
    trips: { tripId: string; operationId: string | null }[]; // 1 本以上・tripId の重なりなし
}
// RevisionComparisonV3Service
copy(params: { tripBlockId: string; dto: CopyToRevisionDto }): Promise<TripBlockDetailsDto>;
```

- [ ] **Step 1: `buildRevisionCopy` の落ちる試験を書く**
  - 写すのは `serviceId`・`tripNumber`・`tripClassId`・`tripName`・`tripDirection`・`depotIn`・`depotOut` と、時刻の `stationId`・`stopId`・`stopSequence`・`pickupType`・`dropoffType`・`arrivalDays`・`arrivalTime`・`departureDays`・`departureTime`
  - 前の `id`・`tripBlockId`・時刻の `id` が、結果のどこにも出ない
  - 運休日つきのダイヤの列車も、`calendarId` は渡した新しいダイヤになる
  - 時刻が停車順でない並びで来ても、運用の `startStationId`・`endStationId` は `stopSequence` の最小と最大の駅になる
  - 運用が null なら `tripOperationLists` は `[]`
  - 前の列車が `nextTripOperationListId` を持っていても、結果は `null`
- [ ] **Step 2: service の落ちる試験を書く**
  - 最初に `lockTimetableWrites` の SQL が流れ、読み取りはすべてその `manager` で行う
  - 前のダイヤが無い、グループが無い、グループの列車が前のダイヤの範囲に無い、`trips` にグループに無い列車がある → `UseCaseError`
  - `operationId` が無い id か、`calendarId` と違うダイヤの運用（運休日つきの子のダイヤも含む）→ `UseCaseError`
  - 指定した列車の 1 本にでも相手か対象外の印がある → `ConflictException`
  - 上のどの場合も `bulkCreate`・失効・socket を呼ばない
  - グループの一部だけを指定すると、その列車だけを 1 つの新しいグループに入れる
  - 成功したら、コミットのあとに `calendarCacheTags([calendarId])` で CDN と共有キャッシュを捨て、socket に `{ type: 'timetable' }` を送る
- [ ] **Step 3: controller の落ちる試験を書く。** 役割なしは 403、`trips` が空・`tripId` の重なり・`operationId` の省略は 422、`operationId: null` は 201、service の `ConflictException` は 409
- [ ] **Step 4: 落ちるのを見る。** Run: `npx vitest run src/libs/trip-block/usecase/revision-copy.spec.ts src/libs/trip-block/usecase/revision-comparison.v3.service.spec.ts src/libs/trip-block/presentation/trip-block.v3.controller.spec.ts` / Expected: FAIL
- [ ] **Step 5: 実装する。** 相手の有無は `RevisionTripQuery.findMany` に指定した列車の番号だけを渡し、`compareRevision` で決める。`GET` と同じ関数なので、画面と判定がずれない。409 の文は「ほかの人が入力したか、対象外にした列車があります。読み込み直してください」
- [ ] **Step 6: 通るのを見て、コミットする。** `feat: :sparkles: 確かめた 1 グループを新しいダイヤに写すエンドポイントを足す`

### Task 6: PATCH dismissed-trips

**Files:**
- Create: `src/libs/calendar/infrastructure/command/revision-dismissed-trip.command.ts`、`src/libs/calendar/usecase/revision-dismissed-trips.v3.service.ts`、`src/libs/calendar/usecase/dtos/update-dismissed-trips.dto.ts`
- Modify: `src/libs/calendar/presentation/calendar.v3.controller.ts`、`src/libs/calendar/calendar.libs.module.ts`、`src/libs/calendar/calendar.v3.module.ts`、`src/libs/calendar/infrastructure/queries/revision-dismissed-trip.query.ts`
- Test: `src/libs/calendar/usecase/revision-dismissed-trips.v3.service.spec.ts`、`src/libs/calendar/presentation/calendar-write.v3.controller.spec.ts`

**Interfaces:**
- Consumes: `RevisionScopeReader.read`、`RevisionDismissedTripModel`
- Produces:

```ts
// RevisionDismissedTripCommand
add(manager: EntityManager, calendarId: string, tripIds: string[]): Promise<void>;
remove(manager: EntityManager, calendarId: string, tripIds: string[]): Promise<void>;
// RevisionDismissedTripQuery に足す。渡した id のうち calendarIds の列車だけを返す
findTripIdsInCalendars(params: { tripIds: string[]; calendarIds: string[] },
    manager: EntityManager): Promise<string[]>;
// RevisionDismissedTripsV3Service
update(calendarId: string, dto: { add: string[]; remove: string[] }): Promise<void>;
```

- [ ] **Step 1: 落ちる試験を書く**
  - service: ロックの中で読み書きする。`add` に前のダイヤの範囲に無い列車があれば `UseCaseError` で何も書かない。前のダイヤが無いときの `add` も `UseCaseError`。`remove` は範囲を見ない。先に消し、次に足す。空の配列なら、その操作の SQL を流さない
  - controller: EDITOR は 204、役割なしは 403、uuid でない id・配列でない値・201 個以上は 422
- [ ] **Step 2: 落ちるのを見る。** Run: `npx vitest run src/libs/calendar/usecase/revision-dismissed-trips.v3.service.spec.ts src/libs/calendar/presentation/calendar-write.v3.controller.spec.ts` / Expected: FAIL
- [ ] **Step 3: 実装する。** `add` は insert の `orIgnore()`。`add` と `remove` は 1 つにつき 200 個まで。公開ページに影響しないので、失効と socket は呼ばない
- [ ] **Step 4: 通るのを見て、コミットする。** `feat: :sparkles: 前のダイヤの列車を対象外にする・戻すエンドポイントを足す`

### Task 7: 手元の DB での確認と ADR

**Files:**
- Modify: `test/revision-comparison.e2e-spec.ts`
- Create: `docs/adr/0036-revision-comparison.md`

- [ ] **Step 1: e2e を足す。** ロールバックするトランザクションの中で、今の平日の組から改正 2027-03-13 を作り、service を組んで流す
  - 最初は全グループが `remaining`
  - 1 グループを写すと、そのグループは `same`、列車は前と同じ `contentKey`
  - 同じグループをもう一度写すと `ConflictException` で、列車の数は増えない
  - 別々のグループにある同じ番号の 2 本を手元の DB から 1 組引き、遅いほうだけを写すと、遅いほうが `same`、早いほうが `remaining`。続けて早いほうを写すと、両方 `same`
  - 対象外にすると `dismissed`、同じ印をもう一度足しても成功、戻すと `remaining`
- [ ] **Step 2: 2 つの接続で同時に写す試験を足す。** コミットが要るので、始める前に接続先が `localhost` か `127.0.0.1` かを見て、違えば書かずに落とす。このためのダイヤ・列車・時刻を作り、`finally` で消す。`Promise.allSettled` で同じグループを 2 回写し、成功 1・`ConflictException` 1・新しいグループ 1 つになることを見る
- [ ] **Step 3: 流す。** Run: `npx vitest run --config vitest.config.e2e.ts test/revision-comparison.e2e-spec.ts` / Expected: PASS。終わったあと、試験の前後で `trips` の行数が同じことも見る
- [ ] **Step 4: 実データの件数を比べる。** 手元の api を起動し、2026-03-14 改正の平日ダイヤで上りと下りの `GET` を呼ぶ。グループの合計・状態ごとの数・応答の大きさ・かかった時間を控える。設計の表は 1,216 グループで、相手なし 37・一部 8。表は運休日つきを数えていないので、差があれば、その分が運休日つきの列車で説明できるかを SQL で確かめる。応答は 3MB、時間は 3 秒を超えたら、先へ進まず報告する
- [ ] **Step 5: ADR-0036 を書く。** 決めたことは次の 4 つ。1 グループずつの写しだけを認める（2026-12-18 の「写さない」との関係）、相手の決め方と 3 段の理由、印を別の表に持つこと、`DELETE` でなく `PATCH` にすること。書いたら natural-japanese と yomiyasu を通す
- [ ] **Step 6: 全部を確かめる。** Run: `npx tsc --noEmit -p tsconfig.json`、`npx eslint` を変えたファイルに、`npm test`、`npm run build` / Expected: どれも失敗なし
- [ ] **Step 7: コミットする。** `test: :white_check_mark:` と `docs: :memo:` に分ける

## 出す順

1. PR を作り、CI が全部通ってからマージする（push とマージはユーザーの指示を待つ）。
2. ユーザーが本番に migration を流す。
3. 版を上げてデプロイする。
4. client を出す。

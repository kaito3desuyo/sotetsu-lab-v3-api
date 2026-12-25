# 臨時ダイヤの日の運用（api） Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 運用の 4 つの口に `asSpecial=<臨時の id>` を足し、付けたときだけ臨時ダイヤ S の日の運用と列車を返す。付けないときの応答は今と同じにする。

**Architecture:** S の種類・親・運用の持ち方・S が運休させる運休日つきのダイヤを `CalendarQuery` で 1 回読み（`SpecialDayReader`）、どのダイヤの運用を引くかと列車の外し方を calendar/domain の I/O の無い関数で決める（`resolveSpecialDay`）。`OperationQuery` は、決まったダイヤの組と「列車の外し方」（`SpecialDayTripScope`）を受けて SQL を組む。前後の運用は、区間に運用のダイヤ・列車のダイヤ・列車のダイヤが臨時かを足し、共有キャッシュから読んだあとに同じ規則で絞る。

**Tech Stack:** NestJS 12・TypeORM 1.x・PostgreSQL・class-validator・Vitest＋unplugin-swc＋Supertest

**Spec:** `docs/superpowers/specs/2026-12-22-special-day-operations-design.md`（2026-12-22 にユーザーが承認）。client の計画は client の `docs/superpowers/plans/2026-12-22-special-day-operations.md`。

## 計画で決めたこと

spec に書いていないが、コードを読んで決める必要があったことを、ここで決める。

1. **列車を外す規則を 1 つにまとめる。** spec の「列車の選び方」と、S 自身の運用に今の `#notOtherSpecialTrip` が効くこと（spec「臨時の日の運用」）を、次の 2 つの条件にまとめる。運用表・行路図の SQL と、前後の運用の絞り込みで同じ規則を使う。
   - 列車のダイヤが臨時で、運用のダイヤとも S とも違えば外す（S の列車は親の運用でも残る）
   - 運用のダイヤが S でなく、列車のダイヤが「S が運休させる運休日つきのダイヤ」（`calendar_cancellation_sources.special_calendar_id = S` の `cancellable_calendar_id`）なら外す
2. **`calendarId` に S を渡したときの親。** 置き換えは S の運用だけなので親は要らない。追加と運用なしで `calendarId` が S のときは、親が 1 つならその親を使い、2 つ以上なら 422（「親が 2 つ以上ある臨時ダイヤは、親のダイヤを calendarId に指定してください」）。spec は「S でも S の親でもなければ 422」としか書いていない。
3. **`/:id/trips` には `calendarId` が無い。** 運用のダイヤが S の日の運用のダイヤ（置き換えは S、追加は S と親のどれか、運用なしは親のどれか）に入るかで調べる。列車の外し方は親に依らない（S が運休させるダイヤは S から決まる）ので、親を決めなくてよい。運用が無ければ、今と同じく 200 と null を返す（S の検査はする）。
4. **`/calendar/:calendarId` の並び。** `asSpecial` を付けたときは、今ある `findManyByCalendarIds`（運用番号の順）を使う。付けないときは今の `findManyByCalendarId`（並び替えなし）のまま。
5. **`OperationQuery` の with-trips の 4 つの口は、引数を `calendarIds: string[]` と `scope?: SpecialDayTripScope` に替える。** 呼び出し元は `OperationV3Service` と e2e だけ。`scope` が無いときの SQL は今と同じにする。
6. **区間の型に足す項目は省略可にする。** `ItinerarySegment` は目撃の推定など 5 か所で使い、テストの fixture も多い。足すのは `operationCalendarId?`・`tripCalendarId?`・`tripCalendarSpecial?` で、`ItinerarySegmentQuery` だけが詰める。
7. **422 の文。** S が見つからないか臨時でない: 「臨時ダイヤが見つかりません」。`calendarId` が S でも親でもない: 「ダイヤが臨時ダイヤの親ではありません」。`/:id/trips` で運用が S の日の運用でない: 「運用が臨時ダイヤの日の運用ではありません」。`itinerary-links` で `date` と一緒: 「asSpecial は date と一緒に使えません」（class-validator の検証。`validator-options.ts` で 422）。

## Global Constraints

- 付けないときの応答は今と同じ（spec 決めたこと 3）。今ある spec と e2e は、引数の形を替える以外に期待を変えない
- `asSpecial` は省略できる UUID。不正な UUID は class-validator で 422
- `include`・`fields` は、付けないときと同じに効く（spec「api の口」）
- `Cache-Control` は今と同じ `CACHE_CONTROL.TIMETABLE`。書き込み側の失効は変えない（spec「キャッシュ」）
- 共有キャッシュの名前空間は `itinerary-segments-v2` から `itinerary-segments-v3` に上げる（spec「api の口」）
- migration は無い。表・列・索引を足さない
- 運用番号 100 は api では外さない（client が外す・spec「臨時の日の運用」）
- query は `createQueryBuilder` だけ。anti-join は `NOT EXISTS`
- ESM: 相対 import に `.js` を付ける。TypeScript は strict。`as any`・`@ts-ignore` は使わない
- 規則違反は `UseCaseError`（422）。データの不整合は `UnexpectedError`（500）。文は日本語
- テスト（Vitest・SWC）はサンドボックスの外で流す。単体は `npx vitest run <path>`、e2e は `npm run dotenv -- npm run test:e2e -- <path>`（手元の DB。ロールバックするトランザクションの中）
- `npm install` はしない。`git stash` は使わない。push はしない
- コミットは Conventional Commits＋絵文字のテキスト形式で日本語。GPG で署名する（`git commit -S`）。メッセージは `.context/` の下のファイルに書いて `-F` で渡す。git commit はサンドボックスの外で流す。末尾に次の 2 行を付ける

  ```
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01NxksuqCpWLTXCFvmXt2nKt
  ```

- ADR-0030 は、コードと別の docs コミットにする（Task 7）

## Review Focus

1. 追加の臨時 S の日に、親の定期の運用に付いた「S が運休させた運休日つきの列車」が外れ、「S が運休させない運休日つきの列車」は残る → Task 3 の e2e
2. 別の臨時 T の列車が、S を選んだ親の運用からも、S 自身の運用からも外れる → Task 3 の e2e と Task 5 の絞り込みの spec
3. `asSpecial` を付けないとき、4 つの口の SQL と応答が今と同じ → Task 3 の今ある e2e と Task 4 の service spec（`scope` が渡らない）
4. 親が 2 つある追加の臨時で、`calendarId` にもう一方の親を渡すと、その親の運用と S の運用が返る（S の運用は両方の表に出る）→ Task 1 の spec
5. 前後の運用で、外した列車の区間が運用のつながりの判定（運用番号ごとのまとめ）に入らない → Task 5 の spec

---

### Task 1: S の日の運用のダイヤを決める関数

**Files:**
- Create: `src/libs/calendar/domain/special-day.ts`
- Test: `src/libs/calendar/domain/special-day.spec.ts`

**Interfaces:**
- Consumes: `CalendarKind`・`OperationMode`（`./calendar-kind.js`）
- Produces:
  - `export type SpecialDaySource = { id: string; kind: CalendarKind; parentCalendarIds: string[]; operationMode: OperationMode | null; cancelledCalendarIds: string[] }`（`cancelledCalendarIds` は S が運休させる運休日つきのダイヤ。昇順）
  - `export type SpecialDayTripScope = { specialCalendarId: string; cancelledCalendarIds: string[] }`
  - `export type SpecialDay = { operationCalendarIds: string[]; tripScope: SpecialDayTripScope }`（`operationCalendarIds` は昇順）
  - `export function resolveSpecialDay(source: SpecialDaySource, calendarId: string): SpecialDay`
  - `export function specialDayOperationCalendarIds(source: SpecialDaySource): string[]`（親を決めずに、S の日の運用になりうるダイヤを全部。昇順。`/:id/trips` 用）
  - どちらも、`source.kind !== 'special'` なら `UseCaseError('臨時ダイヤが見つかりません')`

- [ ] **Step 1: spec を書く**（id は `'S'`・`'P'`・`'Q'`・`'X'`）
  - 追加・親 P・`calendarId: 'P'` → `operationCalendarIds` は `['P', 'S']`、`tripScope` は `{ specialCalendarId: 'S', cancelledCalendarIds: source の値 }`
  - 追加・親 P と Q・`calendarId: 'Q'` → `['Q', 'S']`
  - 追加・親 P と Q・`calendarId: 'S'` → `toThrow(UseCaseError)`（決めたこと 2）
  - 追加・親 P・`calendarId: 'S'` → `['P', 'S']`
  - 運用なし・親 P・`calendarId: 'P'` → `['P']`
  - 置き換え・親 P・`calendarId: 'P'` と `'S'` → どちらも `['S']`
  - `calendarId: 'X'`（S でも親でもない）→ `toThrow(UseCaseError)`
  - `kind: 'regular'`・`'cancellable'` → `toThrow(UseCaseError)`
  - `specialDayOperationCalendarIds`: 追加・親 P と Q → `['P', 'Q', 'S']`、運用なし → `['P', 'Q']`、置き換え → `['S']`
- [ ] **Step 2: 落ちるのを見る** — `npx vitest run src/libs/calendar/domain/special-day.spec.ts`（FAIL: モジュールが無い）
- [ ] **Step 3: 実装する**（`UseCaseError` は `../../../core/classes/custom-error.js`）
- [ ] **Step 4: 通るのを見る** — 同じコマンドで PASS
- [ ] **Step 5: コミット** — `feat: :sparkles: 臨時ダイヤの日の運用のダイヤを決める`

### Task 2: S を読む（`CalendarQuery`・`SpecialDayReader`）

**Files:**
- Modify: `src/libs/calendar/infrastructure/queries/calendar.query.ts`、`src/libs/calendar/calendar.libs.module.ts`
- Create: `src/libs/calendar/usecase/special-day.reader.ts`
- Test: `src/libs/calendar/infrastructure/queries/calendar.query.spec.ts`、`src/libs/calendar/usecase/special-day.reader.spec.ts`

**Interfaces:**
- Consumes: Task 1 の `SpecialDaySource`・`SpecialDay`・`resolveSpecialDay`・`specialDayOperationCalendarIds`
- Produces:
  - `CalendarQuery.findOneSpecialDaySource(params: { id: string }): Promise<SpecialDaySource | null>`（カレンダーが無ければ null。種類は `resolveCalendarKind` で決め、臨時でなくても返す）。`CalendarCancellationSourceModel` の repository を constructor に足す（モデルは `forFeature` に入っている）
  - `@Injectable() class SpecialDayReader { constructor(calendarQuery: CalendarQuery); load(specialId: string): Promise<SpecialDaySource> }`。null か `kind !== 'special'` なら `UseCaseError('臨時ダイヤが見つかりません', { calendarId: specialId })`
  - `CalendarLibsModule` の `providers` と `exports` に `SpecialDayReader`

- [ ] **Step 1: spec を書く**
  - `calendar.query.spec.ts`: 今の spec の作り方に合わせ、親 2 行・設定 1 行・運休させる元 2 行のとき、`parentCalendarIds` と `cancelledCalendarIds` が昇順で、`operationMode` が設定の値、`kind` が `'special'`。カレンダーが無ければ `null`
  - `special-day.reader.spec.ts`: `findOneSpecialDaySource` を `vi.fn()` で差し替え、null → `rejects.toThrow(UseCaseError)`、`kind: 'regular'` → `rejects.toThrow(UseCaseError)`、`kind: 'special'` → その値を返す
- [ ] **Step 2: 落ちるのを見る** — `npx vitest run src/libs/calendar/infrastructure/queries/calendar.query.spec.ts src/libs/calendar/usecase/special-day.reader.spec.ts`
- [ ] **Step 3: 実装する**（親・設定・運休させる元の 3 本は `Promise.all` で並べる）
- [ ] **Step 4: 通るのを見る**
- [ ] **Step 5: コミット** — `feat: :sparkles: 臨時ダイヤの日の材料をまとめて読む`

### Task 3: 運用の列車の SQL に S の日の外し方を足す

**Files:**
- Modify: `src/libs/operation/infrastructure/queries/operation.query.ts`（`#notOtherSpecialTrip`・`findOneWithTrips`・`findManyWithTrips`・`findManyWithTripsWithSelection`・`findOneWithTripsWithSelection`・`#withTripsSelectionQuery`）
- Test: `src/libs/operation/infrastructure/queries/operation.query.spec.ts`、`test/operation-trips.e2e-spec.ts`

**Interfaces:**
- Consumes: Task 1 の `SpecialDayTripScope`（`../../../calendar/domain/special-day.js`）
- Produces（決めたこと 5）:
  - `findManyWithTrips(params: { calendarIds: string[]; scope?: SpecialDayTripScope }): Promise<OperationWithTripsDto[]>`（空の `calendarIds` なら問い合わせずに `[]`）
  - `findManyWithTripsWithSelection(params: { calendarIds: string[]; scope?: SpecialDayTripScope }, selection: Selection): Promise<Record<string, unknown>[]>`
  - `findOneWithTrips(params: { operationId: string; scope?: SpecialDayTripScope }): Promise<OperationWithTripsDto | null>`
  - `findOneWithTripsWithSelection(params: { operationId: string; scope?: SpecialDayTripScope }, selection: Selection): Promise<Record<string, unknown> | null>`
  - WHERE は `operation.calendar_id IN (:...calendarIds)`

結合の ON に入れる条件（決めたこと 1）。`scope` が無ければ今の 1 本だけにする。

```sql
NOT EXISTS (
  SELECT 1 FROM trips otherTrip
  INNER JOIN calendar_special_settings otherSetting ON otherSetting.calendar_id = otherTrip.calendar_id
  WHERE otherTrip.id = tripOperationLists.trip_id
    AND otherTrip.calendar_id <> operation.calendar_id
    [scope があれば] AND otherTrip.calendar_id <> :specialCalendarId
)
[scope があり、cancelledCalendarIds が空でなければ]
AND NOT (
  operation.calendar_id <> :specialCalendarId
  AND EXISTS (SELECT 1 FROM trips cancelledTrip
              WHERE cancelledTrip.id = tripOperationLists.trip_id
                AND cancelledTrip.calendar_id IN (:...cancelledCalendarIds))
)
```

パラメーター名は、ほかの句とぶつからない名前（`specialDaySpecialId`・`specialDayCancelledIds` など）にする。

- [ ] **Step 1: spec を書く**
  - `operation.query.spec.ts`: 今の spec の呼び出しを `{ calendarIds: [id] }` に直す。`scope` を付けたとき、生成した SQL（`getQuery()`）に `specialDaySpecialId` が入り、付けないときは入らない
  - e2e に `describe` を 1 つ足す（今のケースの複製の作り方を使う）。定期 R を複製して、追加の臨時 S（親 R）・別の臨時 T（親 R）・運休日つき C1（`calendar_cancellation_sources` に S）・運休日つき C2（S は無い）を作る。R の運用 1 つに、R・S・T・C1・C2 の列車を 1 本ずつ付け、S の運用 1 つに S と T の列車を付ける
    - `findManyWithTrips({ calendarIds: [R, S], scope: { specialCalendarId: S, cancelledCalendarIds: [C1] } })`: R の運用の列車は R・S・C2、S の運用の列車は S だけ
    - `scope` を付けない `findManyWithTrips({ calendarIds: [R] })`: R の運用の列車は R・C1・C2（今と同じ）
    - 選択の版（`parseSelection({ include: 'trips', fields: { tripOperationList: 'tripId' } }, …)`）と `findOneWithTrips`・`findOneWithTripsWithSelection` も、同じ列車の組
- [ ] **Step 2: 落ちるのを見る** — `npx vitest run src/libs/operation/infrastructure/queries/operation.query.spec.ts`、`npm run dotenv -- npm run test:e2e -- test/operation-trips.e2e-spec.ts`
- [ ] **Step 3: 実装する**（`OperationV3Service` の呼び出しも `{ calendarIds: [calendarId] }` に直し、型を通す）
- [ ] **Step 4: 通るのを見る** — 同じコマンドと `npx vitest run src/libs/operation`
- [ ] **Step 5: コミット** — `feat: :sparkles: 臨時ダイヤの日の運用の列車を引けるようにする`

### Task 4: 3 つの口に `asSpecial` を足す（運用の一覧・運用表・行路図）

**Files:**
- Create: `src/libs/operation/usecase/params/as-special.query.ts`
- Modify: `src/libs/operation/presentation/operation.v3.controller.ts`（`findManyByCalendarId`・`findManyWithTrips`・`findOneWithTrips`）、`src/libs/operation/usecase/operation.v3.service.ts`
- Test: `src/libs/operation/presentation/operation.v3.controller.spec.ts`、`src/libs/operation/usecase/operation.v3.service.spec.ts`

**Interfaces:**
- Consumes: Task 1 の `resolveSpecialDay`・`specialDayOperationCalendarIds`、Task 2 の `SpecialDayReader`、Task 3 の query、今ある `OperationQuery.findManyByCalendarIds`・`findCalendarIdByOperationIds`
- Produces:
  - `export class AsSpecialQuery { @IsOptional() @IsUUID() asSpecial?: string }`。controller は `findOneWithCurrentPosition` の `SearchTimeQuery` と同じく `@Query() query: AsSpecialQuery` で受ける
  - `OperationV3Service` の constructor に `SpecialDayReader` を足す
  - `findManyByCalendarId(params: { calendarId; asSpecial?: string; include?; fields? })`: `asSpecial` があれば `findManyByCalendarIds({ calendarIds: day.operationCalendarIds })`（決めたこと 4）
  - `findManyWithTrips(params: { calendarId; asSpecial?: string; include?; fields? })`: `asSpecial` があれば `{ calendarIds: day.operationCalendarIds, scope: day.tripScope }`
  - `findOneWithTrips(params: { operationId; asSpecial?: string; include?; fields? })`: `asSpecial` があれば S を読み、`findCalendarIdByOperationIds({ operationIds: [operationId] })` の先頭の行の `calendarId` が `specialDayOperationCalendarIds(source)` に無ければ `UseCaseError('運用が臨時ダイヤの日の運用ではありません')`。行が無ければ null（決めたこと 3）。あれば `scope: { specialCalendarId: source.id, cancelledCalendarIds: source.cancelledCalendarIds }`

- [ ] **Step 1: spec を書く**
  - service: `asSpecial` なしのとき、query が今と同じ引数（`{ calendarIds: [calendarId] }`・`scope` なし）で呼ばれ、`SpecialDayReader.load` は呼ばれない
  - service: 追加の S・親 P で `findManyWithTrips({ calendarId: 'P', asSpecial: 'S' })` → query が `{ calendarIds: ['P', 'S'], scope: { specialCalendarId: 'S', cancelledCalendarIds: [...] } }` で呼ばれる。`fields` 付きなら `...WithSelection` が同じ引数で呼ばれる
  - service: `findManyByCalendarId({ calendarId: 'P', asSpecial: 'S' })` → `findManyByCalendarIds({ calendarIds: ['P', 'S'] })`
  - service: `findOneWithTrips` で運用のダイヤが X → `rejects.toThrow(UseCaseError)`。行が無い → `null`
  - controller: `?asSpecial=abc` → 422。`?asSpecial=<uuid>` が service に `asSpecial` として届く（3 つの口それぞれ）
- [ ] **Step 2: 落ちるのを見る** — `npx vitest run src/libs/operation/presentation/operation.v3.controller.spec.ts src/libs/operation/usecase/operation.v3.service.spec.ts`
- [ ] **Step 3: 実装する**
- [ ] **Step 4: 通るのを見る**
- [ ] **Step 5: コミット** — `feat: :sparkles: 運用表と行路図の口で臨時ダイヤの日の運用を返す`

### Task 5: 前後の運用（`itinerary-links`）に `asSpecial` を足す

**Files:**
- Modify: `src/libs/operation/domain/itinerary-link-rule.domain.ts`（`ItinerarySegment`）、`src/libs/operation/infrastructure/queries/itinerary-segment.query.ts`、`src/libs/operation/usecase/itinerary-segment.reader.ts`、`src/libs/operation/usecase/params/operation-itinerary-links.query.ts`、`src/libs/operation/presentation/operation.v3.controller.ts`（`findManyItineraryLinks`）、`src/libs/operation/usecase/operation.v3.service.ts`（`findManyItineraryLinks`・`loadItinerarySegments`）
- Create: `src/libs/operation/domain/special-day-segments.ts`
- Test: `src/libs/operation/domain/special-day-segments.spec.ts`、`itinerary-segment.query.spec.ts`、`itinerary-segment.reader.spec.ts`、`operation.v3.controller.spec.ts`、`operation.v3.service.spec.ts`

**Interfaces:**
- Consumes: Task 1・2 の関数と reader
- Produces:
  - `ItinerarySegment` に `operationCalendarId?: string`・`tripCalendarId?: string | null`・`tripCalendarSpecial?: boolean`（決めたこと 6）
  - `ItinerarySegmentQuery` が 3 つを詰める。`tripCalendarSpecial` は `EXISTS (SELECT 1 FROM calendar_special_settings s WHERE s.calendar_id = trip.calendar_id)` を `addSelect` する
  - `ItinerarySegmentReader` の名前空間を `'itinerary-segments-v3'`
  - `export function filterSegmentsForSpecialDay(segments: readonly ItinerarySegment[], scope: SpecialDayTripScope): ItinerarySegment[]`（Task 3 の SQL と同じ 2 つの条件。`operationCalendarId`・`tripCalendarSpecial` が無い区間は残す）
  - `OperationItineraryLinksQuery` に `asSpecial?: string`（`@IsOptional() @IsUUID()`、`date` と一緒なら検証エラー。今の `NotWithDateConstraint` と同じ形の制約で、文は「asSpecial は date と一緒に使えません」）
  - `findManyItineraryLinks(params: { calendarId?; date?; asSpecial?: string; include?; fields? })`: `asSpecial` があれば `resolveSpecialDay(source, calendarId)` の `operationCalendarIds` を `findManyByCalendarIds` で読み、`filterSegmentsForSpecialDay` で絞ってから `VehicleItineraryReadModel.create` に渡す

- [ ] **Step 1: spec を書く**
  - `special-day-segments.spec.ts`（S・親 P・別の臨時 T・運休日つき C1 を S が運休させる）: P の運用の区間で、列車のダイヤが P・S・null・C2 は残り、T・C1 は外れる。S の運用の区間で、S・C1 は残り、T は外れる
  - `itinerary-segment.query.spec.ts`: 返す行に `operationCalendarId`・`tripCalendarId`・`tripCalendarSpecial` が入る
  - `itinerary-segment.reader.spec.ts`: 名前空間が `'itinerary-segments-v3'`
  - service: `asSpecial` で、外した列車だけを持つ運用のつながりが返らない（運用番号が同じ 2 つの運用のつながりで確かめる）。`asSpecial` なしでは今と同じ
  - controller: `?date=2026-12-22&asSpecial=<uuid>` → 422。`?calendarId=<uuid>&asSpecial=<uuid>` が service に届く
- [ ] **Step 2: 落ちるのを見る**
- [ ] **Step 3: 実装する**
- [ ] **Step 4: 通るのを見る** — `npx vitest run src/libs/operation src/libs/operation-sighting src/libs/trip-block`（区間の型を使うほかの所も流す）
- [ ] **Step 5: コミット** — `feat: :sparkles: 前後の運用の口で臨時ダイヤの日のつながりを返す`

### Task 6: 手元の api で 4 つの口を確かめる

**Files:** なし（確かめるだけ）

- [ ] **Step 1:** `npm run test` と `npx tsc --noEmit` と `npx eslint`（変えたファイル）が通る
- [ ] **Step 2:** 手元の api（コンテナを作り直す）に、手元の DB の臨時ダイヤ（無ければ e2e と同じ形で作り、確かめたら消す）で 4 つの口を `asSpecial` 付きと無しで叩き、付けないときの応答が master の api と同じこと、付けたときに S の列車が親の運用に出ることを確かめる。`calendarId` に別のダイヤを渡すと 422

### Task 7: ADR-0030

**Files:**
- Create: `docs/adr/0030-special-day-operations-as-special.md`

- [ ] **Step 1:** 決めたこと（口の意味は変えず `asSpecial` で臨時の日の形を返す、`calendarId` と組で使う、列車の外し方の 2 つの条件、名前空間を v3 に上げた）、退けた案（日付で選ぶ・新しい口を作る）、ADR-0026・0027 との関係を書く。natural-japanese と yomiyasu で推敲する
- [ ] **Step 2: コミット** — `docs: :memo: 臨時ダイヤの日の運用を返す引数の ADR を足す`

## 出すとき

- PR は 1 つ（Task 1〜7）。CI が通ってから `gh pr merge --merge`。版上げは minor（feat）。どれもユーザーの許可を取ってから
- api を先に出す。出したあとに本番で、存在しない id の `asSpecial` で 422 が返ることだけ確かめる（本番の DB には書かない）

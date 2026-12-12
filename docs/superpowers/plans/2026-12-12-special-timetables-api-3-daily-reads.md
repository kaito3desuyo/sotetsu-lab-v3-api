# 臨時ダイヤ API 段 3: 子を束ねた取得・その日のダイヤでの読み取り Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 定期ダイヤを指定した列車の取得が運休日つきダイヤの列車も返すようにし、日付で動く読み取り（列車・運用・行程・目撃）をその日に有効なダイヤ全部で行い、`trips.extra_calendar_id` を消す。

**Architecture:** その日の運用をどのカレンダーから取るか（置き換え・追加・持たない）は、I/O の無い関数 `resolveDailyOperationCalendarIds` で決める。日付からその日のダイヤを組むのは usecase の `DailyTimetableReader` で、API 1 の `findManyActiveBySpecificDate` を使う。列車・運用・行程の読み取りは、カレンダー id の配列を受ける形に広げ、運用と行程はカレンダーごとの共有キャッシュを束ねて返す。

**Tech Stack:** NestJS 12・TypeORM 1.x・PostgreSQL（Supabase）・Vitest

**Spec:** `docs/superpowers/specs/2026-12-11-special-timetables-design.md`（土台は `docs/superpowers/specs/2026-10-12-special-trips-design.md` の 3.3・3.5・4.3・4.4）。API 2 の決めごとは ADR-0025。

## 段の中の位置

API 1（#235）と API 2（#236）は v4.15.0 で本番に出ている。この段を出すと、ADR-0025 の「API 3 より前に本番で replaced-trips を呼ばない」が解ける。client 1（日付で動くページを集まりに移す）はこの段の後。

## 2026-12-12 にユーザーと決めたこと

- `GET /v3/trip-blocks?calendarId=<定期>` は、いつも子の運休日つきダイヤの列車も返す（指定は要らない）。運休日つきは利用者に見せない入れ物なので、今の client を直さなくても列車が消えない。臨時の列車は `includeSpecials=true` を付けたときだけ返す
- 目撃の一覧・目撃の投稿・時刻断面の中で日付から定期を 1 つ決めている所も、この段でその日に有効なダイヤ全部に移す

## 私が決めたこと（違えば言ってほしい）

- 日付で動くページの列車は `GET /v3/trip-blocks?calendarIds=a,b,c&tripDirection=` で取る（spec 4.4 のとおり）。`calendarIds` は渡した id だけを見て、子を足さない。臨時の日は運休日つきダイヤが有効でないので、子を足すと抜けたはずの定期列車が戻るからだ。`calendarId` と `calendarIds` はどちらか 1 つだけ
- その日の運用は spec 2.3 のとおり日付で取る: `GET /v3/operations/active?date=`。行程も同じく `GET /v3/operations/itinerary-links?date=` を足す（`calendarId` とどちらか 1 つ）。運用の選び方は API が持つ
- 運用と行程の共有キャッシュは、今のカレンダーごとのものをそのまま使い、日付の口はそれを束ねる。キーにカレンダーの組を入れないので、日が変わっても当たる
- 目撃の投稿で、その日の運用のうち同じ運用番号が 2 つ見つかったら `UnexpectedError`（500）にする。API 2 は append どうしのぶつかりしか拒否しておらず、append の臨時と定期の運用番号がぶつかる入力はまだ止められないため、データの不整合として扱う
- spec 4.3 の「親と子のカレンダーを calendar_dates つきで返す口」は作らない。時刻表の ◆ と注記（client 3）は、API 2 の `GET /v3/special-timetables?parentCalendarId=` が返す運転日（`operatingDates`）で足りる。運休日つきの運休日は、結んだ臨時の運転日を合わせたものなので client で出せる
- 時刻断面の「ダイヤ改正日」（`calendar.startDate`）は、その日に有効な定期のうち `startDate` がいちばん新しいものから取る

## Global Constraints

- query は `createQueryBuilder` だけで書く。anti-join は `NOT EXISTS (subQuery)`
- ESM: 相対 import は `.js` 付き。strict。`as any`・`@ts-ignore` は使わない
- 共有キャッシュのタグは `calendarCacheTags`（`calendar:<id>`）。書き込み側（ADR-0025）は、触ったカレンダーとその親の `calendar:<id>` を捨てる
- 日付の形式は `YYYY-MM-DD`。日付の口は `@IsDateString` ではなく既存の `DateQuery`（`src/libs/calendar/usecase/params/date.query.ts`）と同じ検め方にする
- Cache-Control は、増やす日付の口も TIMETABLE（`private, max-age=3600`）。`cache-control.routes.spec.ts` の数を合わせる
- migration は `npm run migration:generate` で作る。制約名は既定のまま
- テストと migration は SWC を使うのでサンドボックスの外で流す。e2e は手元の DB（localhost:54322）だけ。`npm run dotenv -- npx vitest run --config vitest.config.e2e.ts <file>`
- コミットは Conventional Commits＋絵文字。ドメイン名は日本語。メッセージは `-F` のファイルで渡す

## Review Focus

1. 直通の trip_block で、1 本だけが運休日つきに移ったとき: `calendarIds`（臨時の日の集まり）で取ると、その 1 本は返らない（今の `leftJoinAndSelect('tripBlock.trips')` は絞らないので、ほかの列車につられて戻る）→ Task 3 のテスト
2. 臨時の日に `trip-blocks?calendarId=<定期>`: 運休日つきの列車も、元の定期の列車も返る（ダイヤで開くページは日付に関係なく全部見せる）→ Task 3 のテスト
3. 置き換えの臨時が有効な日の運用に、親の定期の運用が混ざらない。追加の臨時の運用は親の運用と並ぶ → Task 1・Task 4 のテスト
4. 臨時が 1 つも無い日は、日付の口がいまの `calendarId` の口と同じ中身を返す → Task 4 のテスト
5. その日に有効なダイヤが 1 つも無い日（calendar_dates の写しが切れた先など）: 日付の口は空の配列、目撃の投稿は今と同じ「対象日の運行情報が見つかりません」→ Task 2・Task 5 のテスト

---

### Task 1: その日の運用を取るカレンダーを決める関数

**Files:**
- Create: `src/libs/calendar/domain/daily-operation-calendars.ts`
- Test: `src/libs/calendar/domain/daily-operation-calendars.spec.ts`

**Interfaces:**
- Produces:
  ```ts
  export type ActiveCalendarSummary = {
      id: string;
      kind: CalendarKind;
      parentCalendarIds: string[];
      operationMode: OperationMode | null;
  };
  /** 昇順にそろえた id。運休日つきは運用を持たないので入らない */
  export function resolveDailyOperationCalendarIds(
      active: readonly ActiveCalendarSummary[],
  ): string[];
  ```

- [ ] **Step 1: テストを書く**（`it` の名前と期待値）
  - 定期 R だけ → `[R]`
  - 定期 R＋replace の臨時 S（親 R）→ `[S]`
  - 定期 R＋append の臨時 A（親 R）→ `[A, R]` を昇順で
  - 定期 R＋none の臨時 N（親 R）→ `[R]`
  - 定期 R＋運休日つき C（親 R）→ `[R]`
  - 定期 R1・R2＋replace の臨時 S（親 R1）→ R1 の代わりに S、R2 はそのまま
  - replace の臨時 S が有効で、親 R が有効でない（データの崩れ）→ `[S]` を返す（親が無くても臨時の運用は使う）
  - 空 → `[]`
- [ ] **Step 2: 流して落ちるのを見る** `npx vitest run src/libs/calendar/domain/daily-operation-calendars.spec.ts`
- [ ] **Step 3: 実装する** 有効な replace の臨時の親を集め、その親に当たる定期を外し、replace と append の臨時を足す
- [ ] **Step 4: 流して通るのを見る**
- [ ] **Step 5: コミット** `feat: :sparkles: その日の運用を取るカレンダーを決める関数を足す`

### Task 2: 日付からその日のダイヤを組む `DailyTimetableReader`

**Files:**
- Create: `src/libs/calendar/usecase/daily-timetable.reader.ts`
- Test: `src/libs/calendar/usecase/daily-timetable.reader.spec.ts`
- Modify: `src/libs/calendar/calendar.libs.module.ts`（provider と export に足す）

**Interfaces:**
- Consumes: `CalendarQuery.findManyActiveBySpecificDate({ date })`（API 1）、Task 1 の `resolveDailyOperationCalendarIds`
- Produces:
  ```ts
  export type DailyTimetable = {
      date: string;
      /** その日に有効な定期。startDate の新しい順 */
      regulars: ActiveCalendarDto[];
      /** 列車を取るカレンダー（その日に有効なもの全部）。昇順 */
      tripCalendarIds: string[];
      /** 運用を取るカレンダー（Task 1）。昇順 */
      operationCalendarIds: string[];
  };
  @Injectable() export class DailyTimetableReader {
      /** 有効なカレンダーが 1 つも無ければ null */
      resolve(date: string): Promise<DailyTimetable | null>;
  }
  ```

- [ ] **Step 1: テストを書く**（`CalendarQuery` をモックする）
  - 有効なカレンダーが空 → `null`
  - 定期 R＋append A＋運休日つき C → `tripCalendarIds` は `[A, C, R]` の昇順、`operationCalendarIds` は `[A, R]` の昇順、`regulars` は R だけ
  - 定期が 2 つ（startDate 2026-03-14 と 2027-03-13）→ `regulars[0]` は 2027-03-13 の方
- [ ] **Step 2: 落ちるのを見る** `npx vitest run src/libs/calendar/usecase/daily-timetable.reader.spec.ts`
- [ ] **Step 3: 実装する**
- [ ] **Step 4: 通るのを見る**
- [ ] **Step 5: コミット** `feat: :sparkles: 日付からその日のダイヤを組む読み取りを足す`

### Task 3: trip-blocks を子を束ねて・複数のカレンダーで取る

**Files:**
- Modify: `src/libs/trip-block/usecase/params/trip-block-find-many-by-filter.query.ts`
- Modify: `src/libs/trip-block/presentation/trip-block.v3.controller.ts`
- Modify: `src/libs/trip-block/usecase/trip-block.v3.service.ts`
- Modify: `src/libs/trip-block/infrastructure/queries/trip-block.query.ts`（`findManyByFilter` と `findManyByFilterWithSelection`）
- Modify: `src/libs/calendar/infrastructure/queries/calendar.query.ts`（子の id を引くメソッドを足す）
- Test: 上の各 `.spec.ts`

**Interfaces:**
- Consumes: なし
- Produces:
  - クエリ `TripBlockFindManyByFilterQuery`: `calendarId?: string`（UUID）・`calendarIds?: string[]`（`a,b,c` を配列にして各要素 UUID。1〜20 個）・`includeSpecials?: boolean`（`'true'` のときだけ true）・`tripDirection`。`calendarId` と `calendarIds` がどちらも無い、または両方ある → 422
  - `CalendarQuery.findChildCalendarIds(params: { parentCalendarId: string; kinds: ('special' | 'cancellable')[] }): Promise<string[]>`（`calendar_parents` から引き、`calendar_special_settings` の有無で種類を分ける。昇順）
  - `TripBlockQuery.findManyByFilter(params: { calendarIds: string[]; tripDirection: number })`（`WithSelection` も同じ）。絞り込みの innerJoin と、返す `trips` の leftJoin の両方を `calendarId IN (:...calendarIds)` で絞る
  - `TripBlockV3Service.findManyByFilter` は `calendarId` なら `[calendarId, ...子の運休日つき, ...(includeSpecials ? 子の臨時 : [])]` に広げ、`calendarIds` ならそのまま使う。共有キャッシュは namespace `trip-blocks-v2`、key `[昇順の id を , でつないだもの, tripDirection, selectionCacheKey]`、tags は広げた id 全部の `calendarCacheTags`

- [ ] **Step 1: テストを書く**
  - query の spec: `calendarIds` の 2 つの IN が SQL に出る。leftJoin の `trips` にも IN の条件が付く
  - service の spec: `calendarId=R` で子に運休日つき C と臨時 S がある → `includeSpecials` 無しで `[C, R]`、有りで `[C, R, S]` を query に渡す。キーとタグも同じ組
  - service の spec: `calendarIds=[R, S]` → 子を引かずにそのまま渡す
  - パラメータの spec: 両方無し・両方あり・`calendarIds` に UUID でないもの・21 個 → 422
- [ ] **Step 2: 落ちるのを見る**
- [ ] **Step 3: 実装する**
- [ ] **Step 4: 通るのを見る** `npx vitest run src/libs/trip-block src/libs/calendar/infrastructure/queries`
- [ ] **Step 5: e2e を足す**（`test/daily-reads.e2e-spec.ts`。ロールバックするトランザクションの中で、API 2 の `SpecialTimetableV3Service` で replace の臨時を作り、直通の trip_block の 1 本を replaced-trips で運休日つきへ移す）
  - `calendarId=<定期>` → 移した 1 本も、同じ block のほかの列車も返る
  - その臨時の運転日の `DailyTimetableReader.resolve` の `tripCalendarIds` を `calendarIds` に渡す → 移した 1 本は返らず、同じ block のほかの列車は返る
- [ ] **Step 6: e2e を流す**
- [ ] **Step 7: コミット** `feat: :sparkles: 列車の取得で運休日つきダイヤを束ね、複数のダイヤを受けるようにする`

### Task 4: その日の運用と行程を日付で取る

**Files:**
- Modify: `src/libs/operation/infrastructure/queries/operation.query.ts`（`findManyByCalendarIds`）
- Modify: `src/libs/operation/usecase/itinerary-segment.reader.ts`（`findManyByCalendarIds`）
- Modify: `src/libs/operation/usecase/operation.v3.service.ts`
- Modify: `src/libs/operation/presentation/operation.v3.controller.ts`
- Modify: `src/libs/operation/usecase/params/operation-calendar.query.ts`（`calendarId` と `date` のどちらか 1 つ）
- Modify: `src/core/modules/cache-control/cache-control.routes.spec.ts`
- Test: 上の各 `.spec.ts`

**Interfaces:**
- Consumes: Task 2 の `DailyTimetableReader.resolve`
- Produces:
  - `GET /v3/operations/active?date=YYYY-MM-DD`（`include`・`fields` は `GET /v3/operations/calendar/:calendarId` と同じ）→ その日の運用。並びは今の口と同じ規則で、カレンダーをまたいで並べ直す。有効なカレンダーが無ければ `[]`
  - `GET /v3/operations/itinerary-links?date=` → その日の `operationCalendarIds` の行程を束ねたもの
  - `ItinerarySegmentReader.findManyByCalendarIds(params: { calendarIds: string[] }): Promise<ItinerarySegment[]>`（id ごとに今の `findManyByCalendarId` を呼んでつなぐ）
  - `OperationQuery.findManyByCalendarIds(params: { calendarIds: string[] }): Promise<OperationDetailsDto[]>`

- [ ] **Step 1: テストを書く**
  - service: replace の臨時が有効な日 → 臨時の運用だけを query に頼む（Task 2 をモック）
  - service: 有効なカレンダーが無い日 → `[]`、query を呼ばない
  - service: 臨時の無い日の `?date=` と `calendar/:calendarId` が同じ id で query を呼ぶ
  - reader: 2 つの id → 2 回 `getOrLoad`（キーはそれぞれ `[id]`）を呼び、結果をつなぐ
  - パラメータ: `itinerary-links` に `calendarId` と `date` の両方・どちらも無し → 422
- [ ] **Step 2: 落ちるのを見る**
- [ ] **Step 3: 実装する**
- [ ] **Step 4: 通るのを見る** `npx vitest run src/libs/operation src/core/modules/cache-control`
- [ ] **Step 5: e2e に足す**（Task 3 のファイル）: 臨時の運転日の `operations/active` は臨時の運用を返し、親の運用を返さない
- [ ] **Step 6: コミット** `feat: :sparkles: その日の運用と行程を日付で取る口を足す`

### Task 5: 目撃の読み書きをその日のダイヤに移す

**Files:**
- Modify: `src/libs/operation-sighting/usecase/operation-sighting.v3.service.ts`（`#resolveOperationContext`）
- Modify: `src/libs/operation-sighting/usecase/operation-sighting.v3.list.service.ts`（鉄道日ごとの引き継ぎ）
- Modify: `src/libs/operation-sighting/usecase/operation-sighting.v3.time-cross-section.service.ts`（`TimeCrossSectionSource`）
- Modify: `src/libs/operation/infrastructure/queries/operation.query.ts`（`findManyByCalendarIdsAndOperationNumber`）
- Test: 上の各 `.spec.ts`

**Interfaces:**
- Consumes: Task 2 の `DailyTimetableReader`、Task 4 の `OperationQuery.findManyByCalendarIds`・`ItinerarySegmentReader.findManyByCalendarIds`
- Produces:
  - `OperationQuery.findManyByCalendarIdsAndOperationNumber(params: { calendarIds: string[]; operationNumber: string }): Promise<OperationDetailsDto[]>`
  - `TimeCrossSectionSource` の `calendar()` を `daily(): Promise<DailyTimetable | null>` に、`operationsOf(calendarId)`・`itineraries(calendarId)` を `operationsOf(calendarIds: string[])`・`itineraries(calendarIds: string[])` に替える。memo のキーは昇順の id を `,` でつないだもの
  - 「ダイヤ改正日」は `daily.regulars[0].startDate`。`regulars` が空なら、今の `calendar` が null のときと同じ扱い

- [ ] **Step 1: テストを書く**
  - 投稿: 追加の臨時の運用番号 91K → 臨時の運用で受け付ける
  - 投稿: その日のダイヤが無い → 今と同じ 422（`reason: 'calendar_not_found'`）
  - 投稿: その日の運用に 91K が 2 つ → `UnexpectedError`
  - 投稿: 運用番号が無い → 今と同じ 422（`reason: 'operation_not_found'`）
  - 一覧: 鉄道日ごとに `resolve` を 1 回呼び、`operationCalendarIds` で運用と行程を引く
  - 時刻断面: 既存の spec を新しい source の形に直し、置き換えの臨時が有効な日は臨時の運用番号で `expectedSighting` が付く
- [ ] **Step 2: 落ちるのを見る**
- [ ] **Step 3: 実装する**
- [ ] **Step 4: 通るのを見る** `npx vitest run src/libs/operation-sighting src/libs/operation`
- [ ] **Step 5: コミット** `feat: :sparkles: 目撃の読み書きをその日に有効なダイヤ全部で行う`

### Task 6: `trips.extra_calendar_id` を消す

**Files:**
- Modify: `src/libs/trip/infrastructure/models/trip.model.ts`・`src/libs/trip/domain/trip.domain.ts`・`src/libs/trip/usecase/dtos/`（create・replace・base・validatable・details）・`src/libs/trip/usecase/builders/trip.domain.builder.ts`・`src/libs/trip/infrastructure/builders/trip.model.builder.ts`・`src/libs/trip/usecase/trip-selection-columns.ts`
- Modify: spec（`trip-block.v3.controller.spec.ts`・`trip-block.cli.service.spec.ts`・`trip-block.query.spec.ts`・`trip.domain.builder.spec.ts`・`trip.query.spec.ts`）
- Create: `db/migrations/<generate の名前>-DropTripExtraCalendarId.ts`

**Interfaces:**
- Produces: 列車の応答から `extraCalendarId` が無くなる。入力に来た `extraCalendarId` は whitelist で捨てる（`forbidNonWhitelisted: false` なので 422 にならない。client は client 1 で直す）

- [ ] **Step 1: 列とプロパティを消し、tsc と既存の spec を通す** `npx tsc --noEmit -p tsconfig.json` と `npm run test`
- [ ] **Step 2: migration を generate する** `npm run migration:generate -- db/migrations/DropTripExtraCalendarId`。中身が列・FK・インデックスの DROP だけで、down で戻せることを見る
- [ ] **Step 3: 手元の DB に流す** `npm run migration:run`。本番の値が全部 null であること（ADR-0011）は、本番に流す前にユーザーが `SELECT count(*) FROM trips WHERE extra_calendar_id IS NOT NULL` で確かめる（手順を PR に書く）
- [ ] **Step 4: コミット** `refactor: :fire: 列車の extra_calendar_id を消す`

### Task 7: ADR と文書

**Files:**
- Create: `docs/adr/0026-daily-timetable-reads.md`
- Modify: `docs/adr/0025-calendar-aggregate-and-timetable-service.md`（「API 3 より前に replaced-trips を呼ばない」に、この段で解けたと 1 行）
- Modify: `CLAUDE.md`（「共有キャッシュ」の項に、日付の口はカレンダーごとのキャッシュを束ねること）

- [ ] **Step 1: ADR-0026 を書く** 決定: `calendarId` は運休日つきを必ず束ねる・`calendarIds` は束ねない・運用は日付で取り選び方は API が持つ・キャッシュはカレンダーごとで日付の口は束ねる・投稿で運用番号が 2 つあれば 500。結果: replaced-trips を本番で使えるようになる・client 1 は `/calendars/active` と `calendarIds`・`operations/active` に移る
- [ ] **Step 2: natural-japanese と yomiyasu で推敲する**
- [ ] **Step 3: 全体のテストと e2e を流す** `npm run test` と Task 3 の e2e
- [ ] **Step 4: コミット** `docs: :memo: その日のダイヤで読む決めごとを ADR-0026 にする`

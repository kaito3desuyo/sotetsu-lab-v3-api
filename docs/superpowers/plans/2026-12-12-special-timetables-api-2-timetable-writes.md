# 臨時ダイヤ API 段 2: カレンダーの集約と臨時ダイヤの書き込み Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** カレンダー 1 行を集約ルートにし、カレンダーをまたぐ決まりをドメインサービス `TimetablePolicy` で守りながら、臨時ダイヤの作成・変更・削除・運転日・置き換える定期列車を書き込めるようにする。既存の calendar_dates の書き込みもこの決まりを通す。

**Architecture:** 集約は `Calendar`（ルート＝`calendars` の 1 行）で、`RegularCalendar`・`SpecialCalendar`・`CancellableCalendar` が継承する。calendar_dates とサブテーブルの行は持ち主のカレンダーの集約に入る。`TimetablePolicy`（domain・I/O なし・`NextOperationPolicy` と同じ static の形）が、読み込み済みのカレンダーと列車の今の `calendar_id` を受け取って決まりを確かめ、作る・直す・消すカレンダーと列車の付け替えを返す。usecase の service が 1 トランザクションの中で、親の定期をロックして `CalendarRepository` で読み、`TimetablePolicy` を呼び、`CalendarRepository` と `TripCalendarCommand` で保存する。運休日つきの calendar_dates は、親の行と「結んだ臨時の運転日」から純粋関数で毎回作り直す。

**Tech Stack:** NestJS 12・TypeORM 1.x・PostgreSQL・Vitest

**Spec:** `docs/superpowers/specs/2026-12-11-special-timetables-design.md`（土台 `docs/superpowers/specs/2026-10-12-special-trips-design.md` の 3.4・3.5・4.5）。API 1 の結果は ADR-0024。

## 段の位置

API 1（#235・マージ済み）の次。API 3（子を束ねた取得・`calendarIds`・その日の運用・`extra_calendar_id` の削除）はこの後。

## 今の作り（コードの地図から）

- calendars を作る・直す口は無い（seed と SQL だけ）。calendar_dates は `POST /v3/calendar-dates`・`DELETE /v3/calendar-dates/:id`（`@RBAC(EDITOR, MANAGER)`・1 行ずつ・トランザクション無し・CDN の `calendar:<id>` だけ失効）
- 列車の書き込みは trip-blocks の 4 口（`TripBlockV3Service`）。書いたら `calendar:` タグで CDN と共有キャッシュを失効させ、socket に `{ type: 'timetable' }` を送る（`#invalidateCalendars`）
- operations を書く口は無い（SQL だけ）。trip_operation_lists は列車の子として書かれる
- 集約の例は `TripBlock`（4 表を cascade で保存）と `User`（`UserCommand.save(user, manager)` で呼び出し側のトランザクションに乗る）。`src/core/classes` に `Entity`・`AggregatedRoot`・`UniqueEntityId`・`WatchedList`
- `UseCaseError` は `UseCaseErrorFilter` が 422 にする

## 計画で決めたこと（Ruling）

1. **集約とロック（2026-12-12 ユーザーと決めた）:** 集約ルートはカレンダー 1 行。臨時が親を複数持てるので、「定期 1 つとその子」を 1 つの集約にはしない。またぐ決まりはドメインサービス `TimetablePolicy` で守る。読み書きとトランザクションは usecase の service が持ち、domain には `@Injectable` も `EntityManager` も入れない（既存の domain にも 1 つも無い）。規則違反は既存の domain と同じく `UseCaseError`（名前のずれは別のリファクタで扱う・2026-12-12 ユーザーと決めた）同時の書き込みは、書き込みに関わる定期の行を `FOR UPDATE` で押さえて直列にする（臨時・運休日つきは必ず定期を親に持つので、定期を押さえれば足りる）
2. **`calendar-date:<日付>` のタグは作らない（spec 3.1 を変える）:** 日付で開くダイヤグラム（client 4）は、その日に有効なカレンダーすべての `calendar:<id>` を付ける。その日の定期は必ず含まれる。臨時・運休日つきを書き換えたら、それ自身と親の定期の `calendar:<id>` を失効させれば、運転日を足した日のページも、外した日のページも、その日の定期のタグで捨てられる。190 日分の日付のタグを送らずに済む（失効は 1 回の書き込みで数本）。親のタグを捨てると親の時刻表のページも捨てるが、書き込みはまれなので構わない
3. **手で入れる運休日（`PUT /v3/trips/:id/removed-dates`）と、置き換え（replace）の運用のコピーは段 2b に回す:** 運用を書く口がそもそも無く、置き換えのコピーは、定期の列車に臨時の運用の trip_operation_lists を足す。今の client の編集画面は列車 1 本に区間を 1 つしか持てず、保存のたびに作り直すので、足した区間を消してしまう（落とし穴は memory の臨時列車の設計にある）。花博に要るのは「追加」と「持たない」で、どちらも運用は SQL で入れられる。この段では `operation_mode` に `replace` を保存でき、同じ日に replace が 2 つ重なるのを拒むところまで入れる
4. **運休日つきは「親＋結んだ臨時の集まり」で 1 つ:** spec 3.4 の 2「同じ親・同じ運休日の集まりは 1 つ」を、手の運休日が無いこの段では「同じ親・同じ臨時の集まり」と同じに読む。名前は `<親の名前>（<臨時の名前を「・」で結ぶ>の日は運休）`
5. **calendars の曜日・期間を SQL で変えたとき:** API に口が無いので、運休日つきの写しや臨時の期間への反映（spec 3.4 の 5 のうち曜日・期間の分）はこの段では追わない。ADR に残りの課題として書く。calendar_dates の変更は Task 5 で写す

## Global Constraints

- GTFS のメインテーブル（`calendars`・`calendar_dates`）には列を足さない
- 種類は ADR-0024 の見分け方（`calendar_special_settings` があれば special、`calendar_parents` だけなら cancellable、どちらも無ければ regular）
- 臨時: 曜日はすべて false。期間は親の期間を合わせた範囲（開始は親の最小、終わりは親の最大。どれかの親の終わりが null なら null）。運転日は type1 を 1 日ずつ。運転日はどれかの親が有効な日だけ。`service_id` は親と同じ（親どうしで違えば拒否）
- 運休日つき: 親は 1 つ。曜日・期間は親の写し。calendar_dates は 2.3 の関数で作る。列車が 0 本になったら消す
- 同じ日に replace の臨時が 2 つ以上有効になるのは拒否。append の臨時どうしで、同じ日に同じ運用番号（`operations.operation_number`）を持つのは拒否。replace の臨時は親が 1 つだけ
- 1 回の書き込みは 1 トランザクション。途中で止まって「定期と延長版が同じ日に両方走る」データを残さない
- 書き込みの口は `@RBAC(Role.EDITOR, Role.MANAGER)`。書いたあと、関わったカレンダーとその親の `calendar:<id>` で `cdnInvalidation.invalidate` と `sharedCache.invalidate`、`socketSignal.send({ type: 'timetable' })`（`TripBlockV3Service#invalidateCalendars` にそろえる）
- query は `createQueryBuilder` だけ。ESM の `.js`。strict。`as any` なし
- 規則違反は `UseCaseError`（422）。メッセージは日本語、`context` に id と日付を入れる
- テストと e2e はサンドボックスの外。コミットは Conventional Commits＋絵文字、`-F` で渡す

## Review Focus

1. 祝日に土休日ダイヤが type1 を持つ日（平日の曜日）に臨時が走る → その土休日ダイヤの運休日つきには、その日の type1 を写さず、行を置かないことで運休にする（Task 1）
2. 臨時の運転日を 1 日外す → その日だけ、結んだ運休日つきの運休が消え、列車は元どおり走る（Task 4）
3. 1 本の定期列車を 2 つの臨時が置き換える → 運休日つきは 1 つで、運休日は 2 つの運転日を合わせたもの。片方の臨時を消すと、もう片方だけの運休日つきに移る（Task 4）
4. 置き換える列車の指定を空にする → 列車は親の定期に戻り、空になった運休日つきは消える（Task 4）
5. `POST /v3/calendar-dates` で運休日つき・臨時に直接書く → 422。定期に書く → 子の運休日つきにも同じトランザクションで写る（Task 5）

---

### Task 1: カレンダーの有効判定と、運休日つきの行を作る関数

**Files:**
- Create: `src/libs/calendar/domain/calendar-rule.ts`・`calendar-rule.spec.ts`

**Interfaces:**
- Produces:
  - `interface CalendarRule { sunday…saturday: boolean; startDate: string | null; endDate: string | null }`（日付は `YYYY-MM-DD`）
  - `interface CalendarDateRow { date: string; exceptionType: 1 | 2 }`
  - `isActiveOn(rule: CalendarRule, rows: readonly CalendarDateRow[], date: string): boolean` — 期間の外なら false。期間の中は `(曜日が合う && その日の type2 が無い) || その日の type1 がある`（`resolveActiveCalendarIds` と同じ式）
  - `buildCancellableRows(params: { parentRule: CalendarRule; parentRows: readonly CalendarDateRow[]; cancelledDates: readonly string[] }): CalendarDateRow[]` — 運休日つきの規則は親の写し。各日について「親が有効 && 運休日でない」を有効とし、それを運休日つきの曜日規則で表すのに要る最小の行を返す（曜日が合うのに無効なら type2、曜日が合わないのに有効なら type1）。対象の日は、親の行の日と運休日の和集合だけ。日付の昇順
  - `expandOperatingDates` は作らない（まとめて入れる補助は client）

- [ ] **Step 1: spec を書く**
  - `isActiveOn`: 平日ダイヤ（月〜金）は 2027-03-22（月）に有効、2027-03-21（日）に無効、期間の外は無効、type2 の日は無効、type1 の日は曜日が合わなくても有効
  - `buildCancellableRows`: 土休日ダイヤ（土日・祝日 2027-03-22（月・振替を例に）に type1）で、運休日 `['2027-03-20', '2027-03-22']` → `[{ date: '2027-03-20', exceptionType: 2 }]`（3/22 は type1 を写さないので行が無い）。運休日が空なら親の行と同じものを返す。親が type2 を持つ日（土曜を休む例）が運休日にも入っても、行は type2 の 1 つ
- [ ] **Step 2: 落ちるのを見る** — `npx vitest run src/libs/calendar/domain/calendar-rule.spec.ts`
- [ ] **Step 3: 実装する**
- [ ] **Step 4: 通るのを見る**
- [ ] **Step 5: コミット** — `feat: :sparkles: カレンダーの有効判定と運休日つきの日付を作る関数を足す`

### Task 2: カレンダーの集約（`Calendar` と 3 つの種類）

**Files:**
- Create: `src/libs/calendar/domain/calendar.domain.ts`（`Calendar` と 3 つの種類を 1 ファイルに。長くなったら種類ごとに分けてよい）・`calendar.domain.spec.ts`

**Interfaces:**
- Consumes: Task 1
- Produces（ルートは `AggregatedRoot` を継承。id は `UniqueEntityId`。新しく作るものは id を作る）:
  - `abstract class Calendar`: 共通の props `{ serviceId: string; calendarName: string; rule: CalendarRule; rows: CalendarDateRow[] }`。`abstract readonly kind: CalendarKind`。`isActiveOn(date): boolean`（Task 1 の `isActiveOn`）
  - `RegularCalendar extends Calendar`: `replaceRows(rows: CalendarDateRow[]): void`（同じ日の行が 2 つあれば `UseCaseError`）
  - `SpecialCalendar extends Calendar`: 追加の props `{ parentIds: string[]; operationMode: OperationMode; operatingDates: string[]（昇順・重複なし） }`。`static create(input: { serviceId; calendarName; parents: RegularCalendar[]; operationMode; operatingDates })` — parents が空・親どうしで serviceId が違う・operatingDates の重複・replace で親が 2 つ以上を `UseCaseError` で拒む。rule は曜日すべて false と、親の期間を合わせた範囲（開始は最小、終わりは最大、どれかが null なら null）。rows は operatingDates の type1。`update(patch: Partial<{ calendarName; parents: RegularCalendar[]; operationMode; operatingDates }>)` も同じ検査をし、rule と rows を作り直す
  - `CancellableCalendar extends Calendar`: 追加の props `{ parentId: string; sourceSpecialIds: string[]（昇順） }`。`static createFor(parent: RegularCalendar, sources: SpecialCalendar[])`・`rebuild(parent: RegularCalendar, sources: SpecialCalendar[])` — rule は親の写し、rows は `buildCancellableRows`（運休日は sources の運転日の和）、名前は Ruling 4 の形。`sourceKey(): string`（`parentId` と sourceSpecialIds を `|` で結ぶ）

- [ ] **Step 1: spec を書く**
  - `SpecialCalendar.create` の拒否 4 つ。期間: 親 2 つ（2027-03-13〜null と 2027-03-13〜2027-09-30）→ 開始 2027-03-13・終わり null
  - `update` で運転日を変えると rows が変わる
  - `CancellableCalendar.rebuild` で sources が増えると rows と名前が変わる。Review Focus 1（祝日の type1 の日に運休）をここでも 1 本
- [ ] **Step 2〜4: 落ちる → 実装 → 通る**（`npx vitest run src/libs/calendar/domain`）
- [ ] **Step 5: コミット** — `feat: :sparkles: カレンダーを集約ルートにして定期・臨時・運休日つきのクラスを足す`

### Task 3: `CalendarRepository` と e2e

**Files:**
- Create: `src/libs/calendar/infrastructure/repositories/calendar.repository.ts`・`calendar.repository.spec.ts`
- Create: `test/calendar-repository.e2e-spec.ts`
- Modify: `src/libs/calendar/calendar.libs.module.ts`（provider と export）

**Interfaces:**
- Consumes: Task 2
- Produces（どれも呼び出し側の `EntityManager` で動く。`UserCommand.save(user, manager)` と同じ形）:
  - `findById(manager: EntityManager, id: string, options?: { lock?: boolean }): Promise<Calendar | null>` — calendars の行と、その calendar_dates・自分の `calendar_parents`・`calendar_special_settings`・`calendar_cancellation_sources` の行を読み、ADR-0024 の見分け方で種類のクラスを作る。`lock` なら calendars の行を `setLock('pessimistic_write')` で読む
  - `findManyByIds(manager, ids: string[], options?: { lock?: boolean }): Promise<Calendar[]>`
  - `findChildren(manager, regularId: string): Promise<{ specials: SpecialCalendar[]; cancellables: CancellableCalendar[] }>` — その定期を親に持つもの
  - `findSpecialsActiveOn(manager, dates: string[]): Promise<SpecialCalendar[]>` — どれかの日に type1 を持つ臨時（運用番号のぶつかり・replace の重なりを見るため）
  - `findOperationNumbers(manager, calendarIds: string[]): Promise<Map<string, string[]>>`
  - `countUsage(manager, calendarId: string): Promise<{ tripCount: number; operationCount: number }>`
  - `save(manager, calendar: Calendar): Promise<void>` — 無ければ作り、あれば calendars の行を直す。calendar_dates と自分のサブテーブルの行は、読み込んだときと比べて足し・消す（運休日つきの calendar_dates は消して入れ直してよい）
  - `delete(manager, calendar: Calendar): Promise<void>` — 子の行（calendar_dates・自分のサブテーブルの行）を先に消してから calendars の行を消す

- [ ] **Step 1: 単体 spec** — 行の組み合わせから正しい種類のクラスができること（settings あり → special・parents だけ → cancellable・どちらも無し → regular）、`lock` で `setLock('pessimistic_write')` が付くこと
- [ ] **Step 2: e2e spec** — 手元の DB で、ロールバックするトランザクションの中で: 既存の土休日ダイヤと平日ダイヤを親に `SpecialCalendar.create`（運転日 3 日）→ `save` → `findById` で読み直して同じ値 → `CancellableCalendar.createFor(土休日, [臨時])` → `save` → 読み直して calendar_dates が運転日のうち土休日ダイヤが有効な日の type2 → `delete` で両方消えること。最後に必ずロールバックする
- [ ] **Step 3: 落ちるのを見る** — 単体は `npx vitest run src/libs/calendar/infrastructure/repositories`、e2e は `npm run dotenv -- npx vitest run --config vitest.config.e2e.ts test/calendar-repository.e2e-spec.ts`
- [ ] **Step 4: 実装する**
- [ ] **Step 5: 通るのを見る** — 両方 PASS。手元の DB に TEST の行が残っていないことを SQL で確かめる
- [ ] **Step 6: コミット** — `feat: :sparkles: カレンダーの集約を読み書きするリポジトリを足す`

### Task 4: `TimetablePolicy`（カレンダーをまたぐ決まり）

**Files:**
- Create: `src/libs/calendar/domain/timetable-policy.domain.ts`・`timetable-policy.domain.spec.ts`

**Interfaces:**
- Consumes: Task 2
- Produces（`NextOperationPolicy` と同じく `private constructor` と static のメソッド。I/O なし。違反は `UseCaseError`）:
  - `interface TimetableSnapshot { regulars: RegularCalendar[]; specials: SpecialCalendar[]; cancellables: CancellableCalendar[]; operationNumbers: ReadonlyMap<string, string[]>（臨時の id → 運用番号）; tripCalendarIds: ReadonlyMap<string, string>（列車の id → 今の calendarId） }` — `regulars` は書き込みに関わる定期、`specials`・`cancellables` はその子と、関わる日に有効な臨時（重なりとぶつかりを見るため）、`tripCalendarIds` は運休日つきに属する列車と、指定された列車
  - `interface TimetableChanges { saved: Calendar[]; deleted: Calendar[]; tripMoves: { tripId: string; calendarId: string }[]; touchedCalendarIds: string[] }` — `touchedCalendarIds` は作った・直した・消したカレンダーとその親（失効に使う）
  - `TimetablePolicy.createSpecial(snapshot, input: { calendarName; parentCalendarIds; operationMode; operatingDates }): { special: SpecialCalendar; changes: TimetableChanges }`
  - `TimetablePolicy.updateSpecial(snapshot, id: string, patch): TimetableChanges`
  - `TimetablePolicy.deleteSpecial(snapshot, id: string, usage: { tripCount: number; operationCount: number }): TimetableChanges` — どちらかが 1 以上なら拒否
  - `TimetablePolicy.setReplacedTrips(snapshot, specialId: string, tripIds: string[]): TimetableChanges` — 指定の列車は「その列車の親の定期 ＋ 今結んでいる臨時 ＋ この臨時」の運休日つきへ、外れた列車は「この臨時を除いた集まり」の運休日つき（空なら親の定期）へ移す。今の calendarId が定期か運休日つきでなければ拒否
  - `TimetablePolicy.replaceRegularRows(snapshot, regularId: string, rows: CalendarDateRow[]): TimetableChanges`
  - どれも最後に共通の確認を通す: 運転日がどの親でも有効でない日を拒否／同じ日に replace の臨時が 2 つ有効なら拒否／append の臨時どうしで同じ日に同じ運用番号なら拒否／関わる定期の運休日つきを全部 `rebuild` し、列車が 0 本になるものを `deleted` に入れる。運休日つきは既存のものから `sourceKey()` が同じものを探し、無ければ `createFor` で作る

- [ ] **Step 1: spec を書く**（モック無し。スナップショットを組んで戻り値を見る。Review Focus 2・3・4 をここで固める）
  - 平日・土休日を親に持つ臨時 1 つで、土休日の列車 A と平日の列車 B を置き換える → `saved` に運休日つきが親ごとに 2 つ、`tripMoves` で A・B がそれぞれへ移る
  - 運転日を 1 日外す → 両方の運休日つきが `saved` に入り、その日が rows から消えている
  - 2 つの臨時が同じ列車 A を置き換える → 運休日つきは 1 つで sources は 2 つ。片方を `deleteSpecial`（列車・運用なし）→ A はもう片方だけの運休日つきへ移り、古い運休日つきは `deleted` に入る
  - `setReplacedTrips(id, [])` → 列車は親の定期へ戻り、運休日つきは `deleted` に入る
  - どの親でも有効でない日を運転日にする／replace が同じ日に 2 つ／append どうしで同じ日に同じ運用番号／臨時の列車を置き換えの対象にする／列車が残る臨時を消す → どれも `UseCaseError`
  - `touchedCalendarIds` に親の定期が入っている
- [ ] **Step 2〜4: 落ちる → 実装 → 通る**（`npx vitest run src/libs/calendar/domain/timetable-policy.domain.spec.ts`）
- [ ] **Step 5: コミット** — `feat: :sparkles: カレンダーをまたぐ決まりをドメインサービスに書く`

### Task 5: 臨時ダイヤの口と、calendar_dates の書き込みを決まりに通す

**Files:**
- Create: `src/libs/trip/infrastructure/commands/trip-calendar.command.ts`（spec 付き）— `trips.calendar_id` だけを読み・直す細い口。trip の libs モジュールで provider と export
- Create: `src/libs/calendar/special-timetable.v3.module.ts`
- Create: `src/libs/calendar/presentation/special-timetable.v3.controller.ts`（spec 付き）
- Create: `src/libs/calendar/usecase/special-timetable.v3.service.ts`（spec 付き）
- Create: `src/libs/calendar/usecase/timetable-snapshot.loader.ts`（spec 付き）
- Create: `src/libs/calendar/usecase/dtos/create-special-timetable.dto.ts`・`update-special-timetable.dto.ts`・`replaced-trips.dto.ts`・`special-timetable-details.dto.ts`
- Create: `src/libs/calendar/infrastructure/queries/special-timetable.query.ts`（spec 付き）
- Create: `test/special-timetable.e2e-spec.ts`
- Modify: `src/routes/api/v3/api-v3.module.ts`（`path: '/special-timetables'`）
- Modify: `src/libs/calendar/usecase/calendar-date.v3.service.ts`（spec 付き）
- Modify: `src/core/modules/cache-control/cache-control.routes.spec.ts` の一覧（GET を 2 つ足すので）

**Interfaces:**
- Consumes: Task 3・Task 4
- Produces:
  - `TripCalendarCommand.findCalendarIds(manager, tripIds: string[]): Promise<Map<string, string>>`・`findTripIdsByCalendarIds(manager, calendarIds: string[]): Promise<Map<string, string[]>>`・`moveTrips(manager, moves: { tripId: string; calendarId: string }[]): Promise<void>`
  - usecase の書き込みはどれも同じ手順: `dataSource.transaction` → 関わる定期を `CalendarRepository.findManyByIds(manager, ids, { lock: true })` → 子・関わる日の臨時・運用番号・列車の calendarId を読んで `TimetableSnapshot` を組む → `TimetablePolicy` を呼ぶ → `changes.saved` を `save`、`changes.deleted` を `delete`、`changes.tripMoves` を `moveTrips` → コミットのあとで `touchedCalendarIds` の `calendar:<id>` で CDN と共有キャッシュを失効させ、`socketSignal.send({ type: 'timetable' })`。スナップショットを組む処理は、`CalendarDateV3Service` からも使うので `TimetableSnapshotLoader.load(manager, regularIds: string[], options?: { tripIds?: string[]; dates?: string[] }): Promise<TimetableSnapshot>`（`@Injectable`）に切り出す
  - `POST /v3/special-timetables` body `{ calendarName: string; parentCalendarIds: string[]（uuid・1 つ以上）; operationMode: 'replace' | 'append' | 'none'; operatingDates: string[]（YYYY-MM-DD・1 つ以上） }` → 201 `SpecialTimetableDetailsDto`
  - `GET /v3/special-timetables?parentCalendarId=<uuid>` → その定期を親に持つ臨時の一覧。`GET /v3/special-timetables/:id` → 1 件。どちらも `CACHE_CONTROL.TIMETABLE`
  - `PATCH /v3/special-timetables/:id` body は上の 4 つのどれか（省略可）
  - `DELETE /v3/special-timetables/:id` → 204。列車か運用が残っていれば 422
  - `PUT /v3/special-timetables/:id/replaced-trips` body `{ tripIds: string[] }`（空を許す）→ 200 `SpecialTimetableDetailsDto`
  - `SpecialTimetableDetailsDto`: `id`・`serviceId`・`calendarName`・`startDate`・`endDate`・`parentCalendarIds`・`operationMode`・`operatingDates`・`replacedTripIds`（結んだ運休日つきに属する列車の id）
  - `CalendarDateV3Service.create` と `deleteOneById`: 対象のカレンダーが臨時か運休日つきなら 422（臨時の運転日は臨時ダイヤの口で書く）。定期なら同じ手順で `TimetablePolicy.replaceRegularRows` を通す（子の運休日つきに写る）。失効のタグは `touchedCalendarIds`
  - 書き込みの口はすべて `@RBAC(Role.EDITOR, Role.MANAGER)`

- [ ] **Step 1: spec を書く**
  - controller: 各口の検証（`parentCalendarIds` が空・日付の形・`operationMode` の値で 422）、`@RBAC` が付いていること、GET が `/:id` と一覧で取り違えないこと
  - service: 作成で、ロック付きの読み込み → `TimetablePolicy.createSpecial` → `save`・`moveTrips` の順に呼び、コミットのあとで臨時と親の `calendar:` のタグで CDN と共有キャッシュを失効させ、socket を送ること。`TimetablePolicy` が投げた `UseCaseError` はそのまま上げ、保存も失効もしないこと
  - `CalendarDateV3Service`: 運休日つき・臨時への `create` は 422（Review Focus 5）。定期への `create` は `TimetablePolicy.replaceRegularRows` を通し、タグに子の運休日つきが入ること
  - `TripCalendarCommand`: qb のモックで、`moveTrips` が `calendar_id` だけを更新すること
- [ ] **Step 2: e2e spec** — 手元の DB で、ロールバックするトランザクションの中で `SpecialTimetableV3Service` を本物のリポジトリで組み: 作成 → 既存の土休日の列車 1 本を置き換え → 列車の calendar_id が運休日つきになり、その calendar_dates が運転日のうち土休日ダイヤが有効な日の type2 → 運転日を 1 日外す → その日の type2 が消える → 置き換えを空に → 列車が戻り運休日つきが消える → 削除。最後に必ずロールバックする
- [ ] **Step 3〜5: 落ちる → 実装 → 通る** — 単体は `npm run test`、e2e は `npm run dotenv -- npx vitest run --config vitest.config.e2e.ts test/special-timetable.e2e-spec.ts`、続けて `npx tsc --noEmit -p tsconfig.json`・変えたファイルへの eslint。手元の DB に TEST の行が残っていないことを SQL で確かめる
- [ ] **Step 6: 手元で叩く** — 認証を外した一時の spec（API 1 と同じやり方）か手元の api で、作成 → 一覧 → 置き換え → 運転日を 1 日外す → 削除（列車が残っていれば 422 → 置き換えを空にして削除）を HTTP で通す。入れた行は全部消す
- [ ] **Step 7: コミット** — `feat: :sparkles: 臨時ダイヤを作り・直し・消す口を足し、運転日の書き込みをカレンダーの決まりに通す`

### Task 6: ADR

**Files:**
- Create: `docs/adr/0025-calendar-aggregate-and-timetable-service.md`
- Modify: `docs/adr/0024-calendar-kinds-in-subtables.md`（決定 1 の `Timetable` の行のあとに「集約の形は ADR-0025 で改めた」と 1 行足す）

- [ ] **Step 1: ADR を書く** — この計画の「計画で決めたこと」1〜5 と、集約の形（カレンダー 1 行がルート・またぐ決まりはドメインサービス `TimetablePolicy`（I/O なし）・読み書きとトランザクションは usecase・定期の行を `FOR UPDATE`・運休日つきは毎回作り直す・違反は `UseCaseError`）と、比べた案（定期 1 つとその子を 1 つの集約にする・系統を集約にする・書き込みごとに閉包で束ねる）、口の一覧、失効のしかた（`calendar-date` のタグを作らない理由）、段 2b に回したもの。ADR-0024 にそろえた形で、natural-japanese の lint を通す
- [ ] **Step 2: コミット** — `docs: :memo: カレンダーの集約と臨時ダイヤの書き込みの ADR を書く`

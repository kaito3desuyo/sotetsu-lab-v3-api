# 定期ダイヤ・運用・祝日の API（計画 2） Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** ダイヤ改正（平日・土休日の組を作る・日を動かす・取り消す）、定期ダイヤの運用番号のまとめての足し消し、ダイヤの日付（祝日・臨時の運転日）のまとめての足し消しと祝日の一覧を、`/v3/calendars` の下の口で書けるようにする。

**Architecture:** どの書き込みも臨時ダイヤと同じ流れに載せる。advisory lock → 関わる定期の FOR UPDATE（`TimetableSnapshotLoader`）→ `TimetablePolicy` の static メソッドで検査と変更づくり → `persistTimetableChanges` → 運用・memo の書き込み → コミットのあとに CDN と共有キャッシュを `calendar:<id>`（と過ぎた日の `sighting-date:<日付>`）で捨て、socket に `{ type: 'timetable' }` を送る。曜日の形（`weekday`・`holiday`・`other`）と祝日の突き合わせは、I/O を持たない関数として calendar/domain に置く。migration は無い。

**Tech Stack:** NestJS 12・TypeORM 1.x・PostgreSQL・class-validator・Vitest＋unplugin-swc＋Supertest

**Spec:** `docs/superpowers/specs/2026-12-18-regular-timetables-design.md`（2026-12-18 にユーザーが承認）。下敷きは ADR-0024〜0027。画面は client の `docs/superpowers/specs/2026-12-18-admin-regular-timetable-design.md`。

## 計画で決めたこと

spec が作る人に任せたこと（spec 11 章）と、spec に書いていないがコードを読んで決める必要があったことを、ここで決める。

1. **service の分け方。** 改正は新しい `RegularTimetableV3Service`、日付は新しい `CalendarDatesV3Service`、運用の足し消しは新しい `TimetableOperationsV3Service` に置く。後ろの 2 つが、ロックのあとで定期か臨時かを読み分ける。`SpecialTimetableV3Service` からは `addOperations`・`removeOperation` を外し、`copyOperationsFromParent` は残す。新しい 3 つは、コミットのあとの処理を共通の `TimetableCommitEffects`（injectable）で行う。今の `SpecialTimetableV3Service#afterCommit` は触らない（無関係の直しをしない）。
2. **読み取りの置き場。** `kind=regular` と `/holidays` は `CalendarV3Service` に足し、SQL は `CalendarQuery` に置く。`kind=regular` の件数は 1 本の SQL で、`COUNT` の副問い合わせ 2 本と `calendar_parents` の `array_agg` で数える。
3. **`kind=regular` の Cache-Control。** spec 7.2 は `kind=regular` だけを `no-store` にするとしているが、`GET /v3/calendars` は 1 つの handler で、`@CacheControl` は handler ごとに 1 つの値しか持てない（`cache-control.interceptor.ts:26-29`）。そこで interceptor が `res.locals.cacheControl` に入った値を、メタデータより優先して書くようにする。`findMany` は `kind=regular` のときだけ `res.locals.cacheControl = CACHE_CONTROL.REALTIME` を入れる。`kind` なしと `kind=special` は `MASTER` のまま。
4. **運用をまとめて消す口は、定期にも臨時にも効かせる。** spec 7.13 の `removeRegularOperations` は、定期と臨時を 1 つで扱う `TimetablePolicy.removeOperations` とし、今の `removeOperation` を置き換える。1 つを消す口も、`operationIds` が 1 つの `removeOperations` を呼ぶ。そのため 1 つを消す口の 422 の文も、spec 7.8 の文（「列車か目撃が残っている運用は削除できません: 71」）に変わる。
5. **memo の書き込みは 1 行ずつにしない。** api の Lambda は 3 秒で切れる（`cdn-invalidation.ts:9-12`）。400 日を 1 行ずつ `setMemo` すると間に合わないおそれがある。`CalendarDateCommand.setMemos` は同じ memo の日をまとめ、memo の値ごとに 1 本の UPDATE にする。改正の祝日の写しは `copyMemos` で、元の行を 1 本で読んでから `setMemos` に渡す。
6. **臨時の運転日を全部外す `DELETE …/dates` は 422。** spec に書いていない。臨時の作成と `PATCH` は運転日を 1 つ以上とする（`ArrayMinSize(1)`）ので、それにそろえる。文は「運転日をすべては外せません。臨時ダイヤを消してください」。
7. **改正の組の見つけ方。** `regular-revision.ts` の `findCurrentPair` が、`weekday` と `holiday` のそれぞれで `start_date` がいちばん新しい定期を返す。同じ形で `start_date` がいちばん新しいものが 2 つ以上あれば 422。`findRevision(regulars, startDate)` は、今の組の 2 行の `start_date` がどちらも `startDate` で、`end_date` がどちらも NULL のときだけ、その組と前の組を返す。前の組は、形ごとに `start_date` が `startDate` より前でいちばん新しい定期とする。見つからなければ 422。前の組の `end_date` が `startDate` の前日でなければ 422（「前の組の終わりの日が、改正の前日になっていません」）。
8. **日を前へ動かしたときの祝日の写し方。** 新しく組の期間に入った日（`to`〜`from` の前日）について、前の組の行を同じ形の新しい組へ写す。新しい組にその日の行がすでにあれば（前に後ろへ動かして残った行）、それを残して写さない。
9. **取り消しの断る条件を 1 つ足す。** spec 7.7 の 4 つに加えて、取り消す組の運用に `trip_operation_lists` が残っていても 422 とする。列車が 0 本なら普通は無いが、残っていると運用を消すときに外部キー違反の 500 になる。
10. **祝日の一覧で、同じ日を期間に含む同じ形の定期が 2 つあるとき**（データの重なり）は、`start_date` の新しいほうを使う。

## Global Constraints

- migration は無い。表・列・索引を足さない。GTFS の `calendars`・`calendar_dates` に列を足さない（spec 4・7.17）
- 祝日を持つ新しいテーブルや、平日と土休日を一緒に書く祝日専用の書き込みの口は作らない（spec 4）
- 曜日の形は、月〜金が true で土日が false なら `weekday`、土日が true で月〜金が false なら `holiday`、それ以外は `other`（spec 7.1）
- 改正が扱うのは `weekday` と `holiday` の 2 行だけ。同じ日に始まる `other` の行には触らない（spec 8）
- 改正の始まりの日は今日（`getBaseDate`・4 時区切り）より後。日を動かすときは、前と後の両方が今日より後（spec 7.5・7.6）
- 日付の type は API がダイヤで決める。定期の `weekday` は 2、定期の `holiday` は 1、臨時は 1、定期の `other` と運休日つきは 422（spec 7.10）
- 日付の `dates` は 1〜400 個。運用番号は足すのも消すのも 1〜200 個（spec 7.8・7.10）
- まとめて書く口は、1 つでも断る条件に当たれば何も書かない（spec 8）
- 422 の本文には `message` しか載らない。当たった日付や運用番号は `message` の文に入れる（spec 7.8・7.10）
- 読み取りの口に `@RBAC` は付けない。`kind=regular` と `/holidays` は `no-store`（spec 7.2）
- 書き込みの口にはどれも `@RBAC` を付ける。改正・日付・臨時ダイヤの作成と編集と削除・差し替える列車は `@RBAC(Role.MANAGER)`。運用の足し消しと `copy-from-parent` は `@RBAC(Role.EDITOR, Role.MANAGER)`（spec 7.12）
- 捨てるタグは `calendarCacheTags(changes.touchedCalendarIds)` を基本にし、日付の書き込みは過ぎた日の `pastDateCacheTags` も足す。CDN（`cdnInvalidation.invalidate`）と共有キャッシュ（`sharedCache.invalidate`）を同じタグで、コミットのあとに 1 回だけ捨てる。失効が失敗しても書き込みは成功のまま返す（spec 7.16・CLAUDE.md）
- `POST /v3/calendar-dates` と `DELETE /v3/calendar-dates/:id` は消す。`GET /v3/calendar-dates` は残す（spec 7.11）
- 臨時の `PATCH /v3/calendars/:id` の `operatingDates` は、この PR では消さない。client を新しい口に移して出したあとの別の PR で消す（spec 7.11）。`POST /v3/calendars` の `operatingDates` も残す
- query は `createQueryBuilder` だけ。`repository.find`／`findOne`（`relations` 付き）は新しく使わない。anti-join は `NOT EXISTS`
- ESM: 相対 import に `.js` を付ける。TypeScript は strict。`as any`・`@ts-ignore` は使わない
- 規則違反は `UseCaseError`（422）。データの不整合は `UnexpectedError`（500）。文は日本語
- テスト（Vitest・SWC）はサンドボックスの外で流す。単体は `npx vitest run <path>`、e2e は `npm run dotenv -- npm run test:e2e -- <path>`（手元の DB。`DATABASE_URL` を localhost:54322 に向け、ロールバックするトランザクションの中で流す）
- `npm install` はしない。`git stash` は使わない。push はしない
- コミットは Conventional Commits＋絵文字のテキスト形式で日本語（例 `feat: :sparkles: …`）。GPG で署名する（`git commit -S`）。メッセージは `.context/` の下のファイルに書いて `-F` で渡す（rtk が `-m` の改行を壊す）。git commit はサンドボックスの外で流す。末尾に次の 2 行を付ける

  ```
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01NxksuqCpWLTXCFvmXt2nKt
  ```

- ADR-0028 と、ADR-0025・0027 への追記は、コードと別の docs コミットにする（Task 11）

## Review Focus

1. 改正をまたぐ臨時（今の組だけを親にし、`startDate` 以後に運転日がある臨時）があるとき、改正は 422 で、何も書かれない → Task 3 の policy spec と Task 6 の e2e
2. 平日ダイヤに先に運休日を足すと、平日と土休日の両方を親にした臨時のその日の運転日が 422 になり、土休日ダイヤに先に運転日を足すと通る → Task 4 の policy spec と Task 7 の e2e
3. 改正で前の組の `end_date` を早めたとき、その子の運休日つきの `end_date` も同じ日になり、子の臨時の期間（`start_date`・`end_date`）も親から計算し直される → Task 3 の policy spec
4. 取り消しで、取り消す組を親に持つ臨時・運休日つきが残っていると 422 で、外部キー違反の 500 にならない → Task 3 の policy spec と Task 6 の e2e
5. body 付きの `DELETE`（運用・日付）で body が Nest に届き、検証される（空の配列や 201 個は 422）→ Task 7・Task 8 の controller spec。本番の CloudFront と Lambda を通るかは、出したあとに 1 回確かめる（デプロイの節）

---

### Task 1: 定期の曜日の形と、足す日の type

**Files:**
- Modify: `src/libs/calendar/domain/calendar-rule.ts`、`src/libs/calendar/domain/calendar.domain.ts`
- Test: `src/libs/calendar/domain/calendar-rule.spec.ts`、`src/libs/calendar/domain/calendar.domain.spec.ts`

**Interfaces:**
- Produces:
  - `calendar-rule.ts`: `export type DayPattern = 'weekday' | 'holiday' | 'other'`、`export function dayPatternOf(rule: CalendarRule): DayPattern`
  - `RegularCalendar.dayPattern(): DayPattern`
  - `RegularCalendar.addedDateExceptionType(): 1 | 2`（`weekday` は 2、`holiday` は 1、`other` は `UseCaseError('曜日の形が平日でも土休日でもない定期ダイヤには、日付を足せません')`）
  - `RegularCalendar.changeStartDate(date: string): void`、`RegularCalendar.changeEndDate(date: string | null): void`。どちらも、`end_date` が `start_date` より前になるなら `UseCaseError('終わりの日が始まりの日より前になります')`

- [ ] **Step 1: spec を書く**
  - `dayPatternOf`: 月〜金 true・土日 false → `'weekday'`、土日 true・月〜金 false → `'holiday'`、全部 false → `'other'`、土曜だけ true → `'other'`
  - `addedDateExceptionType`: weekday → `2`、holiday → `1`、other → `toThrow(UseCaseError)`
  - `changeEndDate('2027-03-12')` で `props.rule.endDate === '2027-03-12'`。`changeEndDate(null)` で null。`start_date` が `2027-03-13` の行に `changeEndDate('2027-03-12')` は `toThrow(UseCaseError)`
  - `changeStartDate('2027-03-20')` で `props.rule.startDate === '2027-03-20'`。`end_date` が `2027-03-15` の行に `changeStartDate('2027-03-20')` は `toThrow(UseCaseError)`
- [ ] **Step 2: 落ちるのを見る** — `npx vitest run src/libs/calendar/domain/calendar-rule.spec.ts src/libs/calendar/domain/calendar.domain.spec.ts`（FAIL: `dayPatternOf` が無い）
- [ ] **Step 3: 実装する**
- [ ] **Step 4: 通るのを見る** — 同じコマンドで PASS
- [ ] **Step 5: コミット** — `feat: :sparkles: 定期ダイヤの曜日の形と足す日の種類を決める`

### Task 2: 祝日の突き合わせ関数

**Files:**
- Create: `src/libs/calendar/domain/holiday-alignment.ts`、`src/libs/calendar/domain/holiday-alignment.spec.ts`

**Interfaces:**
- Consumes: `DayPattern`（Task 1）
- Produces:

```ts
export type HolidayStatus = 'aligned' | 'weekday-only' | 'holiday-only' | 'type-mismatch' | 'no-pair';
export interface HolidaySourceCalendar { id: string; dayPattern: 'weekday' | 'holiday'; startDate: string; endDate: string | null }
export interface HolidaySourceRow { calendarId: string; calendarDateId: string; date: string; exceptionType: 1 | 2; memo: string | null }
export interface HolidayRowView { calendarDateId: string; exceptionType: 1 | 2; memo: string | null }
export interface HolidayEntry {
    date: string; memo: string | null; status: HolidayStatus;
    weekdayCalendarId: string | null; holidayCalendarId: string | null;
    weekdayRow: HolidayRowView | null; holidayRow: HolidayRowView | null;
}
export function alignHolidays(input: { calendars: HolidaySourceCalendar[]; rows: HolidaySourceRow[]; from: string; to: string }): HolidayEntry[];
```

  - 対象の日は、`from`〜`to` に入り、かつ自分のカレンダーの期間に入る行の日だけ。期間の外の行は捨てる
  - 日ごとに、その日を期間に含む `weekday` と `holiday` のカレンダーを 1 つずつ決める（2 つ以上なら `start_date` の新しいほう。計画で決めたこと 10）
  - status は、どちらかのカレンダーが無ければ `no-pair`、行が片方だけなら `weekday-only`／`holiday-only`、両方あって平日が 2・土休日が 1 なら `aligned`、それ以外は `type-mismatch`
  - `memo` は平日の行の memo、無ければ土休日の行の memo。日付の昇順で返す

- [ ] **Step 1: spec を書く**（平日 W は 2026-03-14〜、土休日 H は 2026-03-14〜）
  - `aligned`: W に 2027-03-22 type2 memo「休日」、H に同じ日 type1 memo「休日」→ `{ status: 'aligned', memo: '休日', weekdayRow.exceptionType: 2, holidayRow.exceptionType: 1 }`
  - `weekday-only`: W の行だけ → `holidayRow: null`、`holidayCalendarId` は H の id
  - `holiday-only`: H の行だけ → `weekdayRow: null`、`memo` は H の memo
  - `type-mismatch`: W が type1、H が type1
  - `no-pair`: H の `end_date` が 2027-03-12 で、W に 2027-03-21 の行 → `holidayCalendarId: null`
  - 期間の外の行は読まない: W の `start_date` が 2027-03-13 で、W に 2027-03-01 の行 → 結果に 2027-03-01 が無い
  - `from`・`to` の外の行は出ない。日曜の祝日（2026-05-03。W type2・H type1）も `aligned`
- [ ] **Step 2: 落ちるのを見る** — `npx vitest run src/libs/calendar/domain/holiday-alignment.spec.ts`
- [ ] **Step 3: 実装する**
- [ ] **Step 4: 通るのを見る**
- [ ] **Step 5: コミット** — `feat: :sparkles: 平日ダイヤと土休日ダイヤの祝日を突き合わせる関数を足す`

### Task 3: 改正の決まり（作る・日を動かす・取り消す）

**Files:**
- Create: `src/libs/calendar/domain/regular-revision.ts`、`regular-revision.spec.ts`
- Modify: `src/libs/calendar/domain/timetable-policy.domain.ts`
- Test: `src/libs/calendar/domain/timetable-policy.domain.spec.ts`

**Interfaces:**
- Consumes: `RegularCalendar.dayPattern`・`changeStartDate`・`changeEndDate`（Task 1）
- Produces:
  - `regular-revision.ts`:
    - `export interface RevisionPair { weekday: RegularCalendar; holiday: RegularCalendar }`
    - `export function findCurrentPair(regulars: readonly RegularCalendar[]): RevisionPair`（計画で決めたこと 7。無い・2 つ以上は 422）
    - `export function findRevision(regulars: readonly RegularCalendar[], startDate: string): { latest: RevisionPair; previous: RevisionPair }`（同 7）
  - `TimetableChanges` に足す: `calendarDateMemoCopies?: { fromCalendarId: string; toCalendarId: string; dates: string[] }[]`
  - `export interface RevisionOutcome { created: RegularCalendar[]; ended: RegularCalendar[]; copiedHolidayDates: string[] }`（`created` は weekday・holiday の順。`copiedHolidayDates` は昇順で重なりなし）
  - `TimetablePolicy.createRevision(snapshot, input: { currentIds: { weekdayId: string; holidayId: string }; startDate: string; today: string; copyOperations: boolean; copyHolidays: boolean }): { changes: TimetableChanges; revision: RevisionOutcome }`
    - snapshot の中の今の組で、spec 7.5 の 2 の検査をし直す（ロックのあとの値で）
    - 新しい 2 行は `RegularCalendar.create`（`service_id`・名前・曜日を写し、`start_date` は `startDate`、`end_date` は NULL）。`rows` は、`copyHolidays` なら今の組の `startDate` 以後の行（同じ `exceptionType`）、でなければ空
    - 今の組に `changeEndDate(startDate の前日)`
    - `copyOperations` なら `operationsToCreate` に、今の組の `snapshot.operationNumbers` を全部（100 も）新しい行の id で入れる
    - `copyHolidays` なら `calendarDateMemoCopies` に、形ごとに今の組 → 新しい行、写した日を入れる
    - 今の組を親に持つ臨時は `special.update({ parents })` で期間を計算し直す（spec 7.15）。そのあと `finalize`（`extraSaved` に新しい 2 行）
  - `TimetablePolicy.moveRevision(snapshot, input: { latestIds: { weekdayId: string; holidayId: string }; previousIds: { weekdayId: string; holidayId: string }; from: string; to: string; today: string }): { changes: TimetableChanges; revision: RevisionOutcome }`
    - `from > today` かつ `to > today`、`to` は前の組の `start_date` より後。どれも外れたら 422
    - 新しい組に `changeStartDate(to)`、前の組に `changeEndDate(to の前日)`。前へ動かしたときは計画で決めたこと 8 で行を写し、`calendarDateMemoCopies` に入れる
    - 両方の組を親に持つ臨時の期間を計算し直してから `finalize`。`revision.created` は新しい組、`ended` は前の組
  - `TimetablePolicy.cancelRevision(snapshot, input: { latestIds: …; previousIds: …; startDate: string; today: string; usage: { tripCount: number; tripOperationListCount: number; sightingCount: number } }): TimetableChanges`
    - 断る（どれも 422）: `startDate <= today`、`usage.tripCount > 0`、取り消す 2 行のどちらかを親に持つ臨時・運休日つきが snapshot にある、`usage.sightingCount > 0`、`usage.tripOperationListCount > 0`
    - 前の組に `changeEndDate(null)`。`finalize` の `extraDeleted` に取り消す 2 行
  - 改正の 3 つは、`other` の定期を `saved`・`deleted` に入れない

- [ ] **Step 1: `regular-revision.spec.ts` を書く**
  - `findCurrentPair`: 2023 年と 2026 年の組と `other` 1 行 → 2026 年の 2 行。`holiday` が無い → `toThrow(UseCaseError)`。`weekday` で `start_date` がいちばん新しいものが 2 つ → `toThrow(UseCaseError)`
  - `findRevision('2026-03-14')` → latest は 2026 年、previous は 2023 年。`'2023-03-18'`（いちばん新しくない）→ 422。前の組の `end_date` が前日でない → 422
- [ ] **Step 2: policy の spec を書く**（`describe('TimetablePolicy.createRevision')` など。今の組 W・H は `start_date` 2026-03-14・`end_date` null、today は `'2026-12-18'`）
  - `it('新しい 2 行を作り、今の組の end_date を前日にする')`: `startDate: '2027-03-13'` → `revision.created` の 2 行の `rule.startDate === '2027-03-13'`・`endDate === null`・名前と曜日が写っている。`revision.ended` の 2 行の `rule.endDate === '2027-03-12'`。`changes.saved` に 4 行
  - `it('運用番号を全部写す（100 も）')`: W の運用 `['71', '100']` → `operationsToCreate` に新しい W の id で `'71'` と `'100'`。`copyOperations: false` なら `operationsToCreate` は空
  - `it('startDate 以後の祝日を同じ type で写す')`: W に 2027-03-12 type2・2027-03-22 type2 → 新しい W の `rows` は 2027-03-22 だけ。`copiedHolidayDates` に 2027-03-22。`calendarDateMemoCopies` に W → 新しい W。改正の当日（2027-03-13）の行も写る
  - `it('始まりの日が今日以前・今の組の start_date 以前・end_date が入っていれば 422')`（3 通り）
  - `it('改正をまたぐ臨時があれば 422')`: W だけを親にした臨時が 2027-03-15 を運転日に持つ → `toThrow('どの親の定期も有効でない日は運転日にできません')`
  - `it('子の運休日つきの end_date と、子の臨時の期間が新しい終わりの日になる')`: W の子の運休日つきの `rule.endDate === '2027-03-12'`。W と H を親に持ち、運転日が 2027-03-01 の臨時の `rule.endDate === '2027-03-12'`。どちらも `saved` に入り、id が `touchedCalendarIds` に入る
  - `it('other の定期には触らない')`: snapshot に `other` の行があっても `saved` に入らない
  - `moveRevision`: `it('後ろへ動かすと、新しい組の start_date と前の組の end_date が一緒に動く')`（`from: '2027-03-13', to: '2027-03-20'` → 新しい組の `startDate === '2027-03-20'`、前の組の `endDate === '2027-03-19'`、新しい組の 2027-03-13〜19 の行は残る）、`it('前へ動かすと、新しく入った日の祝日を前の組から写す')`（前の組 W に 2027-03-08 type2・新しい組に無し、`to: '2027-03-06'` → 新しい W の `rows` に 2027-03-08、`copiedHolidayDates` に 2027-03-08）、`it('新しい組にその日の行があれば写さない')`、`it('from か to が今日以前、to が前の組の start_date 以前なら 422')`
  - `cancelRevision`: `it('2 行を deleted に入れ、前の組の end_date を null に戻す')`、`it('列車・子・目撃・運用の割り当てがあれば 422')`（4 通り）、`it('startDate が今日以前なら 422')`
- [ ] **Step 3: 落ちるのを見る** — `npx vitest run src/libs/calendar/domain/regular-revision.spec.ts src/libs/calendar/domain/timetable-policy.domain.spec.ts`
- [ ] **Step 4: 実装する**
- [ ] **Step 5: 通るのを見る**（既存の policy の spec も全部 PASS）
- [ ] **Step 6: コミット** — `feat: :sparkles: ダイヤ改正を作る・動かす・取り消す決まりを足す`

### Task 4: 日付の決まり（まとめて足す・消す）

**Files:**
- Modify: `src/libs/calendar/domain/timetable-policy.domain.ts`
- Test: `src/libs/calendar/domain/timetable-policy.domain.spec.ts`

**Interfaces:**
- Consumes: `RegularCalendar.addedDateExceptionType`（Task 1）
- Produces:
  - `TimetablePolicy.addDates(snapshot, input: { calendarId: string; dates: string[] }): TimetableChanges`
  - `TimetablePolicy.removeDates(snapshot, input: { calendarId: string; dates: string[] }): TimetableChanges`
  - `calendarId` が snapshot の定期なら定期、臨時なら臨時として扱う。どちらでもなければ 422（「日付を書けるのは定期ダイヤと臨時ダイヤだけです」）
  - 定期: `addedDateExceptionType()` の type で `replaceRows`。臨時: `special.update({ operatingDates })` のあと `assertNoCrossModeClash(snapshot, special, ownNumbers)`。どちらも最後に `finalize`
  - 断る（どれも 422・何も変えない）。文は次のとおりで、当たった日付を「, 」でつないで末尾に入れる
    - `dates` の中の重なり: 「同じ日付が重なっています: …」
    - add で、その日の行・運転日がすでにある（type を問わない）: 「すでに日付があります: …」
    - remove で、その日の行・運転日が無い: 「日付がありません: …」
    - 定期で、期間の外: 「ダイヤの期間の外の日付です: …」
    - 臨時の運転日が空になる remove: 「運転日をすべては外せません。臨時ダイヤを消してください」（計画で決めたこと 6）
  - 今の `replaceRegularRows` は Task 7 で消す（`CalendarDateV3Service` がまだ使っているため）

- [ ] **Step 1: spec を書く**（`describe('TimetablePolicy.addDates')`・`describe('TimetablePolicy.removeDates')`）
  - `it('weekday には type2、holiday と臨時には type1 で足す')`: 3 通りで、`saved` の該当カレンダーの `rows` にその日がその type で入る
  - `it('other の定期は 422')`
  - `it('重なり・すでにある日・期間の外は 422 で、当たった日付が message に入る')`: `dates: ['2028-01-10', '2028-02-11']` で 2028-02-11 がすでにある → `toThrow('すでに日付があります: 2028-02-11')`、W の `rows` は変わらない
  - `it('remove で無い日は 422')`
  - `it('臨時の運転日を外すと、結んだ運休日つきの type2 からも外れる')`: 置き換えの臨時が 2027-03-20・03-21 を持ち、運休日つきがある → `removeDates(['2027-03-21'])` で運休日つきの `rows` から 2027-03-21 が消え、`saved` に入る
  - `it('平日ダイヤに運休日を先に足すと、両方を親にした臨時の運転日が 422')`: W・H を親にした臨時が 2028-01-10（月）を運転日に持ち、W にも H にも 2028-01-10 の行が無い。`addDates(W, ['2028-01-10'])` → `toThrow('どの親の定期も有効でない日は運転日にできません')`
  - `it('土休日ダイヤを先に足すと通り、そのあと平日ダイヤに足しても通る')`: `addDates(H, …)` が通る。H に type1 を入れた snapshot で `addDates(W, …)` も通る
  - `it('臨時の運転日を足して、同じ日に置き換えが 2 つ・追加どうしの番号の重なり・追加と置き換えの番号の重なりになれば 422')`（3 通り）
  - `it('臨時の運転日を全部外すと 422')`
  - `it('touchedCalendarIds に、そのカレンダー・親・子の運休日つきが入る')`
- [ ] **Step 2: 落ちるのを見る** — `npx vitest run src/libs/calendar/domain/timetable-policy.domain.spec.ts`
- [ ] **Step 3: 実装する**
- [ ] **Step 4: 通るのを見る**
- [ ] **Step 5: コミット** — `feat: :sparkles: ダイヤの日付をまとめて足す・消す決まりを足す`

### Task 5: 運用の決まり（定期に足す・まとめて消す）

**Files:**
- Modify: `src/libs/calendar/domain/timetable-policy.domain.ts`
- Test: `src/libs/calendar/domain/timetable-policy.domain.spec.ts`

**Interfaces:**
- Produces:
  - `TimetablePolicy.addRegularOperations(snapshot, input: { regularId: string; operationNumbers: string[] }): TimetableChanges`
    - 断る（422）: すでにある番号か、送った中で重なる（「同じダイヤの中で運用番号が重なっています: …」）。その定期を親に持つ追加（append）の臨時が同じ番号を持つ（「追加の臨時ダイヤと同じ運用番号は、親の定期ダイヤには足せません: …」）
    - `operationsToCreate` に `{ calendarId: regularId, operationNumber }`。`touchedCalendarIds` にその定期と子
  - `export interface OperationUsage { operationId: string; operationNumber: string; tripOperationListCount: number; sightingCount: number }`
  - `TimetablePolicy.removeOperations(snapshot, input: { calendarId: string; operations: OperationUsage[] }): TimetableChanges`
    - 定期にも臨時にも効く。どちらでもなければ 422
    - 1 つでも `tripOperationListCount > 0` か `sightingCount > 0` なら 422「列車か目撃が残っている運用は削除できません: 71, 72K」（番号は渡した順）
    - `operationIdsToDelete` に全部。`touchedCalendarIds` にそのカレンダーと、親（臨時なら）・子（定期なら）
  - 今の `removeOperation` は消す（計画で決めたこと 4）。`addOperations`（臨時）はそのまま

- [ ] **Step 1: spec を書く**
  - `it('定期に運用を足すと operationsToCreate に入る')`
  - `it('すでにある番号・送った中の重なりは 422')`
  - `it('子の追加の臨時と同じ番号は 422、置き換えの臨時と同じ番号は通る')`
  - `it('removeOperations は 1 つでも使われていれば何も消さずに 422 で、番号が message に入る')`: `['71' 使用なし, '72K' 目撃 1]` → `toThrow('列車か目撃が残っている運用は削除できません: 72K')`
  - `it('removeOperations は定期でも臨時でも operationIdsToDelete に全部入れる')`
  - 今の `removeOperation` の spec は `removeOperations` に書き換える
- [ ] **Step 2: 落ちるのを見る** — `npx vitest run src/libs/calendar/domain/timetable-policy.domain.spec.ts`
- [ ] **Step 3: 実装する**（`removeOperation` を呼んでいる `SpecialTimetableV3Service` は Task 8 で移すので、この Task では `removeOperations` に 1 つを渡す形に直しておく）
- [ ] **Step 4: 通るのを見る** — 上と `npx vitest run src/libs/calendar/usecase/special-timetable.v3.service.spec.ts`
- [ ] **Step 5: コミット** — `feat: :sparkles: 定期ダイヤの運用を足す決まりと、運用をまとめて消す決まりを足す`

### Task 6: 改正の口と e2e

**Files:**
- Create: `src/libs/calendar/usecase/regular-timetable.v3.service.ts`・`.spec.ts`、`src/libs/calendar/usecase/timetable-commit-effects.ts`・`.spec.ts`、`src/libs/calendar/usecase/dtos/create-revision.dto.ts`、`move-revision.dto.ts`、`revision-result.dto.ts`、`src/libs/calendar/usecase/params/revision-start-date.param.ts`、`test/regular-timetable.e2e-spec.ts`
- Modify: `src/libs/calendar/infrastructure/repositories/calendar.repository.ts`（`findRegulars`）、`src/libs/calendar/infrastructure/command/calendar-date.command.ts`（`setMemos`・`copyMemos`）、`src/libs/calendar/presentation/calendar.v3.controller.ts`、`src/libs/calendar/calendar.v3.module.ts`
- Test: `calendar.repository.spec.ts`、`src/libs/calendar/presentation/calendar-write.v3.controller.spec.ts`

**Interfaces:**
- Consumes: Task 3 の `findCurrentPair`・`findRevision`・`createRevision`・`moveRevision`・`cancelRevision`、`TimetableChanges.calendarDateMemoCopies`
- Produces:
  - `CalendarRepository.findRegulars(manager: EntityManager): Promise<RegularCalendar[]>`（ロックなし。`calendar_parents`・`calendar_special_settings` を `NOT EXISTS` で除く）
  - `CalendarDateCommand.setMemos(manager, calendarId: string, items: { date: string; memo: string }[]): Promise<void>`（memo の値ごとに 1 本の UPDATE）
  - `CalendarDateCommand.copyMemos(manager, input: { fromCalendarId: string; toCalendarId: string; dates: string[] }): Promise<void>`（元の行を 1 本で読み、memo が null でない日を `setMemos`）
  - `TimetableCommitEffects.afterCommit(changes: TimetableChanges, options?: { pastDates?: string[] }): Promise<void>`（タグは `calendarCacheTags(touchedCalendarIds)` と `pastDateCacheTags({ dates: pastDates, now: dayjs() })`。CDN・共有キャッシュ・socket を `Promise.all`。reject しない）
  - `RegularTimetableV3Service`:
    - `createRevision(dto: CreateRevisionDto): Promise<RevisionResultDto>`
    - `moveRevision(startDate: string, dto: MoveRevisionDto): Promise<RevisionResultDto>`
    - `cancelRevision(startDate: string): Promise<void>`
    - 流れ: `lockTimetableWrites` → `findRegulars` → `findCurrentPair`／`findRevision` → `snapshotLoader.load(manager, 組の id（作るときは 2 つ、動かす・取り消すときは 4 つ）, { dates })` → policy → `persistTimetableChanges` → `operationCommand.insertMany(operationsToCreate)` → `calendarDateMemoCopies` ごとに `copyMemos` → コミット → `afterCommit`。`today` は `getBaseDate(dayjs()).format('YYYY-MM-DD')`
    - `dates` には、作るときは今の組の `startDate` 以後の行の日、動かすときは `from`〜`to` の間の日を渡す
    - 取り消しは、snapshot のあとで取り消す 2 行の運用を `findIdsByCalendarId(…, { lock: true })` で押さえ、`countUsage`（2 行の合計）・`countSightingsByOperationIds`・新しい `countTripOperationListsByOperationIds` で数える。policy のあと、運用を消す（`deleteByIds`）→ `persistTimetableChanges`（前の組を保存し、2 行を消す）の順
  - `OperationCommand.countTripOperationListsByOperationIds(manager, operationIds: string[]): Promise<number>`
  - DTO:
    - `CreateRevisionDto { @IsDateOnly() startDate: string; @IsBoolean() copyOperations: boolean; @IsBoolean() copyHolidays: boolean }`（3 つとも必須）
    - `MoveRevisionDto { @IsDateOnly() startDate: string }`、`RevisionStartDateParam { @IsDateOnly() startDate: string }`
    - `RevisionResultDto { created: { calendarId; calendarName; dayPattern; startDate; endDate: string | null; operationCount: number }[]; ended: { calendarId; calendarName; endDate: string }[]; copiedHolidayDates: string[] }`。`operationCount` は、作るときは写した数、動かすときは `snapshot.operationNumbers` の数
  - controller（`/:id` より前に書く）:
    - `@Post('/revisions') @RBAC(Role.MANAGER)` → 201 `RevisionResultDto`（メソッド名 `postRevision`）
    - `@Patch('/revisions/:startDate') @RBAC(Role.MANAGER)` → 200 `RevisionResultDto`（`patchRevision`）
    - `@Delete('/revisions/:startDate') @RBAC(Role.MANAGER) @HttpCode(204)`（`deleteRevision`）

- [ ] **Step 1: spec を書く**
  - `timetable-commit-effects.spec.ts`: `it('calendar タグと過ぎた日の sighting-date タグで CDN と共有キャッシュを捨て、socket に送る')`、`it('どれかが reject しても reject しない')`
  - `regular-timetable.v3.service.spec.ts`（`special-timetable.v3.service.spec.ts` の作りにそろえる）: `it('createRevision はロック → 今の組を読む → load → 保存 → 運用 → memo の順で呼び、コミットのあとに 4 行と子のタグで捨てる')`、`it('policy が投げたら失効も socket もしない')`、`it('cancelRevision は運用を消してからカレンダーを消す')`
  - `calendar.repository.spec.ts`: `it('findRegulars は臨時と運休日つきを返さない')`
  - controller spec: `it('POST /revisions は 201、startDate が日付でない・copyOperations が無いと 422')`、`it('PATCH /revisions/:startDate は 200')`、`it('DELETE /revisions/:startDate は 204、:startDate が日付でなければ 422')`、`it('/revisions が /:id に取られない')`
- [ ] **Step 2: e2e を書く**（`test/regular-timetable.e2e-spec.ts`。`special-timetable.e2e-spec.ts` と同じく、外側のロールバックするトランザクションに乗る `dataSource` を渡す。手元の写しの今の組は 2026-03-14 始まりで、今日が 2027-03-13 より前であることが前提）
  - `it('2027-03-13 の改正を作る（最後にロールバック）')`: 新しい平日の行の運用が 105、土休日が 94。新しい 2 行の calendar_dates が 15 日ずつで、memo も写っている。前の組の `end_date` が `2027-03-12`。`CalendarQuery.findManyActiveBySpecificDate` で、2027-03-12 は前の組、2027-03-13 は新しい組の平日・土休日が 1 つずつだけ有効（`dayPattern` ごとに数えて 1 以下）。かかった時間をログに出す（Lambda の 3 秒の目安）
  - `it('作ってから取り消すと元に戻る（最後にロールバック）')`: calendars・calendar_dates・operations の件数と前の組の `end_date`（NULL）が作る前と同じ
  - `it('作ってから 2027-03-20 へ動かす（最後にロールバック）')`: 前の組の `end_date` が `2027-03-19`、新しい組の `start_date` が `2027-03-20`
  - `it('今の組だけを親にした臨時が 2027-03-15 を走るなら 422 で、何も書かれない')`
  - `it('取り消す組を親にした臨時があれば 422')`
- [ ] **Step 3: 落ちるのを見る** — `npx vitest run src/libs/calendar` と `npm run dotenv -- npm run test:e2e -- test/regular-timetable.e2e-spec.ts`
- [ ] **Step 4: 実装する**（`CalendarV3Module` の providers に `RegularTimetableV3Service`・`TimetableCommitEffects`・`TimetableSnapshotLoader` などを足す）
- [ ] **Step 5: 通るのを見る** — 同じ 2 つのコマンド
- [ ] **Step 6: コミット** — `feat: :sparkles: ダイヤ改正を作る・動かす・取り消す口を足す`

### Task 7: 日付の口と、`/v3/calendar-dates` の書き込みの口を消す

**Files:**
- Create: `src/libs/calendar/usecase/calendar-dates.v3.service.ts`・`.spec.ts`、`src/libs/calendar/usecase/dtos/add-calendar-dates.dto.ts`、`remove-calendar-dates.dto.ts`
- Modify: `calendar.v3.controller.ts`、`calendar.v3.module.ts`、`calendar-date.command.ts`（`findRowsByKeys`）、`timetable-policy.domain.ts`（`replaceRegularRows` を消す）、`calendar-date.v3.controller.ts`・`.spec.ts`、`calendar-date.v3.service.ts`・`.spec.ts`、`calendar-date.v3.module.ts`
- Delete: `src/libs/calendar/usecase/dtos/create-calendar-date.dto.ts`・`.spec.ts`、`params/calendar-date-id.param.ts`（ほかで使っていなければ）
- Test: `calendar-write.v3.controller.spec.ts`、`test/regular-timetable.e2e-spec.ts`

**Interfaces:**
- Consumes: Task 4 の `addDates`・`removeDates`、Task 6 の `TimetableCommitEffects`・`setMemos`
- Produces:
  - `AddCalendarDatesDto { dates: AddCalendarDateItemDto[] }`（`@IsArray @ArrayMinSize(1) @ArrayMaxSize(400) @ValidateNested({ each: true }) @Type(() => AddCalendarDateItemDto)`）、`AddCalendarDateItemDto { @IsDateOnly() date: string; @IsOptional() @IsString() memo?: string }`
  - `RemoveCalendarDatesDto { @IsArray @ArrayMinSize(1) @ArrayMaxSize(400) @IsDateOnly({ each: true }) dates: string[] }`
  - `CalendarDateCommand.findRowsByKeys(manager, calendarId: string, dates: string[]): Promise<CalendarDateDetailsDto[]>`（日付の昇順）
  - `CalendarDatesV3Service.addDates(calendarId: string, items: { date: string; memo?: string }[]): Promise<CalendarDateDetailsDto[]>`
  - `CalendarDatesV3Service.removeDates(calendarId: string, dates: string[]): Promise<void>`
    - 流れ: ロック → `calendarRepository.findById` で種類を見る（無い・運休日つきは 422。運休日つきの文は「運休日つきダイヤには日付を書けません」）→ 定期なら `[id]`、臨時なら親の id で `load(…, { dates })` → policy → 保存 → add は memo のある日を `setMemos` → `findRowsByKeys` → コミット → `afterCommit(changes, { pastDates: dates })`
  - controller:
    - `@Post('/:id/dates') @RBAC(Role.MANAGER)` → 201 `CalendarDateDetailsDto[]`（`postDates`）
    - `@Delete('/:id/dates') @RBAC(Role.MANAGER) @HttpCode(204)`、body `RemoveCalendarDatesDto`（`deleteDates`）
  - `CalendarDateV3Controller` は `findMany` だけ、`CalendarDateV3Service` も `findMany` だけになる（使わなくなった依存は constructor から外す）

- [ ] **Step 1: spec を書く**
  - `calendar-dates.v3.service.spec.ts`: `it('定期に足すと memo を書き、書いた行を返し、過ぎた日なら sighting-date のタグも捨てる')`、`it('臨時は親の id で load する')`、`it('運休日つき・無いカレンダーは 422 で、load も失効もしない')`、`it('policy が投げたら memo も失効もしない')`
  - controller spec: `it('POST /:id/dates は 201、dates が空・401 個・日付でない項目は 422')`、`it('DELETE /:id/dates は body の dates を渡して 204')`（supertest の `.delete(…).send({ dates: [...] })`）、`it('DELETE /:id/dates の body が無いと 422')`
  - `calendar-date.v3.controller.spec.ts`: `it('POST / と DELETE /:id は無い（404）')`
  - `calendar-date.v3.service.spec.ts` の create・deleteOneById の spec は消す
- [ ] **Step 2: e2e を足す**（`test/regular-timetable.e2e-spec.ts`）
  - `it('祝日を土休日ダイヤ → 平日ダイヤの順で足し、祝日の一覧で aligned になる（最後にロールバック）')`: 今の組に `2027-11-24`（memo「テスト」）を足す。両方の行が memo 付きで入る（Task 9 の前なら、calendar_dates を直接読んで確かめる）
  - `it('平日ダイヤを先にすると、両方を親にした臨時の運転日が 422（最後にロールバック）')`
  - `it('臨時の運転日を DELETE で外すと、結んだ運休日つきの type2 からも外れる（最後にロールバック）')`
- [ ] **Step 3: 落ちるのを見る** — `npx vitest run src/libs/calendar` と e2e
- [ ] **Step 4: 実装する**。`replaceRegularRows` とその spec を消す
- [ ] **Step 5: 通るのを見る** — 上の 2 つと `npx vitest run src/core/modules/cache-control`（`CalendarDateV3Controller` の行が残っている）
- [ ] **Step 6: コミット** — `feat: :sparkles: ダイヤの日付をまとめて書く口を足し、運行日例外の書き込みの口を消す`

### Task 8: 運用の口を定期にも効かせ、まとめて消す口を足す

**Files:**
- Create: `src/libs/calendar/usecase/timetable-operations.v3.service.ts`・`.spec.ts`、`src/libs/calendar/usecase/dtos/remove-operations.dto.ts`
- Modify: `add-operations.dto.ts`（上限 200）、`special-timetable.v3.service.ts`・`.spec.ts`（`addOperations`・`removeOperation` を外す）、`operation.command.ts`（`findByIds`・`countUsageByIds`）、`calendar.v3.controller.ts`、`calendar.v3.module.ts`
- Test: `calendar-write.v3.controller.spec.ts`、`test/regular-timetable.e2e-spec.ts`、`test/special-timetable.e2e-spec.ts`（呼ぶ service を替える）

**Interfaces:**
- Consumes: Task 5 の `addRegularOperations`・`removeOperations`・`OperationUsage`、今の `TimetablePolicy.addOperations`（臨時）
- Produces:
  - `RemoveOperationsDto { @IsArray @ArrayMinSize(1) @ArrayMaxSize(200) @IsUUID(undefined, { each: true }) operationIds: string[] }`
  - `OperationCommand.findByIds(manager, ids: string[], options: { lock?: boolean }): Promise<OperationModel[]>`（id の昇順で FOR UPDATE）
  - `OperationCommand.countUsageByIds(manager, ids: string[]): Promise<Map<string, { tripOperationListCount: number; sightingCount: number }>>`（GROUP BY で 2 本）
  - `TimetableOperationsV3Service.addOperations(calendarId: string, operationNumbers: string[]): Promise<OperationDetailsDto[]>`（定期は `addRegularOperations`、臨時は `addOperations`、運休日つきは 422）
  - `TimetableOperationsV3Service.removeOperations(calendarId: string, operationIds: string[]): Promise<void>`（snapshot のあとで `findByIds(lock)`。1 つでもそのカレンダーのものでなければ `NotFoundException('運用が見つかりません')`）
  - controller: `postOperations`・`deleteOperation`（1 つ）は新しい service を呼ぶ。`@Delete('/:id/operations') @RBAC(Role.EDITOR, Role.MANAGER) @HttpCode(204)` を足す（`deleteOperations`）。`/:id/operations/:operationId` と取り違えない

- [ ] **Step 1: spec を書く**
  - service spec: `it('定期に足すと addRegularOperations を通し、定期と子のタグで捨てる')`、`it('臨時に足すと addOperations を通す')`、`it('運休日つきは 422')`、`it('removeOperations はほかのカレンダーの運用が 1 つでも混ざれば 404 で何も消さない')`、`it('removeOperations は使用数を数えてから消す')`
  - controller spec: `it('POST /:id/operations は 200 個まで通り、201 個は 422')`、`it('DELETE /:id/operations は body の operationIds を渡して 204、uuid でない・空は 422')`
  - e2e: `it('定期に運用を足すと GET /v3/operations/calendar/:calendarId の読み取り（OperationQuery）に出て、重なる番号は 422（最後にロールバック）')`、`it('目撃のある運用を混ぜてまとめて消すと 422 で、1 つも消えない（最後にロールバック）')`
- [ ] **Step 2: 落ちるのを見る** — `npx vitest run src/libs/calendar` と e2e 2 本
- [ ] **Step 3: 実装する**
- [ ] **Step 4: 通るのを見る**
- [ ] **Step 5: コミット** — `feat: :sparkles: 定期ダイヤの運用を足し、運用をまとめて消す口を足す`

### Task 9: 定期ダイヤの一覧と祝日の一覧

**Files:**
- Create: `src/libs/calendar/usecase/dtos/regular-timetable.dto.ts`、`holiday.dto.ts`、`src/libs/calendar/usecase/params/holiday-find-many.query.ts`
- Modify: `calendar-find-many.query.ts`、`calendar.query.ts`・`calendar.query.spec.ts`、`calendar.v3.service.ts`・`.spec.ts`、`calendar.v3.controller.ts`、`src/core/modules/cache-control/cache-control.interceptor.ts`・`.spec.ts`、`cache-control.routes.spec.ts`
- Test: `calendar.v3.controller.spec.ts`、`test/regular-timetable.e2e-spec.ts`

**Interfaces:**
- Consumes: `dayPatternOf`（Task 1）、`alignHolidays`（Task 2）
- Produces:
  - `CalendarFindManyQuery.kind` は `@IsIn(['special', 'regular'])`。`parentCalendarId` は `kind=special` のときだけ効く
  - `RegularTimetableDto extends CalendarDetailsDto { dayPattern: DayPattern; operationCount: number; tripCount: number; childCalendarIds: string[] }`
  - `CalendarQuery.findManyRegular(): Promise<RegularTimetableDto[]>`（並びは `findManyByServiceName` と同じ `start_date` 昇順・`monday` 降順）
  - `CalendarQuery.findHolidaySources(params: { from: string; to: string }): Promise<{ calendars: HolidaySourceCalendar[]; rows: HolidaySourceRow[] }>`（期間が `from`〜`to` と重なる `weekday`・`holiday` の定期と、その calendar_dates のうち `from`〜`to` の行）
  - `CalendarV3Service.findManyRegular(): Promise<RegularTimetableDto[]>`、`CalendarV3Service.findHolidays(params: { from: string; to: string }): Promise<HolidayEntry[]>`
  - `HolidayFindManyQuery { @IsDateOnly() from: string; @IsDateOnly() @IsPeriodWithin('from', 1096) to: string }`（両方必須・3 年まで）
  - interceptor: `res.locals.cacheControl`（string）があればメタデータより優先して書く（計画で決めたこと 3）
  - controller:
    - `findMany` に `@Res({ passthrough: true }) res: Response` を足し、`kind=regular` なら `res.locals.cacheControl = CACHE_CONTROL.REALTIME` を入れて `findManyRegular()` を返す。`serviceName`・`include`・`fields` は見ない
    - `@Get('/holidays') @CacheControl(CACHE_CONTROL.REALTIME)`（`findHolidays`。`/:id` より前）

- [ ] **Step 1: spec を書く**
  - interceptor spec: `it('res.locals.cacheControl があればそれを書く')`、今の spec はそのまま通る
  - `cache-control.routes.spec.ts`: 表に `[CalendarV3Controller, 'findHolidays', REALTIME]` を足す
  - `calendar.query.spec.ts`（手元の DB を使う作りなら e2e に回す）: `it('findManyRegular は臨時・運休日つきを返さず、件数と子の id を付ける')`、`it('findHolidaySources は期間が重ならない定期を返さない')`
  - controller spec: `it('GET /?kind=regular は findManyRegular を返し、Cache-Control が no-store')`、`it('GET / と ?kind=special は private, max-age=3600 のまま')`、`it('GET /holidays は from・to が必須で、3 年を超えると 422、/:id に取られない')`
  - e2e: `it('改正を作ると、kind=regular に 2 行増え、祝日の一覧の 2027-03-22 が aligned で weekdayCalendarId が新しい平日の行（最後にロールバック）')`、`it('平日ダイヤだけに足した日は weekday-only として出る（最後にロールバック）')`
- [ ] **Step 2: 落ちるのを見る** — `npx vitest run src/libs/calendar src/core/modules/cache-control` と e2e
- [ ] **Step 3: 実装する**
- [ ] **Step 4: 通るのを見る**
- [ ] **Step 5: コミット** — `feat: :sparkles: 定期ダイヤの一覧と祝日の一覧を読む口を足す`

### Task 10: 臨時ダイヤの書き込みを manager だけにする

**Files:**
- Modify: `calendar.v3.controller.ts`
- Test: `calendar-write.v3.controller.spec.ts`

**Interfaces:**
- Produces: `post`・`patch`・`delete`・`putReplacedTrips` を `@RBAC(Role.MANAGER)` にする。`postOperations`・`deleteOperation`・`deleteOperations`・`postCopyFromParent` は `@RBAC(Role.EDITOR, Role.MANAGER)` のまま

- [ ] **Step 1: spec を書き換える** — 今の `it('書き込みの口はどれも @RBAC(EDITOR, MANAGER)')` を 2 つに分ける
  - `it('ダイヤを書く口は @RBAC(MANAGER)')`: `post`・`patch`・`delete`・`putReplacedTrips`・`postRevision`・`patchRevision`・`deleteRevision`・`postDates`・`deleteDates` が `[Role.MANAGER]`
  - `it('運用を書く口は @RBAC(EDITOR, MANAGER)')`: `postOperations`・`deleteOperation`・`deleteOperations`・`postCopyFromParent`
  - `it('読み取りの口に @RBAC は無い')`: `findMany`・`findHolidays`・`findOne` などが `undefined`
- [ ] **Step 2: 落ちるのを見る** — `npx vitest run src/libs/calendar/presentation`
- [ ] **Step 3: 実装する**
- [ ] **Step 4: 通るのを見る**。最後に `npm run test`（全部）と `npm run lint`、`npx tsc --noEmit -p tsconfig.json`、e2e の 2 本（`test/special-timetable.e2e-spec.ts`・`test/regular-timetable.e2e-spec.ts`）を流す
- [ ] **Step 5: コミット** — `feat: :sparkles: 臨時ダイヤの作成・編集・削除・差し替える列車を manager だけにする`

### Task 11: ADR

**Files:**
- Create: `docs/adr/0028-calendar-dates-and-revisions-under-calendars.md`
- Modify: `docs/adr/0025-calendar-aggregate-and-timetable-service.md`、`docs/adr/0027-special-timetable-operations.md`

- [ ] **Step 1: CloudFront の失効の上限を確かめる**（spec 7.16・11 章）。context7（なければ AWS の一次の文書）で、1 回の `CreateInvalidation` に渡せるパスの数を調べる。日付 400 個＋カレンダーで超えるなら、`CdnInvalidation.invalidate` で分けて送るのを Task 7 に戻って足す。超えないなら、調べた先と数を ADR に書く
- [ ] **Step 2: ADR-0028 を書く**（仮題「ダイヤの日付と改正を /v3/calendars の下の口で書く」。natural-japanese で書き、yomiyasu で推敲する）。spec 9 章の項目をすべて入れる: 7.2 の口、改正を `:startDate` で扱うこと、日付をサブリソースでまとめて書き type を API が決めること、祝日を 2 つのダイヤの日付として持ち一覧で読み戻すこと、`/v3/calendar-dates` の書き込みの口を消したこと、権限の分け方、子の臨時の期間を計算し直すこと、migration が無いこと。あわせて、この計画で決めたこと 3（Cache-Control を `res.locals` で上書き）・4（`removeOperations`）・6（運転日を全部は外せない）と、手元の e2e で測った改正の時間
- [ ] **Step 3: 追記する** — ADR-0025 決定 6 に「`/calendar-dates` の段は ADR-0028 で置き換えた」、同「結果」の「SQL で変えた定期ダイヤの期間を追わない」に「改正の口では ADR-0028 で追う」、ADR-0027 決定 1 の `@RBAC(EDITOR, MANAGER)` に「臨時ダイヤそのものの書き込みは ADR-0028 で MANAGER だけにした」を 1 行ずつ
- [ ] **Step 4: コミット**（docs だけのコミット）— `docs: :memo: ダイヤの日付と改正の口を ADR-0028 にする`

---

## 出し方と、client の計画が頼るもの

### 出す順

1. この PR（api）をマージする。PR の base は master。版上げ・タグの push（api はタグの push でデプロイが走る）は、送る前にユーザーに聞く
2. api を本番に出したら、本番で body 付きの `DELETE`（`DELETE /v3/calendars/:id/dates` か `DELETE /v3/calendars/:id/operations`）を 1 回呼び、CloudFront と Lambda を通って body が届くことを確かめる。届かなければ client を出す前に口の形を考え直す（spec 7.2・10）
3. client の計画 2（管理画面の定期ダイヤ・運用・祝日と、臨時ダイヤの画面の日付を新しい口に移すこと）を出す。api が先でないと、client の新しい画面が 404 になる
4. client を出したあとの別の api の PR で、臨時の `PATCH /v3/calendars/:id` の `operatingDates` を外し、ADR-0028 に 1 行足す（spec 7.11）
5. M24（バックアップから戻す練習）を済ませてから、2027-03-13 の改正を管理の画面で作る（spec 10）

api を先に出したときの、今の client への影響:
- `POST /v3/calendar-dates`・`DELETE /v3/calendar-dates/:id` は、今の client は呼んでいない（spec 7.11）
- 臨時ダイヤの作成・編集・削除・差し替える列車が manager だけになる。今の client の臨時ダイヤの画面を editor が開くと、保存で 403 になる。client の計画で、editor にはこれらのボタンを出さない
- 臨時の運用の 1 つを消す口の 422 の文が、「列車か目撃が残っている運用は削除できません: <番号>」に変わる

### client が頼る口と形

どれも `/v3/calendars` の下。書き込みは `Authorization` の JWT が要る。422 の本文は `{ message: string; statusCode: 422 }` で、当たった日付や運用番号は `message` の文に入る。検証の失敗も 422。

| 口 | 権限 | 要求 | 応答 |
|---|---|---|---|
| `GET /v3/calendars?kind=regular` | なし | — | 200 `RegularTimetable[]`。`Cache-Control: no-store` |
| `POST /v3/calendars/revisions` | manager | `{ startDate: 'YYYY-MM-DD'; copyOperations: boolean; copyHolidays: boolean }` | 201 `RevisionResult` |
| `PATCH /v3/calendars/revisions/:startDate` | manager | `{ startDate: 'YYYY-MM-DD' }`（動かした先） | 200 `RevisionResult` |
| `DELETE /v3/calendars/revisions/:startDate` | manager | — | 204 |
| `POST /v3/calendars/:id/operations` | editor・manager | `{ operationNumbers: string[] }`（1〜200 個・空白なし・10 文字まで） | 201 `OperationDetailsDto[]`（番号の昇順） |
| `DELETE /v3/calendars/:id/operations` | editor・manager | body `{ operationIds: string[] }`（uuid・1〜200 個） | 204。そのカレンダーのものでない id があれば 404 |
| `DELETE /v3/calendars/:id/operations/:operationId` | editor・manager | — | 204 |
| `POST /v3/calendars/:id/operations/copy-from-parent` | editor・manager | — | 201 `OperationDetailsDto[]` |
| `POST /v3/calendars/:id/dates` | manager | `{ dates: { date: 'YYYY-MM-DD'; memo?: string }[] }`（1〜400 個） | 201 `CalendarDateDetailsDto[]`（日付の昇順） |
| `DELETE /v3/calendars/:id/dates` | manager | body `{ dates: 'YYYY-MM-DD'[] }`（1〜400 個） | 204 |
| `GET /v3/calendars/holidays?from=&to=` | なし | `from`・`to` は必須の `YYYY-MM-DD`、`from <= to`、両端を含めて 1096 日まで | 200 `Holiday[]`（日付の昇順）。`Cache-Control: no-store` |
| `POST /v3/calendars`・`PATCH`・`DELETE /v3/calendars/:id`・`PUT /v3/calendars/:id/replaced-trips` | manager（今は editor も） | 変わらない | 変わらない |

```ts
type DayPattern = 'weekday' | 'holiday' | 'other';

// CalendarDetailsDto（id・serviceId・calendarName・sunday〜saturday・startDate・endDate・createdAt・updatedAt）に足したもの
interface RegularTimetable extends CalendarDetailsDto {
    dayPattern: DayPattern;
    operationCount: number;
    tripCount: number;
    childCalendarIds: string[]; // その定期を親に持つ臨時・運休日つき
}

interface RevisionResult {
    created: { calendarId: string; calendarName: string; dayPattern: DayPattern; startDate: string; endDate: string | null; operationCount: number }[]; // weekday・holiday の順
    ended: { calendarId: string; calendarName: string; endDate: string }[];
    copiedHolidayDates: string[];
}

// CalendarDateDetailsDto: { id; calendarId; date; exceptionType: 1 | 2; memo: string | null; createdAt; updatedAt }

type HolidayStatus = 'aligned' | 'weekday-only' | 'holiday-only' | 'type-mismatch' | 'no-pair';
interface Holiday {
    date: string;
    memo: string | null; // 平日の行の memo、無ければ土休日の行の memo
    status: HolidayStatus;
    weekdayCalendarId: string | null;
    holidayCalendarId: string | null;
    weekdayRow: { calendarDateId: string; exceptionType: 1 | 2; memo: string | null } | null;
    holidayRow: { calendarDateId: string; exceptionType: 1 | 2; memo: string | null } | null;
}
```

client が守る順と決まり:
- 祝日を足すときは、土休日ダイヤ（`dayPattern: 'holiday'`）の `POST …/dates` を先に、平日ダイヤの `POST …/dates` をあとに呼ぶ。消すときは平日ダイヤの `DELETE …/dates` を先に呼ぶ（spec 7.15）。2 つ目が失敗したら、祝日の一覧を読み直すと `holiday-only`（足すとき）か `weekday-only`（消すとき）として出る
- 片側だけの日を「そろえる」ときは、残っている側の memo を写して、無い側の `POST …/dates` を呼ぶ（spec 8）。`type-mismatch` は、逆の側の日付を `DELETE` してから足し直す
- 取り消しのボタンは、いちばん新しい組（`endDate` が null）の 2 行がどちらも `tripCount === 0` かつ `childCalendarIds` が空で、`startDate` が今日より後のときだけ出す（API も 422 で断る）
- 臨時ダイヤの運転日の足し外しは、新しい `…/dates` の口に移す。`PATCH` の `operatingDates` は、client を出したあとの api の PR で消える
- 運用を書いたら `QueryInvalidator.invalidate('timetable')` を呼ぶ（`GET /v3/operations/calendar/:calendarId` は `private, max-age=3600` のため。spec 7.8）。`kind=regular` と `/holidays` は `no-store` なので、書いたあとはそのまま読み直してよい

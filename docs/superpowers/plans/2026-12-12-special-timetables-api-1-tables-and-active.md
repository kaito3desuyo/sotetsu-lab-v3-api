# 臨時ダイヤ API 段 1: 表・種類・その日に有効なダイヤ Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 臨時ダイヤの土台として、サブテーブル 3 つ・カレンダーの種類の見分け方・`GET /v3/calendars/active?date=` を入れ、既存の「今日のダイヤ」と一覧は定期だけを返すようにする。

**Architecture:** 3 つのサブテーブルを TypeORM のモデルで足し、migration は generate で作る。種類（regular / special / cancellable）は行の有無から純粋関数で決める。日付の判定は既存の `resolveCalendarIdBySpecificDate` の式を「全部集める」形に広げ、既存の 1 件版はその先頭を定期だけから取る。

**Tech Stack:** NestJS 12・TypeORM 1.x・PostgreSQL（Supabase）・Vitest

**Spec:** `docs/superpowers/specs/2026-12-11-special-timetables-design.md`（土台は `docs/superpowers/specs/2026-10-12-special-trips-design.md`）

## 段の全体（計画は段ごとに書く）

| 段 | 中身 | 計画 |
|---|---|---|
| API 1 | 表・種類・その日に有効なダイヤ・既存の判定を定期だけに | この文書 |
| API 2 | `Timetable` 集約と不変条件・臨時ダイヤと運転日と運休日の書き込み・`calendar-date:<日付>` の失効・ADR | 次に書く |
| API 3 | 子を束ねた列車の取得・`calendarIds` の複数指定・その日の運用（置き換え・追加・持たない）・`trips.extra_calendar_id` の削除 | API 2 の後 |
| client 1 | 日付で動くページと投稿の「列車から選ぶ」を、その日に有効なダイヤの集まりに移す | API 3 の後 |
| client 2 | 臨時ダイヤの入力（ダイアログ・運転日をまとめて入れる補助） | |
| client 3 | 全線時刻表・駅別時刻表の ◆ と運転日の注記 | |
| client 4 | ダイヤグラムの 2 つの開き方 | |

段ごとに PR を分ける。API 1 はデータが無くても今の動きを変えないので、単独で出せる。

## Global Constraints

- GTFS のメインテーブル（`calendars`・`calendar_dates`）には列を足さない
- 3 つのサブテーブルは、主キーが別の `id`（uuid）で、`created_at`・`updated_at`（timestamptz(3)）を持つ
- 種類: `calendar_special_settings` に行があれば special、`calendar_parents` に行があって special でなければ cancellable、どちらにも無ければ regular。「曜日がすべて false なら臨時」は使わない
- `operation_mode` の値は `replace`・`append`・`none`
- `findOneBySpecificDate` は regular だけを対象にする
- query は `createQueryBuilder` だけで書く。anti-join は `NOT EXISTS (subQuery)`
- migration は `npm run migration:generate` で作る。制約名は既定のまま
- モデルを足したら `src/core/configs/entities.ts` の一覧にも足す
- ESM: 相対 import は `.js` 付き。関連の型は `Relation<…>` を `import type` で読む
- strict。`as any`・`@ts-ignore` は使わない
- テストと migration は SWC を使うのでサンドボックスの外で流す
- コミットは Conventional Commits＋絵文字。ドメイン名は日本語（calendar → カレンダー）。メッセージは `-F` のファイルで渡す

## Review Focus

1. 祝日などで定期の土休日ダイヤに type1 がある日に、臨時ダイヤにも type1 がある → active は両方を返し、`/as/of/:date` は定期だけを返す（Task 3）
2. 期間（start_date〜end_date）の外にある type1 → 今と同じく有効にしない（Task 2）
3. `GET /v3/calendars`（一覧）に臨時・運休日つきが混ざる → 既定では定期だけを返す（Task 3）
4. 子を持つ定期ダイヤを消す → FK で拒否される。臨時・運休日つきを消すと、その行のサブテーブルの行も消える（Task 1 の確認）
5. `date` が `2026-9-19` のような形 → 422（Task 4）

---

### Task 1: サブテーブル 3 つと migration

**Files:**
- Create: `src/libs/calendar/infrastructure/models/calendar-parent.model.ts`
- Create: `src/libs/calendar/infrastructure/models/calendar-cancellation-source.model.ts`
- Create: `src/libs/calendar/infrastructure/models/calendar-special-setting.model.ts`
- Create: `src/libs/calendar/domain/calendar-kind.ts`
- Modify: `src/core/configs/entities.ts`
- Modify: `src/libs/calendar/calendar.libs.module.ts`（`TypeOrmModule.forFeature` に 3 モデルを足す）
- Create: `db/migrations/<timestamp>-CalendarKindTables.ts`（generate）

**Interfaces:**
- Produces:
  - `CalendarParentModel`（表 `calendar_parents`）: `id`・`calendarId`・`parentCalendarId`・`createdAt`・`updatedAt`。`@Index(['calendarId', 'parentCalendarId'], { unique: true })`・`@Index(['parentCalendarId'])`。`calendar`（`calendar_id`・`onDelete: 'CASCADE'`）と `parentCalendar`（`parent_calendar_id`・`onDelete: 'RESTRICT'`）の `ManyToOne`
  - `CalendarCancellationSourceModel`（表 `calendar_cancellation_sources`）: `id`・`cancellableCalendarId`・`specialCalendarId`・`createdAt`・`updatedAt`。2 列の組で一意・`specialCalendarId` に索引。どちらの FK も `onDelete: 'CASCADE'`
  - `CalendarSpecialSettingModel`（表 `calendar_special_settings`）: `id`・`calendarId`（一意）・`operationMode`（`varchar(16)`）・`createdAt`・`updatedAt`。FK は `onDelete: 'CASCADE'`
  - `calendar-kind.ts`: `CALENDAR_KINDS = ['regular', 'special', 'cancellable'] as const`・`type CalendarKind`・`OPERATION_MODES = ['replace', 'append', 'none'] as const`・`type OperationMode`・`resolveCalendarKind(params: { hasSpecialSetting: boolean; parentCount: number }): CalendarKind`

- [ ] **Step 1: `calendar-kind.spec.ts` を書く**

```ts
describe('resolveCalendarKind', () => {
    it.each([
        [{ hasSpecialSetting: false, parentCount: 0 }, 'regular'],
        [{ hasSpecialSetting: true, parentCount: 2 }, 'special'],
        [{ hasSpecialSetting: true, parentCount: 0 }, 'special'],
        [{ hasSpecialSetting: false, parentCount: 1 }, 'cancellable'],
    ])('%o は %s', (params, expected) => {
        expect(resolveCalendarKind(params)).toBe(expected);
    });
});
```

- [ ] **Step 2: 落ちるのを見る** — `npx vitest run src/libs/calendar/domain/calendar-kind.spec.ts`（サンドボックス外）→ import できずに FAIL
- [ ] **Step 3: `calendar-kind.ts` と 3 つのモデルを書き、`entities.ts` と `CalendarLibsModule` に足す。** モデルの書き方は `calendar-date.model.ts` にそろえる
- [ ] **Step 4: 通るのを見る** — 同じコマンドで PASS。`npx vitest run src/core/configs/entities.spec.ts` も PASS
- [ ] **Step 5: migration を generate する** — 手元の Supabase を起こしてから `npm run migration:generate -- db/migrations/CalendarKindTables`（サンドボックス外）。出た SQL に、3 つの CREATE TABLE・一意索引・FK（`ON DELETE CASCADE` と、`parent_calendar_id` だけ `ON DELETE RESTRICT`）があり、`calendars`・`calendar_dates` への ALTER が無いことを読んで確かめる
- [ ] **Step 6: 手元の DB で確かめる** — `npm run migration:run` → 手元の DB で、子を持つ定期を `DELETE FROM calendars` すると FK で失敗し、子の臨時を消すと `calendar_parents` の行も消えることを SQL で確かめる（確かめた行は消す）→ `npm run migration:revert` → `npm run migration:run`
- [ ] **Step 7: コミット** — `feat: :sparkles: カレンダーの親・運休日の出どころ・臨時の設定の表を足す`

### Task 2: その日に有効なカレンダーを全部集める判定

**Files:**
- Modify: `src/libs/calendar/infrastructure/queries/resolve-calendar-id-by-specific-date.ts`
- Test: `src/libs/calendar/infrastructure/queries/resolve-calendar-id-by-specific-date.spec.ts`

**Interfaces:**
- Produces: `resolveActiveCalendarIds(params: { candidates: CalendarDateCandidate[]; exceptions: CalendarDateExceptionCandidate[] }): string[]` — 式は今の `resolveCalendarIdBySpecificDate` と同じで、合うものを `candidates` の順に全部返す。`resolveCalendarIdBySpecificDate` は `resolveActiveCalendarIds(...)[0] ?? null` にする（名前と挙動は変えない）

- [ ] **Step 1: spec に足す**

```ts
describe('resolveActiveCalendarIds', () => {
    it('曜日が合う定期と、type1 のある臨時を両方返す', () => {
        expect(resolveActiveCalendarIds({
            candidates: [
                { id: 'holiday', dayOfWeekMatches: true },
                { id: 'special', dayOfWeekMatches: false },
                { id: 'weekday', dayOfWeekMatches: false },
            ],
            exceptions: [{ calendarId: 'special', exceptionType: 1 }],
        })).toEqual(['holiday', 'special']);
    });
    it('type2 のある運休日つきは外す', () => {
        expect(resolveActiveCalendarIds({
            candidates: [
                { id: 'holiday', dayOfWeekMatches: true },
                { id: 'cancellable', dayOfWeekMatches: true },
            ],
            exceptions: [{ calendarId: 'cancellable', exceptionType: 2 }],
        })).toEqual(['holiday']);
    });
    it('何も合わなければ空', () => {
        expect(resolveActiveCalendarIds({
            candidates: [{ id: 'weekday', dayOfWeekMatches: false }],
            exceptions: [],
        })).toEqual([]);
    });
});
```

- [ ] **Step 2: 落ちるのを見る** — `npx vitest run src/libs/calendar/infrastructure/queries/resolve-calendar-id-by-specific-date.spec.ts` → FAIL
- [ ] **Step 3: `resolveActiveCalendarIds` を書き、`resolveCalendarIdBySpecificDate` をそれの先頭にする**
- [ ] **Step 4: 通るのを見る** — 同じコマンドで、既存のテストも含めて PASS。`npx vitest run src/libs/calendar/infrastructure/verification` も PASS（等価ゲート）
- [ ] **Step 5: コミット** — `refactor: :recycle: その日に有効なカレンダーを全部集める判定を分ける`

### Task 3: CalendarQuery — 有効な集まり・定期だけの判定と一覧

**Files:**
- Modify: `src/libs/calendar/infrastructure/queries/calendar.query.ts`
- Create: `src/libs/calendar/usecase/dtos/active-calendar.dto.ts`
- Test: `src/libs/calendar/infrastructure/queries/calendar.query.spec.ts`

**Interfaces:**
- Consumes: Task 1 のモデル 3 つと `resolveCalendarKind`、Task 2 の `resolveActiveCalendarIds`
- Produces:
  - `ActiveCalendarDto extends CalendarDetailsDto`: `kind: CalendarKind`・`parentCalendarIds: string[]`・`operationMode: OperationMode | null`（special 以外は null）
  - `CalendarQuery.findManyActiveBySpecificDate(params: { date: string }): Promise<ActiveCalendarDto[]>` — 候補の取り方は `findOneBySpecificDate` と同じ（期間で絞り、その日の calendar_dates を読む）。有効な id について、`calendar_parents` と `calendar_special_settings` をそれぞれ `IN (:...ids)` で 1 回ずつ読み、種類と親を詰める。並びは regular → special → cancellable、同じ種類の中は候補の順
  - `findOneBySpecificDate` と `findManyByServiceName` は、候補を regular だけにする。条件は `NOT EXISTS (calendar_parents の calendar_id = calendar.id)` と `NOT EXISTS (calendar_special_settings の calendar_id = calendar.id)` の 2 つを `andWhere` で足す（どちらもサブクエリを `createQueryBuilder` で作る）
  - `CalendarQuery` のコンストラクターに `CalendarParentModel` と `CalendarSpecialSettingModel` の Repository を足す

- [ ] **Step 1: spec に足す**（既存の `buildQueryBuilderMock` に `subQuery`・`from`・`getQuery` など NOT EXISTS の組み立てに要るメソッドを足して使う）
  - `findManyActiveBySpecificDate`: 土休日ダイヤ（曜日が合う）と臨時（曜日すべて false・その日の type1・settings 行あり・親は土休日ダイヤと平日ダイヤ）と運休日つき（親は土休日ダイヤ・その日の type2）を候補にすると、返るのは `[{ id: 'holiday', kind: 'regular', parentCalendarIds: [], operationMode: null }, { id: 'special', kind: 'special', parentCalendarIds: ['holiday', 'weekday'], operationMode: 'append' }]`（`expect.objectContaining` で比べる）
  - `findManyActiveBySpecificDate`: 期間の外の type1 だけを持つ臨時は返らない
  - `findOneBySpecificDate`: カレンダーの qb の `andWhere` に `NOT EXISTS` の条件が 2 つ渡ること（Review Focus 1。定期だけに絞る式は SQL 側なので、渡した条件を確かめる）
  - `findManyByServiceName`: 同じく `NOT EXISTS` が 2 つ渡ること（Review Focus 3）
- [ ] **Step 2: 落ちるのを見る** — `npx vitest run src/libs/calendar/infrastructure/queries/calendar.query.spec.ts` → FAIL
- [ ] **Step 3: 実装する**
- [ ] **Step 4: 通るのを見る** — 同じコマンドで PASS
- [ ] **Step 5: 手元の DB で確かめる** — `npm run start:dev` を手元の DB で起こし、試しの臨時（settings 行・親 2 つ・その日の type1）を SQL で入れて、`GET /v3/calendars/as/of/<その日>` が定期を返し、`GET /v3/calendars` に臨時が出ないことを見る。入れた行は消す（Task 4 の後にまとめてもよい）
- [ ] **Step 6: コミット** — `feat: :sparkles: その日に有効なカレンダーを全部取り、既存の判定と一覧は定期だけにする`

### Task 4: `GET /v3/calendars/active?date=`

**Files:**
- Create: `src/libs/calendar/usecase/params/date.query.ts`
- Modify: `src/libs/calendar/usecase/calendar.v3.service.ts`
- Modify: `src/libs/calendar/presentation/calendar.v3.controller.ts`
- Test: `src/libs/calendar/presentation/calendar.v3.controller.spec.ts`・`src/libs/calendar/usecase/calendar.v3.service.spec.ts`

**Interfaces:**
- Consumes: `CalendarQuery.findManyActiveBySpecificDate`
- Produces:
  - `DateQuery { @IsDateOnly() date!: string }`
  - `CalendarV3Service.findManyActiveBySpecificDate(params: { date: string }): Promise<ActiveCalendarDto[]>`（`fields` は受けない）
  - ルート `@Get('/active')`・`@CacheControl(CACHE_CONTROL.MASTER)`。`@Get('/:id')` より前に置く

- [ ] **Step 1: controller spec に足す**
  - `GET /active?date=2027-03-20` は service に `{ date: '2027-03-20' }` を渡し、結果をそのまま返す。Cache-Control は `private, max-age=3600`
  - `GET /active?date=2027-3-20` と `GET /active`（date なし）は 422（Review Focus 5）
  - `GET /active?date=2027-03-20` が `/:id` に取られない（service の `findOne` が呼ばれない）
- [ ] **Step 2: service spec に足す** — query の結果をそのまま返す
- [ ] **Step 3: 落ちるのを見る** — `npx vitest run src/libs/calendar/presentation/calendar.v3.controller.spec.ts src/libs/calendar/usecase/calendar.v3.service.spec.ts` → FAIL
- [ ] **Step 4: 実装する**
- [ ] **Step 5: 通るのを見る** — 同じコマンドで PASS。続けて `npm run test`・`npx tsc --noEmit -p tsconfig.json`・`npm run lint` がすべて通る
- [ ] **Step 6: 手元で叩く** — Task 3 の Step 5 の試しのデータで `GET /v3/calendars/active?date=<その日>` が土休日ダイヤと臨時の 2 件を返す。確かめたら試しの行を消す
- [ ] **Step 7: コミット** — `feat: :sparkles: その日に有効なカレンダーの集まりを返す`

### Task 5: ADR

**Files:**
- Create: `docs/adr/0024-calendar-kinds-in-subtables.md`

- [ ] **Step 1: ADR を書く** — 決めたこと（3 つの表・種類の見分け方・臨時の複数の親・組の表を作らない理由・`calendars` に列を足さない理由）、比べた案（`calendars.parent_calendar_id`・`calendar_groups`・曜日すべて false で見分ける）、影響（`findOneBySpecificDate` と一覧は定期だけ）。spec の 2.1 から写し、新しい決めごとは足さない。書いたら natural-japanese の lint を通す
- [ ] **Step 2: コミット** — `docs: :memo: カレンダーの種類をサブテーブルで持つ ADR を書く`

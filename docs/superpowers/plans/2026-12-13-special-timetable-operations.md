# 臨時ダイヤの運用を作る・消す・親から写す（API 段 2b） Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 臨時ダイヤの運用（append の固定運用 91K や、replace の日の運用のひとそろい）を、SQL でなく API で作れるようにする。client の臨時ダイヤの管理画面から使う。

**Architecture:** 書き込みは `SpecialTimetableV3Service` と同じ流れにする。advisory lock → 関わる定期の行のロック → 読み込み → `TimetablePolicy` → 保存 → コミットのあとに `calendar:<臨時>` と親を CDN と共有キャッシュから捨て、socket に知らせる。運用の行は `operations` に作る。列車との結びつき（`trip_operation_lists`）は、写すときだけ作る。

**Tech Stack:** NestJS 12・TypeORM 1.x・vitest

**Spec:** `docs/superpowers/specs/2026-12-11-special-timetables-design.md` §2.3。ADR-0025 の「次は段 2b に回した」の 1 つ目。2026-12-13 にユーザーが「API に足す」と決めた。

## 決めたこと

- 口は臨時ダイヤの下に置く。定期の運用は、今までどおり API から作れない。
  - `POST /v3/special-timetables/:id/operations`（body `{ operationNumbers: string[] }`、1〜50 個）は運用を足し、足した運用を返す
  - `DELETE /v3/special-timetables/:id/operations/:operationId`
  - `POST /v3/special-timetables/:id/operations/copy-from-parent` は replace のときだけ使える
  - どれも `@RBAC(EDITOR, MANAGER)` を付ける
- 断る条件。どれも 422 で、`UseCaseError` を使う。
  - `operationMode === 'none'` の臨時に運用を足そうとした
  - 同じ臨時の中で運用番号が重なる
  - append の運用番号が、親の定期の運用番号と同じ。今は書く側で止めておらず、投稿の 500 で表に出ていた（ADR-0026 の結果）。ここで止める
  - append どうしで、同じ日に同じ運用番号を持つ。これは今の `TimetablePolicy` が断っていて、運用を足すときにも通す
  - 消そうとした運用に、`trip_operation_lists` か目撃が残っている
  - 写すとき、臨時がすでに運用を持っている（写し直しはしない。消してから写す）
- 親から写す（replace）: 親の定期の運用をすべて、同じ番号で臨時に作る。100 も含めて、親の運用をそのまま写す。親の運用の `trip_operation_lists` のうち、列車の `calendar_id` が親の定期のもの（運休日つきへ移した列車は除く）を、新しい運用に同じ並び（`next_trip_operation_list_id` も、写した行どうしでつなぎ直す）で作る。臨時自身の列車への割り当ては作らない。それは client の編集画面で入れる
- `operationMode` を replace と append の間で替えたり、none に替えたりするとき、運用が残っていれば断る。今の `update` に 1 つ条件を足す

## Global Constraints

- query は `createQueryBuilder` だけ。`as any`・`@ts-ignore` は使わない。ESM の相対 import は `.js` を付ける
- 違反は `UseCaseError`（422）。データの不整合は `UnexpectedError`（500）
- 書き込みは `lockTimetableWrites` と同じトランザクションの中で行う。キャッシュの失効と socket は、コミットのあとに 1 回だけ行う（`#afterCommit` を使う）
- migration は無い（表は足さない）
- e2e は手元の DB（`DATABASE_URL` を localhost:54322 に向ける）で、ロールバックするトランザクションの中で流す

## Review Focus

1. 写したあと、親の定期の運用と `trip_operation_lists` が 1 行も変わっていないこと → Task 3 の e2e
2. `next_trip_operation_list_id` が、写した行どうしを指していること（親の行を指したままにならない） → Task 3 の e2e
3. 運休日つきへ移した列車は写さないこと → Task 3 の e2e
4. append の運用番号が親と同じなら 422、別の日の append とだけ重なるなら通ること → Task 1 の domain spec
5. 運用を消したら `operations/active?date=` と `itinerary-links` の共有キャッシュも外れること（`calendar:<臨時>` のタグ） → Task 2 の service spec

---

### Task 1: 決まりを TimetablePolicy に足す

**Files:**
- Modify: `src/libs/calendar/domain/timetable-policy.domain.ts`
- Test: `timetable-policy.domain.spec.ts`

**Interfaces:**
- Produces: `TimetablePolicy.addOperations(snapshot, { specialId: string; operationNumbers: string[] }): TimetableChanges`。snapshot には親の定期の運用番号が要る。`TimetableSnapshot.operationNumbers` に定期の id も入れて足りるなら、そこに入れる。足りなければ `parentOperationNumbers` を足す
- `TimetablePolicy.removeOperation(snapshot, { specialId; operationId; usage: { tripOperationListCount: number; sightingCount: number } }): TimetableChanges`
- `TimetablePolicy.copyParentOperations(snapshot, { specialId }): TimetableChanges`。replace でない、または運用が既にあれば断る
- `update` で、`operationMode` を替えるときに運用が残っていれば断る

- [ ] **Step 1:** 決めたことの断る条件と、通る条件を spec に書く。両方とも書く
- [ ] **Step 2:** テストが落ちることを確かめる（`npx vitest run src/libs/calendar/domain`）
- [ ] **Step 3:** 実装する
- [ ] **Step 4:** テストが通ることを確かめる
- [ ] **Step 5:** コミット `feat: :sparkles: 臨時ダイヤの運用を足す・消す・写す決まりを足す`

### Task 2: 足す口と消す口

**Files:**
- Modify: `special-timetable.v3.controller.ts`、`special-timetable.v3.service.ts`、`CalendarRepository`（読み込みに運用番号と使用数を足す）
- Create: 運用を書く command（`src/libs/operation/infrastructure/commands/operation.command.ts`。repo の `.command.ts` の形に合わせる）、DTO・params
- Test: service spec、controller spec、`test/special-timetable.e2e-spec.ts` に足す

**Interfaces:**
- Produces:
  - `POST /v3/special-timetables/:id/operations` は 201 で `OperationDetailsDto[]` を返す
  - `DELETE /v3/special-timetables/:id/operations/:operationId` は 204。その運用が臨時のものでなければ 404 を返す
- [ ] **Step 1:** service spec を書く。足す・消すと、どちらも `calendar:<臨時>` と親を捨てること。controller spec には RBAC と 422 を書く
- [ ] **Step 2:** テストが落ちることを確かめる
- [ ] **Step 3:** 実装する
- [ ] **Step 4:** spec と e2e を流す。e2e は、append を作る → 91K を足す → 重なる番号は 422 → 消す、の流れにする
- [ ] **Step 5:** コミット `feat: :sparkles: 臨時ダイヤに運用を足す口と消す口を足す`

### Task 3: 親から写す口

**Files:**
- Modify: controller・service、運用の command（写す処理）
- Test: service spec、`test/special-timetable.e2e-spec.ts`

**Interfaces:**
- Produces: `POST /v3/special-timetables/:id/operations/copy-from-parent` は 201 で、作った `OperationDetailsDto[]` を返す
- 写す処理は 1 つのトランザクションで行う。`trip_operation_lists` は 2 回に分けて書く。まず `next_trip_operation_list_id` を NULL にして作り、古い id から新しい id への対応表でつなぎ直す
- [ ] **Step 1:** e2e を書く。replace を作り、土休日の定期列車 1 本を置き換えてから、写す。そのうえで次を確かめる
  - 臨時の運用の数が親と同じ
  - 置き換えた列車の割り当ては写っていない
  - 写した行の `next` が、写した行を指している
  - 親の行は変わっていない
  - 2 回目は 422
- [ ] **Step 2:** テストが落ちることを確かめる
- [ ] **Step 3:** 実装する
- [ ] **Step 4:** spec と e2e を流す
- [ ] **Step 5:** コミット `feat: :sparkles: 置き換えの臨時ダイヤに親の運用を写す口を足す`

### Task 4: ADR と文書

- [ ] **Step 1:** ADR-0027「臨時ダイヤの運用は臨時ダイヤの下の口で作る」を書く（決めたことと、写し方。natural-japanese で書き、yomiyasu で推敲する）。ADR-0025 の「段 2b に回した」の 1 つ目に、済んだことを 1 行足す
- [ ] **Step 2:** `npm run test` を全部流す。e2e の 2 本も流す
- [ ] **Step 3:** コミット `docs: :memo: 臨時ダイヤの運用の作り方を ADR-0027 にする`

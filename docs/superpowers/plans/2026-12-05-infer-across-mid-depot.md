# 途中入出庫のあとを「?」で推定する Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 出庫のあとの行程に実目撃が無ければ、入庫の前の行程の最後の枠の編成を推定（`inferred: true`）で当て、運用カード・編成カード・写しに「?」で出す。

**Architecture:** 行程の区切り（ADR-0022）は変えない。`VehicleItineraryReadModel` に途中入出庫の前後の行程を引く口を 2 つ足し、`SightingCarryOver.buildAssignments` に「入出庫をまたぐ推定」を 1 段足す。`resolveForFormation` は `null` を返す分岐をやめ、入出庫の後の行程へ進んで割り当てを引く。

**Tech Stack:** NestJS 12・TypeScript 6（strict・ESM）・Vitest（SWC。サンドボックスの外で流す）

**Spec:** `docs/superpowers/specs/2026-12-05-infer-across-mid-depot-design.md`

## Global Constraints

- 行程を途中入出庫で区切ることは変えない。目撃の付き先（車庫にいる時間の目撃は出庫の側）も変えない
- 推定は「B に検索の時刻までの実目撃が 1 件も無い」ときだけ。B に実目撃が 1 件でもあれば、今のとおり B の中の目撃だけで割り当てる
- A の最後の枠の編成が、A の最後の区間の終わりから B の最後の区間の終わりまでの間に、A・B 以外の行程か枠の無い運番（休車 100 など）で目撃されていれば当てない
- 車庫にいる間（入庫の到着から出庫の発車まで）は、今のとおり A の最後の枠を返す。日の終わりの入庫（次の出庫が無い）は対象にしない
- 区間のキャッシュ（`itinerary-segments-v2`）の名前空間は変えない
- 相対 import には `.js`。`as any`・`@ts-ignore` は使わない
- コミットは Conventional Commits＋絵文字、本文は日本語。GPG 署名（サンドボックスの外）。メッセージは `.context/commit-msg.txt` に書いて `git commit -F`。末尾に `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` と `Claude-Session: https://claude.ai/code/session_01NxksuqCpWLTXCFvmXt2nKt`
- テストは `npx vitest run <file>` をサンドボックスの外で流す。最後に `npx vitest run` 全体と `npx tsc --noEmit -p tsconfig.json`

## Review Focus

- 入出庫が 2 回続き、B にも C にも目撃が無い日: C も A の編成で推定される（推定が連鎖する）
- 入庫の到着と出庫の発車が同じ時刻: その時刻から B の推定に切り替わる（運用カードと編成カードがそろう）
- 推定の元の編成が、入庫のあとに別の運用で目撃された: B に当てない。編成カードはその別の運用を返す
- 写しの id が重ならない: A と B の同じ運番の枠は `s1#59` と `s1#59#2` になる
- 出庫のあとの区間に、その編成ではない別の編成の目撃がある: 今のとおりその編成。元の編成の編成カードは `null`

---

### Task 1: 途中入出庫の前後の行程を引く口

**Files:**
- Modify: `src/libs/operation/usecase/read-models/vehicle-itinerary.read-model.ts`
- Test: `src/libs/operation/usecase/read-models/vehicle-itinerary.read-model.spec.ts`

**Interfaces:**
- Consumes: `isMidDepotBoundary(prev, next)`（`src/libs/operation/domain/itinerary-link-rule.domain.ts`）
- Produces:
  - `VehicleItineraryReadModel.depotSuccessorOf(itinerary: VehicleItinerary): VehicleItinerary | undefined` — `itinerary.lastSegment` と、同じ運番の時刻順の一覧で次の区間 `n` が `isMidDepotBoundary(last, n)` で、`n` が属する行程の先頭（`segments[0]`）が `n` のとき、その行程
  - `VehicleItineraryReadModel.depotPredecessorOf(itinerary: VehicleItinerary): VehicleItinerary | undefined` — `itinerary.segments[0]` と、同じ運番の一覧で 1 つ前の区間 `p` が `isMidDepotBoundary(p, first)` で、`p` が属する行程の `lastSegment` が `p` のとき、その行程

- [ ] **Step 1: 失敗するテストを書く**（`describe('VehicleItineraryReadModel（途中入出庫の前後）')`）
  - 59 の a（09:00〜11:31・入庫）→ b（16:15〜16:18・出庫）→ c（16:23〜23:00・入庫）で、`depotSuccessorOf(a の行程)` が b の行程、`depotPredecessorOf(b の行程)` が a の行程
  - `depotSuccessorOf(b の行程)` は `undefined`（c は日の終わりの入庫で、次が無い）
  - 入庫の次が出庫でない（a のあとが depotOut の無い区間）なら、どちらも `undefined`
  - 入出庫が 2 回続く（a 入庫 → b 出庫…b2 入庫 → d 出庫）なら、`depotSuccessorOf(b の行程)` が d の行程
- [ ] **Step 2: 流して失敗を見る** — `npx vitest run src/libs/operation/usecase/read-models/vehicle-itinerary.read-model.spec.ts`（メソッドが無いので落ちる）
- [ ] **Step 3: 2 つのメソッドを足す** — `byOperation` の時刻順の一覧で `indexOf` して隣を見る
- [ ] **Step 4: 流して通る** — 同じコマンド
- [ ] **Step 5: コミット** — `feat: :sparkles: 途中入出庫の前後の行程を引けるようにする`

### Task 2: 入出庫をまたぐ推定（割り当て・2 つのカード・写し）

**Files:**
- Modify: `src/libs/operation-sighting/usecase/read-models/sighting-carry-over.read-model.ts`
- Test: `src/libs/operation-sighting/usecase/read-models/sighting-carry-over.read-model.spec.ts`（`describe('SightingCarryOver（途中入出庫）')` の既存のテストを直し、足す）

**Interfaces:**
- Consumes: Task 1 の `depotSuccessorOf`・`depotPredecessorOf`
- Produces: 公開のメソッドの形は変えない（`resolveForOperation`・`resolveForFormation`・`buildCarried` の答えだけが変わる）

- [ ] **Step 1: 既存のテストを新しい答えに直し、足す**（spec の 1570 行目からの `depot` の行程表と `sighting(id, 運番, 編成, 時刻)` を使う）
  - 直す「入庫の前だけに目撃があれば、出庫のあとの運用カードは unsighted」→「…運用カードは入庫の前の編成を推定で返す」: 17:00 で `sighting.id === 's1'`、`sightedAsOperation` が `{ operationId: 'op-59', operationNumber: '59' }`
  - 直す「出庫の区間が始まったら、運用カードは unsighted・編成カードは不明」→「…両方のカードが推定に切り替わる」: 16:15 の運用カードは `s1` の推定、編成カード（20104）は `operationNumber: '59'`・`sightedAsOperation` が非 null
  - 直す「入庫の到着と出庫の発車が同じ時刻なら…」: 12:00 で両方のカードが推定（`'unsighted'`・`null` でない）
  - 直す「過去の運用情報の写しは入出庫をまたがない」→「…またいで出庫のあとの枠にもできる」: `out` は 2 件、`s1#59`（`carriedRunStartSeconds: t('09:00')`）と `s1#59#2`（`t('16:15')`）
  - 足す「出庫のあとの区間で別の編成を目撃していれば、元の編成の編成カードは不明」: s1（20104・09:30）と s2（20102・16:57）、17:00 で 20104 の編成カードは `null`
  - 足す「出庫のあとの検索の時刻より後の目撃は数えない」: s1 と s2（16:57）で、16:20 の運用カードは s1 の推定
  - 足す「入出庫が 2 回続き、間に目撃が無ければ推定が続く」: 59 を a（入庫）→ b（出庫・入庫）→ d（出庫）の 3 行程にし、a だけに目撃。d の時刻の運用カードは a の目撃の推定
  - 足す「入庫のあとに元の編成を枠の無い運番で目撃していれば推定しない」: s1（20104・59・09:30）と s3（20104・100・14:00。`depot` の行程表に 100 の区間は無い）。17:00 の 59 の運用カードは `'unsighted'`
- [ ] **Step 2: 流して失敗を見る** — `npx vitest run src/libs/operation-sighting/usecase/read-models/sighting-carry-over.read-model.spec.ts`
- [ ] **Step 3: `buildAssignments` に推定を 1 段足す**（今の 2〜4 の推定のあと）
  - 行程を `this.itineraries.all()` の順（先頭の区間の時刻順）にたどり、実目撃の無い（`sighted` に無い）行程 B ごとに `A = depotPredecessorOf(B)` を引く
  - A の最後の区間（`A.lastSegment`）の枠の割り当て `a = byRun.get(A.runOf(A.lastSegment))` に `formationNumber` があり、Global Constraints の「当てない」に当たらなければ、B のすべての枠に `{ sighting: a.sighting, formationNumber: a.formationNumber, inferred: true }` を入れる
  - A が先に同じ段で推定を持てば、それを続けて使う（たどる順のおかげで連鎖する）。`sighted` には B を足さない
- [ ] **Step 4: `resolveForFormation` の `null` を返す分岐をやめる**
  - 一番新しい目撃の行程から始め、`lastSegment.depotIn` で検索の秒がその終わり以後、かつ `depotSuccessorOf` の行程の先頭の区間の始まりが検索の秒以前なら、その行程へ進む。これを繰り返したあと、今のとおり `segmentAt` → 枠 → 割り当てを引き、編成が違えば `null`
  - `hasSegmentOfOperationStartedBetween` がほかで使われなくなれば、メソッドと spec のテストを消す
- [ ] **Step 5: `buildCarried` の写しの id を重ねない**
  - `seen`（運番 → 何番目か）を行程ごとに作り直す今の形に、「`depotPredecessorOf` の行程があれば、その行程を終えたときの `seen` を写して始める」を足す。入出庫でつながらない行程の id は変わらない
- [ ] **Step 6: 流して通る** — 同じコマンド。続けて `npx vitest run` 全体と `npx tsc --noEmit -p tsconfig.json`
- [ ] **Step 7: コミット** — `feat: :sparkles: 途中入出庫のあとに目撃が無ければ入庫の前の編成を推定で当てる`

### Task 3: ADR

**Files:**
- Create: `docs/adr/0023-infer-across-mid-depot.md`
- Modify: `docs/adr/0022-itinerary-ends-at-mid-depot.md`（ステータスを「一部を ADR-0023 で改めた」にし、決定 4 と結果の節の該当の行に「ADR-0023 で改めた」と添える。消さない）

- [ ] **Step 1: ADR-0023 を書く** — 0022 と同じ見出し（日時・Agent・ステータス・ブランチ・設計・関連／背景／決定／結果）。中身は spec の「なぜ直すのか」「決めたこと」「案」と、Task 2 の写しの id の決まり
- [ ] **Step 2: 文を整える** — natural-japanese の `scripts/lint.py --genre tech` と `scripts/calques.py`、yomiyasu の `run --final … --material docs/superpowers/specs/2026-12-05-infer-across-mid-depot-design.md` → `verify`。常体
- [ ] **Step 3: コミット** — `docs: :memo: ADR-0023 途中入出庫のあとを推定で埋める`

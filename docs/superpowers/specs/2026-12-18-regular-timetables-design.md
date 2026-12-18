# 定期ダイヤ・運用・祝日の管理（計画 2）API 設計

- 日付: 2026-12-18
- 対象: sotetsu-lab-v3-api（画面は sotetsu-lab-v3-client の `docs/superpowers/specs/2026-12-18-admin-regular-timetable-design.md`）
- ユーザーと決めたこと: `.context/regular-design-brief.md`（2026-12-18）と、この設計の見直しで 2026-12-18 に決めたこと（7.9〜7.12・7.15）。この文書はそれに従う
- 権限の正: client の `docs/superpowers/specs/2026-12-18-admin-section-design.md` の「権限の割り当て」（2026-12-18 の追記で臨時ダイヤの行を直す）
- 下敷き: `docs/superpowers/specs/2026-12-11-special-timetables-design.md`、ADR-0024〜0027

## 1. 何をするか

ダイヤ改正（定期ダイヤの平日・土休日の組を作り、前の組を終わらせる）、定期ダイヤの運用番号の足し消し、ダイヤの日付（祝日・臨時の運転日）の足し消しを、API の口で書けるようにする。改正と祝日は、今はユーザーが DB クライアントで手で入れている。

口は臨時ダイヤと同じく `/v3/calendars` の下に置く。日付は、集約の根であるカレンダーのサブリソース `/v3/calendars/:id/dates` として、定期にも臨時にも同じ口で書く。今の `/v3/calendar-dates` の書き込みの口は消す。書き込みはどれも `TimetablePolicy` と既存の書き込みの流れ（advisory lock → 定期の行の FOR UPDATE → スナップショット → 検査 → 保存 → コミット後に失効）に載せる。migration は要らない。

## 2. なぜやるか

- 改正 1 回の手作業が多い。手元の写し（本番の写し）で数えると、今の組は平日ダイヤが運用 105・土休日ダイヤが運用 94 で、祝日の calendar_dates は 2026-03-20〜2027-12-31 に 37 日ずつある。これを 2 組ぶん入れ、前の 2 行に終わりの日を入れる。
- 次の改正は 2027-03-13。列車は改正の 2 週間ほど前から入力の画面で打ち直すので、改正のダイヤと運用番号はその前に要る。2 月の終わりまでに本番へ出す。
- 運用番号は改正ごとに増減する（2023 年は平日 +65/−16、2026 年は土休日 +4/−8）。前の改正の写しを起点に、足し消しを画面でできるようにしたい。
- 祝日の seed の CSV（`db/seeds/data/syukujitsu.csv`）は 2027-11-23 で終わる。2028 年の分は手で入れることになる。
- 手で入れると、ADR-0026 が書いた事故が起きうる。有効な定期が同じ日に 2 つ重なると、その日の投稿が運用番号の重複で 500 になる（ADR-0026「本番で確かめたこと」）。祝日の片側だけを入れると、その日は平日ダイヤも土休日ダイヤも有効でなくなる（または両方有効になる）。
- 日付を書く口が 2 つに分かれている。定期の calendar_dates は `/v3/calendar-dates` で 1 行ずつ、臨時の運転日は `PATCH /v3/calendars/:id` の `operatingDates` で丸ごと差し替えて書く（ADR-0025 決定 6・ADR-0027 決定 1）。祝日を年に 20 日ほど足すにも、臨時の運転日を 1 日外すにも、使いにくい。

## 3. 目標

- manager が、始まりの日を 1 つ入れるだけで改正の組を作れる。前の組の終わりの日・運用番号の写し・祝日の写しが 1 トランザクションで入る。
- editor と manager が、定期ダイヤごとに運用番号をまとめて足し、まとめて消せる。列車か目撃が使っている運用は消せない（422）。
- manager が、定期にも臨時にも、日付をまとめて足し・まとめて消せる。type（運転日か運休日か）は API がダイヤから決める。
- 祝日の一覧を calendar_dates から読み戻し、平日ダイヤと土休日ダイヤでそろっていない日をそれと分かる形で返す。
- ダイヤそのもの（定期の改正・臨時の作成と編集・日付・差し替える列車）を書けるのは manager だけになる。運用番号と列車は editor も書ける。

## 4. しないこと

- 祝日を持つ新しいテーブルや、祝日の一覧の置き場を作らない（ユーザー指示「calendar_dates の役割は堅持すべき・GTFS だし」）。
- 平日ダイヤと土休日ダイヤを一緒に書く祝日専用の書き込みの口は作らない（2026-12-18 にユーザーが決めた。7.9）。
- 終夜運転・JR渋谷駅工事臨時ダイヤ（臨時の仕組みより前に作った、曜日がすべて false の定期）を臨時ダイヤに作り替えない（7.4）。
- 列車の写しはしない。列車は入力の画面で打ち直す（brief）。運用の写しも番号だけで、`trip_operation_lists` は写さない。
- 平日・土休日の組でない定期ダイヤ（土曜だけのダイヤなど）を作る口は作らない。2009 年からの改正 13 回はすべて平日と土休日の組だった（brief。手元の写しの `calendars` でも 13 組）。
- 過ぎた日にかかる改正（始まりの日が今日以前）は扱わない（8 章）。
- 臨時の `PATCH` の `operatingDates` は、この API の PR では消さない。client を新しい口に移して出したあとの別の PR で消す（7.11）。

## 5. 失敗とみなすこと

- 同じ日に、平日の形の定期ダイヤ（または土休日の形の定期ダイヤ）が 2 つ有効になる。`findOneBySpecificDate` は先に当たった 1 つを返し（`src/libs/calendar/infrastructure/queries/resolve-calendar-id-by-specific-date.ts:58-63`）、投稿は運用番号の重複で 500 になる（ADR-0026 決定 5）。
- 祝日の片側だけが入った日があるのに、祝日の一覧に出ない。
- editor が改正・日付・臨時ダイヤの作成と編集を書ける。
- 列車か目撃が付いた運用が消える。
- 改正や日付の書き込みで、臨時ダイヤの運転日がどの親も有効でない日になる。

## 6. 進め方の案

| 案 | 中身 | 判断 |
|---|---|---|
| **1** | 改正・運用・日付に専用の口を作り、検査とロックを API に置く（臨時ダイヤ ADR-0025・0027 と同じ作り） | 採る（ユーザーが決めた） |
| 2 | API には足さず、client が今の汎用の口（`POST /v3/calendar-dates` など）を何度も呼んで組み立てる | 採らない |
| 3 | 祝日を定期ダイヤの画面の中で、ダイヤごとの calendar_dates として見せる | 採らない |

案 2 を採らない理由は 3 つある。定期ダイヤを作る口と終わりの日を変える口は、そもそも API に無い（`POST /v3/calendars` は臨時だけを作る。ADR-0027 決定 1）。また、改正は 2 行の作成・2 行の終わりの日・約 200 行の運用・約 30 行の calendar_dates を一度に書くので、client から分けて呼ぶと途中で止まったときに半端な状態が残る。さらに、5 章の「2 つ重なる」は、書く側が前後の組を一緒に見ないと止められない。

案 3 を採らない理由は、祝日を確かめるには 2 つのダイヤを並べて見る必要があるからだ。書き込みは 7.9 のとおりダイヤごとに行うが、ダイヤごとの画面に分けると、平日ダイヤに運休日を入れて土休日ダイヤに運転日を入れ忘れた日を、どちらの画面でも見つけられない。祝日は 1 つの画面で 2 つのダイヤを並べて見せ、書き込みはそこから 2 つの口を呼ぶ（client の設計）。

## 7. 決めたこと

### 7.1 「定期の組」の見分け方

定期ダイヤ（種類が regular。`src/libs/calendar/domain/calendar-kind.ts:11-22`）を、曜日の形で 3 つに分ける。`RegularCalendar` に `dayPattern()` を足し、ここで決める。

| 形 | 曜日 | 例 |
|---|---|---|
| `weekday` | 月〜金が true、土日が false | 平日ダイヤ |
| `holiday` | 土日が true、月〜金が false | 土休日ダイヤ |
| `other` | それ以外 | 曜日がすべて false の終夜運転・JR渋谷駅工事臨時ダイヤ |

手元の写しで、平日ダイヤ 13 行と土休日ダイヤ 13 行はこの形に当てはまり、古い疑似臨時 4 行（`2019-2020終夜運転ダイヤ` と `20xx年xx月JR渋谷駅工事臨時ダイヤ` 3 行）は曜日がすべて false だった（2026-12-18 に `supabase_db_sotetsu-lab-v3-api` で `calendars` を読んで確かめた）。

「今の組」は、`weekday` と `holiday` のそれぞれで、`start_date` がいちばん新しい定期ダイヤとする。手元の写しでは、2 つとも `start_date` が 2026-03-14 で `end_date` が NULL だった。

### 7.2 口

どれも `CalendarV3Controller`（`src/libs/calendar/presentation/calendar.v3.controller.ts`）に置く。`/revisions` と `/holidays` は、`/active` と同じく `/:id` より前に書く（同 `:95-121`）。

| 口 | 権限 | 中身 |
|---|---|---|
| `GET /v3/calendars?kind=regular` | なし | 定期ダイヤの一覧（7.3） |
| `POST /v3/calendars/revisions` | manager | 改正を作る（7.5） |
| `PATCH /v3/calendars/revisions/:startDate` | manager | 改正の日を動かす（7.6） |
| `DELETE /v3/calendars/revisions/:startDate` | manager | 改正を取り消す（7.7） |
| `POST /v3/calendars/:id/operations` | editor・manager | 運用を足す。定期にも効くようにする（7.8） |
| `DELETE /v3/calendars/:id/operations` | editor・manager | 運用をまとめて消す（7.8）。新しく足す |
| `DELETE /v3/calendars/:id/operations/:operationId` | editor・manager | 運用を 1 つ消す。定期にも効くようにする |
| `POST /v3/calendars/:id/dates` | manager | 日付をまとめて足す（7.10）。新しく足す |
| `DELETE /v3/calendars/:id/dates` | manager | 日付をまとめて消す（7.10）。新しく足す |
| `GET /v3/calendars/holidays?from=&to=` | なし | 祝日の一覧（7.9） |
| `POST /v3/calendars`・`PATCH`・`DELETE /v3/calendars/:id`・`PUT …/replaced-trips` | manager（今は editor・manager） | 臨時ダイヤ。権限を変える（7.12） |
| `POST /v3/calendar-dates`・`DELETE /v3/calendar-dates/:id` | — | 消す（7.11）。`GET` は残す |

読み取りに `@RBAC` を付けないのは、今の読み取りの口にそろえた（ADR-0027 決定 1）。祝日も運用番号も公開している情報だ。

新しい 2 つの読み取り（`kind=regular` と `/holidays`）は `@CacheControl(CACHE_CONTROL.REALTIME)`（`no-store`）にする。ほかの読み取りの `MASTER` は `private, max-age=3600` で（`src/core/modules/cache-control/cache-control.constants.ts:7-11`）、書いた直後に読み直す管理の画面では、ブラウザに 1 時間残ると古い一覧が出る。

`/v3/calendars/revisions` と `/v3/calendars/holidays` という名前は、brief の例（`/v3/regular-timetables`・`/v3/holidays`）から変えた。ADR-0027 決定 1 が「集約の根はカレンダーなので、URL も根に合わせる」として臨時ダイヤ専用の URL を置かなかったので、それに合わせた。

`DELETE` に body を付ける口（運用と日付のまとめて消す）は、ユーザーが決めた形（2026-12-18）。CloudFront と Lambda を通って body が届くかは、まだ確かめていない（推測では届く）。手元の e2e に加えて、出したあとに本番でも 1 回確かめる（10 章）。

### 7.3 定期ダイヤの一覧

`GET /v3/calendars?kind=regular` は、定期ダイヤ（`calendar_parents` にも `calendar_special_settings` にも行が無いもの）をすべて、`start_date` の昇順・月曜が true のものを先に返す。並びは今の `findManyByServiceName` と同じにする（`src/libs/calendar/infrastructure/queries/calendar.query.ts:73-87`）。`CalendarFindManyQuery` の `kind` は今 `special` だけを受けるので（`src/libs/calendar/usecase/params/calendar-find-many.query.ts:5-7`）、`regular` を足す。`kind` なしの応答は変えない。

1 行の項目は、`CalendarDetailsDto` の項目に次を足したもの。

- `dayPattern`: `weekday`・`holiday`・`other`
- `operationCount`: その定期の `operations` の行数
- `tripCount`: その定期を `calendar_id` に持つ `trips` の行数
- `childCalendarIds`: その定期を親に持つ臨時・運休日つき（`calendar_parents`）

client はこれで、改正ごとの組・取り消せるか（7.7）・前のダイヤ（client の設計）を決める。

### 7.4 古い疑似臨時の扱い

曜日がすべて false の定期 4 行は、種類としては定期のまま残す。

- 一覧（7.3）には `dayPattern: other` として出す。改正の作成・移動・取り消しは `weekday` と `holiday` の 2 行だけを扱い、同じ日に始まる `other` の行には触らない（8 章）。期間はすべて終わっているので、改正で触る場面も無い。
- 日付の口（7.10）は `other` の行に 422 を返す。type を決める形が無いためだ（7.10）。手元の写しでは calendar_dates は 0 行か 2 行（type1、memo は「特別ダイヤ（specialCalendarDays 移行）」）で、書き換える用事は見込まない。
- 運用は 7.8 の口で editor も足し消しできる。目撃か列車が付いた運用は 422 で消せないので、記録は壊れない。

臨時ダイヤ（`calendar_special_settings` を持つもの）に作り替えない理由は、親の定期を決めて `calendar_parents` を足し、運転日を type1 にそろえる作業が要るのに、期間が終わっていて得るものが無いからだ。

### 7.5 改正を作る

`POST /v3/calendars/revisions`

```json
{ "startDate": "2027-03-13", "copyOperations": true, "copyHolidays": true }
```

応答は 201 で、作った 2 行と、終わりの日を入れた 2 行を返す。

```json
{
  "created": [ { "calendarId": "…", "calendarName": "平日ダイヤ", "dayPattern": "weekday", "startDate": "2027-03-13", "endDate": null, "operationCount": 105 }, { … } ],
  "ended": [ { "calendarId": "…", "calendarName": "平日ダイヤ", "endDate": "2027-03-12" }, { … } ],
  "copiedHolidayDates": ["2027-03-21", "2027-03-22", …]
}
```

中身は次のとおり。1 トランザクションで書く。

1. 今の組（7.1）を見つける。`weekday` と `holiday` のどちらかが無い、または 2 つ以上あるときは 422。
2. 検査（どれも 422）
   - `startDate` は今日（4 時区切り。`getBaseDate`）より後。
   - `startDate` は、今の組の 2 行の `start_date` より後。
   - 今の組の 2 行は、`end_date` が NULL。すでに終わりの日が入っているなら、先の改正がある（作り直しは 7.6・7.7 で行う）。
3. 新しい 2 行を作る。`service_id`・`calendar_name`・曜日は今の組の行から写し、`start_date` は `startDate`、`end_date` は NULL にする。名前は写すだけで、口で変えられるようにはしない（8 章）。
4. 今の組の 2 行の `end_date` を `startDate` の前日にする。
5. `copyOperations` が true なら、今の組の運用番号を、同じ形の新しい行へ同じ番号で作る（運用番号 100 も含めて全部）。`trip_operation_lists` は写さない。臨時の写し（`OperationCommand.copyFromParent`・`src/libs/operation/infrastructure/commands/operation.command.ts:189-200`）は列車への割り当てまで写すので使わず、`insertMany`（同 `:29-48`）で番号だけを入れる。
6. `copyHolidays` が true なら、今の組の 2 行の calendar_dates のうち、日付が `startDate` 以後のものを、同じ形の新しい行へ同じ `exception_type` と `memo` で写す。そろっていない日（7.9）も、そのまま写す。今の組の行は消さない（8 章）。

手元の写しで今の組の calendar_dates を読むと、37 日すべてが「土休日ダイヤ type1・平日ダイヤ type2・同じ memo」でそろっており、年末年始（12/30〜1/3 のうち祝日でない日）は memo「年末年始」で同じ形だった。`startDate` を 2027-03-13 にすると、2027-03-21〜2027-12-31 の 15 日が写る。

### 7.6 改正の日を動かす

`PATCH /v3/calendars/revisions/:startDate`（body `{ "startDate": "2027-03-20" }`）は、いちばん新しい改正の組の `start_date` と、その前の組の `end_date`（新しい `start_date` の前日）を一緒に動かす。応答は 200 で、7.5 と同じ形。

brief は「終わりの日の変更」と書いている。1 行の終わりの日だけを変えられるようにすると、前の組と次の組のあいだに、有効な定期の無い日か、2 つ重なる日ができる（5 章）。そこで、終わりの日は「改正の日を動かす」形でだけ変える（「ユーザーに聞くこと」2）。

- 動かせるのは、いちばん新しい改正（`end_date` が NULL の組）だけ。前と後の両方が今日より後でなければ 422。新しい `start_date` は、前の組の `start_date` より後でなければ 422。
- 前へ動かしたとき、新しく組の期間に入った日の祝日は、前の組の calendar_dates から写す（7.5 の 6 で前の組の行を消さないので、前の組に残っている）。
- 後ろへ動かしたとき、新しい組の calendar_dates のうち期間の外に出た行はそのまま残す。期間の外の行は有効かどうかに効かない（`src/libs/calendar/domain/calendar-rule.ts:50-61`）。祝日の一覧も期間の外の行を読まない（7.9）。

### 7.7 改正を取り消す

`DELETE /v3/calendars/revisions/:startDate`（204）は、いちばん新しい改正の組の 2 行を消し、前の組の `end_date` を NULL に戻す。

断る条件（どれも 422）は次のとおり。

- 取り消す 2 行のどちらかに列車がある（brief「列車が 1 本も無いときだけ」）。数え方は `CalendarRepository.countUsage`（`src/libs/calendar/infrastructure/repositories/calendar.repository.ts:228-237`）。
- 取り消す 2 行のどちらかを親に持つ臨時・運休日つきがある。`calendar_parents.parent_calendar_id` は RESTRICT なので（ADR-0024 決定 7）、残したまま消すと外部キー違反の 500 になる。先に 422 で断る。
- 取り消す行の運用に目撃がある。
- `startDate` が今日以前。

消す順は、運用（`operations.calendar_id` は ON DELETE NO ACTION なので先に消す。2026-12-18 に手元の DB の `pg_constraint` で確かめた）→ カレンダー（`CalendarRepository.delete` が calendar_dates とサブテーブルの行を先に消す。同 `:301-334`）→ 前の組の `end_date` を NULL にする。前の組の `end_date` を「改正前の値」でなく NULL に戻すのは、改正前の今の組は必ず `end_date` が NULL だからだ（7.5 の 2 で、NULL でなければ改正を作れない）。

### 7.8 運用の足し消し

今の `POST /v3/calendars/:id/operations` と `DELETE /v3/calendars/:id/operations/:operationId` は、臨時でないカレンダーに 422 を返す（`src/libs/calendar/usecase/special-timetable.v3.service.ts:311-322`）。これを定期にも効くようにする。運休日つきには、今までどおり 422 を返す。

足す: body は今と同じ `{ operationNumbers: string[] }`。上限を 50 個から 200 個に上げる（`src/libs/calendar/usecase/dtos/add-operations.dto.ts:13-20`）。平日ダイヤの 105 個を 1 回で足せるようにするためで、臨時にも同じ上限が効く。断る条件（422）は次のとおり。

- 同じ定期の中で運用番号が重なる（すでにある番号・送った中での重なり）。`operations` には `(calendar_id, operation_number)` の一意の制約が無い（`src/libs/operation/infrastructure/models/operation.model.ts:24-30`。手元の DB の索引でも確かめた）ので、この検査が唯一の守りになる。advisory lock の内側で数えるので、同時の書き込みでも重ならない。
- その定期を親に持つ追加（append）の臨時が、同じ番号の運用を持つ。ADR-0027 決定 3 が「追加の臨時の運用番号が親の定期の運用番号と同じなら断る」を臨時の側で決めたので、親の側から足すときも同じ組み合わせを断る。

消す: `DELETE /v3/calendars/:id/operations`（body `{ operationIds: string[] }`、1〜200 個、204）を足す。日付の口（7.10）と同じく、根の下のサブリソースに body 付きの DELETE で書く形にそろえた。1 つを消す今の口と同じ規則で、1 つでも消せない運用があれば、1 つも消さずに 422 を返す。

- 運用がそのカレンダーのものでないときは 404（今の 1 つを消す口と同じ。`special-timetable.v3.service.ts:233-240`）。
- `trip_operation_lists` か目撃が残っている運用は消せない（422）。brief は「列車が使っている運用番号は消せない」と書いているが、目撃の付いた運用も `operation_sightings` の外部キーで消せないので、今の `TimetablePolicy.removeOperation` と同じく両方で断る（`src/libs/calendar/domain/timetable-policy.domain.ts:686-699`）。
- 422 の本文には `message` しか入らない（`src/core/filters/usecase-error.filter.ts:25-28`）。そこで、消せない運用番号を `message` の文に入れる（例:「列車か目撃が残っている運用は削除できません: 71, 72K」）。

足した運用は、そのまま `GET /v3/operations/calendar/:calendarId` に出る。この口は共有キャッシュを通さず、毎回 `operations` を `calendar_id` で読む（`src/libs/operation/usecase/operation.v3.service.ts:50-63`、`src/libs/operation/infrastructure/queries/operation.query.ts:35-47`）。並び順は付けていない（同 `:40-44`）ので、client が番号順に並べる。応答は `CACHE_CONTROL.TIMETABLE`（`private, max-age=3600`。`src/libs/operation/presentation/operation.v3.controller.ts:61-62`）なので、ブラウザに 1 時間残る。client は運用を書いたあと `QueryInvalidator.invalidate('timetable')` を呼び、この取得に `cache: requestCache('timetable')` を付けているので（client `src/app/libs/calendar/usecase/calendar.service.ts:116-119`、`src/app/libs/operation/infrastructure/queries/operation.query.ts:77-89`）、書いた直後の取得はブラウザのキャッシュを使わない。2026-12-18 に api と client のコードを読んで確かめた。

### 7.9 祝日は 2 つのダイヤの日付として持ち、一覧で読み戻す

祝日は「平日ダイヤの運休日（type2）」と「土休日ダイヤの運転日（type1）」という 2 つの事実として、ダイヤごとに 7.10 の口で書く（2026-12-18 にユーザーが決めた）。2 つを一緒に書く口は作らない。そのため、2 つ目の書き込みが失敗すると、片側だけの日が残りうる。それを見つけるために、祝日の一覧で 2 つを突き合わせる。

`GET /v3/calendars/holidays?from=YYYY-MM-DD&to=YYYY-MM-DD`（両方必須。範囲は 3 年まで）は、次の手順で calendar_dates から祝日を読み戻す。

1. 定期のうち `dayPattern` が `weekday` か `holiday` の行を読み、その calendar_dates のうち `from`〜`to` に入り、かつその行の期間（`start_date`〜`end_date`）に入るものを集める。期間の外の行は、有効かどうかに効かないので読まない。
2. 日付ごとに、その日を期間に含む `weekday` の行と `holiday` の行を決め、2 つの calendar_dates の行を突き合わせる。

1 日の項目は次の形。

```json
{
  "date": "2027-03-22",
  "memo": "休日",
  "status": "aligned",
  "weekdayCalendarId": "…", "holidayCalendarId": "…",
  "weekdayRow": { "calendarDateId": "…", "exceptionType": 2, "memo": "休日" },
  "holidayRow": { "calendarDateId": "…", "exceptionType": 1, "memo": "休日" }
}
```

`status` は次の 5 つ。`aligned` 以外が「そろっていない日」になる。

| status | 意味 |
|---|---|
| `aligned` | 平日の行が type2、土休日の行が type1 |
| `weekday-only` | 平日の行だけがある |
| `holiday-only` | 土休日の行だけがある |
| `type-mismatch` | 両方あるが、どちらかの type が逆 |
| `no-pair` | その日を期間に含む `weekday` か `holiday` の行が無い |

`memo` は平日の行の memo、無ければ土休日の行の memo を返す。2 つが違うときも、そろっているかの判定には使わない。突き合わせは I/O を持たない関数にして calendar/domain に置き、spec で表の 5 通りを確かめる。

`type-mismatch` は、7.10 の口では作れない（type は API がダイヤで決める）。手で入れた古いデータにありうるので、一覧では出す。直すときは、逆の側の日付を消してから足し直す。

日曜の祝日（例: 2026-05-03）も、seed は平日ダイヤに type2、土休日ダイヤに type1 を入れている（`src/libs/calendar/infrastructure/seeds/build-holiday-calendar-date-rows.ts:57-84`。手元の写しでも同じ）。曜日が合わない日の type2・type1 は有効かどうかを変えないが、一覧では `aligned` として出し、7.10 の口も曜日を見ずに同じ type で入れる。曜日で分けると、読み戻しの規則が 2 通りになるためだ。

### 7.10 日付の口（`/v3/calendars/:id/dates`）

日付は、カレンダーのサブリソースとしてまとめて足し・まとめて消す（2026-12-18 にユーザーが決めた）。定期にも臨時にも効き、運休日つきには 422 を返す。

`POST /v3/calendars/:id/dates`（201）

```json
{ "dates": [ { "date": "2028-01-10", "memo": "成人の日" }, { "date": "2028-02-11", "memo": "建国記念の日" } ] }
```

`DELETE /v3/calendars/:id/dates`（204）

```json
{ "dates": ["2028-01-10", "2028-02-11"] }
```

`dates` は 1〜400 個（臨時の運転日を半年分まとめて入れても足りる数）。`memo` は省ける。POST の応答は、そのカレンダーの、書いた日の calendar_dates の行（`CalendarDateDetailsDto` の形）。

type は API がダイヤで決める。

| ダイヤ | 足す日の type | 意味 |
|---|---|---|
| 定期の `weekday` | 2 | 運休日（祝日など） |
| 定期の `holiday` | 1 | 運転日（祝日など） |
| 臨時 | 1 | 運転日 |
| 定期の `other`・運休日つき | — | 422 |

`RegularCalendar` に「足す日の type」を返すメソッドを足し（7.13）、`dayPattern()` から決める。

断る条件（どれも 422。1 つでも当たれば何も書かない）:

- 同じ日が `dates` の中で重なる。
- POST で、その日の行がすでにある（type を問わない）。DELETE で、その日の行が無い。どちらも、当たった日付を `message` の文に入れる。
- 定期で、日付がそのカレンダーの期間（`start_date`〜`end_date`）の外にある。期間の外の行は効かない（`calendar-rule.ts:50-61`）ので、入れても意味が無い。
- 臨時で、日付がどの親の定期も有効でない日（今の `validate`。`timetable-policy.domain.ts:176-204`）。
- 書いた結果、子の臨時の運転日が、どの親も有効でない日になる（定期の `weekday` に運休日を足して、その定期だけを親にした臨時の運転日を無効にする場合など。同じく `validate`）。
- 臨時で、運転日を足したことで、同じ日に置き換えの臨時が 2 つになる・追加どうしで運用番号が重なる・追加と置き換えで運用番号が重なる（今の `validate` と `assertNoCrossModeClash`。同 `:206-286`）。

中は `TimetablePolicy` を通し、最後に `finalize`（同 `:288-415`）を通す。

- 定期は `RegularCalendar.replaceRows`（`src/libs/calendar/domain/calendar.domain.ts:94-103`）で行を差し替える。今の `CalendarDateV3Service.create` が `TimetablePolicy.replaceRegularRows` でしていることと同じで（`src/libs/calendar/usecase/calendar-date.v3.service.ts:97-104`）、子の運休日つきの calendar_dates も作り直される。
- 臨時は `SpecialCalendar.update({ operatingDates })`（`calendar.domain.ts:253-294`）で運転日を差し替える。今の `TimetablePolicy.updateSpecial` の運転日の扱いと同じで（`timetable-policy.domain.ts:505-516`）、結んだ運休日つきの type2 も同じトランザクションで直る（臨時の設計 2.1）。

`memo` はドメインの `CalendarDateRow` に無い（`calendar-rule.ts:15-20`）ので、今の `CalendarDateV3Service.create` と同じく、保存のあとに `CalendarDateCommand.setMemo` で書く（`calendar-date.v3.service.ts:113-119`）。

### 7.11 `/v3/calendar-dates` の書き込みの口を消し、臨時の `operatingDates` はあとで消す

`POST /v3/calendar-dates` と `DELETE /v3/calendar-dates/:id`（`src/libs/calendar/presentation/calendar-date.v3.controller.ts:51-66`）は消す（2026-12-18 にユーザーが決めた）。定期の日付は 7.10 の口で書く。`GET /v3/calendar-dates`（同 `:32-49`）は残す。client はこの書き込みの口を呼んでいない（client の `src/app/libs/calendar/infrastructure/queries/calendar-date.query.ts` は GET だけ。2026-12-18 に確かめた）ので、消しても画面は変わらない。

これは ADR-0025 決定 6 の「`POST /v3/calendar-dates` と `DELETE /v3/calendar-dates/:id` は、臨時と運休日つきには 422 を返す。定期には `TimetablePolicy` を通す」を置き換える（9 章）。

brief は「`POST/DELETE /calendar-dates` は書く先のダイヤの種類で分ける。定期へは manager だけ、臨時へは editor も」とした。しかし今のコードでは、この口は定期にしか書けず、臨時・運休日つきには 422 を返していた（`calendar-date.v3.service.ts:180-199`）。臨時の運転日は `PATCH /v3/calendars/:id` の `operatingDates` で書いていた（`calendar.v3.controller.ts:131-138`）。口を 7.10 の 1 つにまとめたので、種類で分ける必要は無くなった。

臨時の `PATCH /v3/calendars/:id` の `operatingDates`（`src/libs/calendar/usecase/dtos/update-special-timetable.dto.ts`）は、この API の PR では残す。client の臨時ダイヤの画面を 7.10 の口に移して出したあと、別の PR で消す（2026-12-18 にユーザーが決めた）。先に消すと、出し替えの間に古い client から送られた `operatingDates` が ValidationPipe の whitelist で黙って落ち、運転日が変わらないまま 200 が返る。`POST /v3/calendars`（臨時の作成）の `operatingDates` は残す（8 章）。

### 7.12 権限を「ダイヤは manager・運用と列車は editor も」に分ける

2026-12-18 にユーザーが決めた。

| 書き込み | 権限 |
|---|---|
| 改正（作成・移動・取り消し） | manager |
| 日付（7.10） | manager |
| 臨時ダイヤの作成・編集・削除（`POST /v3/calendars`・`PATCH`・`DELETE /v3/calendars/:id`） | manager（今は editor・manager。`calendar.v3.controller.ts:123-145`） |
| 臨時ダイヤの差し替える列車（`PUT /v3/calendars/:id/replaced-trips`） | manager（今は editor・manager。同 `:147-158`） |
| 運用番号の足し消し（定期・臨時）と、親の運用を写す（`copy-from-parent`） | editor・manager（今のまま。同 `:160-192`） |
| 列車の入力 | editor・manager（今のまま） |

`copy-from-parent` は運用番号を作る口なので、運用番号の足し消しと同じ側に置いた（8 章）。

### 7.13 ドメインの規則の置き場所

`RegularCalendar`（`src/libs/calendar/domain/calendar.domain.ts:61-104`）に足すもの:

- `dayPattern()`（7.1）
- `addedDateExceptionType()`: `weekday` なら 2、`holiday` なら 1、`other` なら `UseCaseError`（7.10）
- `changeStartDate(date)`・`changeEndDate(date | null)`。`start_date` より前の `end_date` は `UseCaseError`。今は rule を変えるメソッドが無い。
- `static create` はそのまま使う（`rule` と `rows` を受ける。同 `:68-77`）。

`TimetablePolicy`（`src/libs/calendar/domain/timetable-policy.domain.ts`）に足す static メソッド:

| メソッド | 中身 |
|---|---|
| `createRevision(snapshot, { startDate, today, copyOperations, copyHolidays })` | 7.5 の 1〜6 を決め、`saved` に新しい 2 行と終わりの日を入れた 2 行、`operationsToCreate` に写す運用番号を入れて返す |
| `moveRevision(snapshot, { from, to, today })` | 7.6 |
| `cancelRevision(snapshot, { startDate, today, usage })` | 7.7。`deleted` に 2 行を入れる |
| `addDates(snapshot, calendarId, dates)`・`removeDates(snapshot, calendarId, dates)` | 7.10。定期と臨時で中を分ける。今の `replaceRegularRows`（同 `:598-606`）は `addDates`・`removeDates` に置き換えて消す |
| `addRegularOperations`・`removeRegularOperations` | 7.8 |

どれも最後に `finalize` を通す。`finalize` は `validate`（臨時の運転日・置き換えの重なり・追加どうしの番号の重なり。同 `:169-246`）を走らせ、関わる運休日つきを親から作り直し、失効の対象（`touchedCalendarIds`）を集める。

「同じ形の定期の期間が重ならない」検査は、`createRevision` と `moveRevision` にだけ置き、`validate` には入れない。ADR-0027 決定 4 と同じく、すでにある古いデータのせいで無関係な書き込みが止まらないようにするためだ。

### 7.14 トランザクションとロック

どの書き込みも `SpecialTimetableV3Service` と同じ順にする（ADR-0025 決定 3）。

1. `lockTimetableWrites`（`src/libs/calendar/usecase/timetable-write-lock.ts:9-15`）。臨時ダイヤ・改正・日付・運用の書き込みを 1 本ずつにする。
2. 関わる定期を `TimetableSnapshotLoader.load` で FOR UPDATE し、子とその日の臨時を読む（`src/libs/calendar/usecase/timetable-snapshot.loader.ts:25-130`）。改正は今の組の 2 行（取り消し・日の移動は前後の 4 行）、定期の日付と運用はその定期 1 行、臨時の日付と運用はその臨時の親を渡す。`dates` には、写す祝日の日付・動かす範囲の日付・書く日付を渡す。
3. 運用を消すときは、スナップショットのあとで運用の行を FOR UPDATE し、使用数を数える（ADR-0027 決定 5。数えたあとの目撃の投稿で外部キー違反にならないように）。
4. `TimetablePolicy` で検査して変更を作る。
5. `persistTimetableChanges`（`src/libs/calendar/usecase/persist-timetable-changes.ts:19-36`）で保存し、運用の作成・削除と、calendar_dates の `memo` の書き込みを続ける。
6. コミットのあとに、CDN と共有キャッシュを捨て、socket に `{ type: 'timetable' }` を送る。

service は、改正と日付を `RegularTimetableV3Service`（新しく `calendar/usecase/` に置く）か、今の `SpecialTimetableV3Service` を広げたものに持たせる。日付と運用の口は、定期と臨時のどちらかをロックのあとで読み分けて、`TimetablePolicy` の該当するメソッドへ渡す。どのクラスで読み分けるかは作る人に任せる（11 章）。`CalendarDateV3Service` は書き込みのメソッドが無くなり、`findMany` だけが残る。

### 7.15 定期を親に持つ臨時・運休日つきは、改正でどうなるか

改正（7.5）と日の移動（7.6）は、今の組の `end_date`（と次の組の `start_date`）を変える。今のコードの規則から、子は次のようになる。

- **臨時ダイヤ**: `validate` は、臨時の運転日が「どれかの親が有効な日」であることを確かめる（`timetable-policy.domain.ts:176-204`）。親の定期の `end_date` を早めると、それより後の運転日はどの親も有効でなくなるので、改正は 422（「どの親の定期も有効でない日は運転日にできません」）で断られる。改正をまたぐ臨時（例: 2027-03-19 から走る花博の臨時を、今の組だけを親にして先に作った場合）があると、改正を作れない。設計は、先に改正を作り、改正後の定期を親にして臨時を作る順とし、改正をまたぐ臨時は 422 のままにする（「ユーザーに聞くこと」1）。臨時の設計 2.2 も「3/13 改正の定期ダイヤを先に入力してから、臨時ダイヤを作る」としている。
- 臨時の期間（`start_date`・`end_date`）は、親を渡して更新したときにだけ親から計算し直される（`calendar.domain.ts:266-281`）。親の終わりの日を変えても、臨時の期間は古いままになる。改正と日の移動では、子の臨時の期間を親から計算し直す（`SpecialCalendar.update` に今の親を渡す）。ADR-0025 が「SQL で変えた定期ダイヤの期間を臨時の期間へ反映することは追わない」と残した穴を、API の口が増える今回で塞ぐ。
- **運休日つきダイヤ**: `finalize` が親の rule を写して作り直す（`timetable-policy.domain.ts:353-362`、`calendar.domain.ts:318-331`）。親の `end_date` を変えると、運休日つきの `end_date` も同じになる。列車が 0 本のものは消える（今の規則のまま）。
- **日付の書き込み**: 平日ダイヤに運休日を足すと、平日ダイヤだけを親にした臨時がその日に運転日を持っていれば、`validate` が 422 で断る。平日と土休日の両方を親にした臨時は、平日ダイヤの運休日と土休日ダイヤの運転日の両方が入れば、その日に土休日ダイヤが有効になる。ただし 2 つは別の書き込みなので、平日ダイヤ側を先に書くと、その時点では土休日ダイヤが有効でなく 422 になる。祝日を足すときは、土休日ダイヤの運転日を先に、平日ダイヤの運休日をあとに書く（client の設計）。消すときは逆に、平日ダイヤの運休日を先に消す。この順だと、2 つの書き込みのあいだは、その日に平日ダイヤと土休日ダイヤの両方が有効になる。その日の投稿は、2 つのダイヤに同じ運用番号があれば 500 になりうる（ADR-0026 決定 5）。あいだは数秒で、2 つ目が失敗したときは祝日の一覧に `holiday-only` として出る。逆の順にすると、両親の臨時が 422 になるうえ、あいだの日は有効な定期が 1 つも無くなる。

### 7.16 捨てるキャッシュ

CDN と共有キャッシュは同じタグで捨てる（CLAUDE.md「CDN の失効」「共有キャッシュ」）。どれも `calendarCacheTags(changes.touchedCalendarIds)`（`src/core/modules/cdn-invalidation/cache-tags.ts:18-28`）を基本にする。

| 書き込み | 捨てるタグ |
|---|---|
| 改正を作る・日を動かす・取り消す | 前後の組の 4 行（取り消しは消した 2 行も）と、その子の `calendar:<id>` |
| 日付を足す・消す | そのカレンダーと、親（臨時なら）・子・結んだ運休日つきの `calendar:<id>`。過ぎた日があれば、その日ごとに `sighting-date:<日付>`（`pastDateCacheTags`。同 `:54-66`） |
| 運用を足す・消す | そのカレンダーと、親・子の `calendar:<id>` |

改正で新しい組が有効になる日のページは、その日に有効だった今の組の `calendar:<id>` が付いているので、今の組のタグで捨てられる（ADR-0025 決定 7）。祝日も、平日に祝日を足すと、その日のページに付いている平日ダイヤのタグで捨てられる。ADR-0025 決定 7 の「有効でなかった定期に type1 を足した日のページは捨てられない」という穴は、祝日では起きない。土休日ダイヤに運転日を足したあと、同じ日の平日ダイヤに運休日を足すので、2 つ目の書き込みで平日ダイヤのタグが捨てられる。運用の共有キャッシュ（`operation-current-positions`・`calendar-children` など）も `calendar:<id>` のタグを持つので、同じ失効で外れる。

過ぎた日をまとめて足し消しすると、`sighting-date:<日付>` のタグが日の数だけ増える。CloudFront の失効にタグの数の上限があるかは確かめていない（臨時の設計 3.1 も同じ点を残している）。作る人が `CdnInvalidation` の作りを見て確かめる（11 章）。

### 7.17 migration

要らない。表も列も索引も足さない。7.8 の一意の制約を DB に足す案もあるが、advisory lock の内側の検査で足りており、本番の `operations` に重なりが無いことを確かめる手間に見合わない（手元の写しでは重なり 0 件だった）。

## 8. 設計者の判断

- 定期ダイヤの一覧（client の `/admin/regular-timetable`）は editor にも見せる。editor が書ける運用の画面へ行く道を一覧から作るため。manager だけの操作のボタンは manager にだけ出す。
- 改正で、新しい行の名前は今の組の行から写すだけで、変える口は作らない。名前は毎回同じだったため（brief）。
- 改正の作成・移動・取り消しが扱うのは `weekday` と `holiday` の 2 行だけで、同じ日に始まる `other` の行には触らない。`other` は臨時の仕組みより前の古い行で、組の一部ではないため。
- 祝日を「そろえる」（片側だけの日に、もう片側を足す）ときは、残っている側の memo を写す。祝日の名前は 2 つのダイヤで同じだったため（手元の写しの 37 日すべて）。
- 口を `/v3/calendars` の下に置いた。ADR-0027 決定 1 の「URL を集約の根に合わせる」に従うため。
- 改正の識別子を `:startDate` にした。改正は「この日から」の 1 つの事実で、2 行の id のどちらかで呼ぶより間違えにくいため。
- 改正の始まりの日は今日より後に限った。過ぎた日を新しい組に移すと、その日の列車が無くなり、過去の運用情報が壊れるため。
- 祝日の写しは `startDate` の当日を含めた。改正の日が祝日でも漏れないようにするため。
- 改正のあとも、前の組の `startDate` 以後の calendar_dates を消さない。期間の外の行は効かず、取り消しや日の移動のときに写し直せるため。
- 運用番号 100 も写す。ADR-0027 決定 6 と同じく、親の運用をそのまま写す形にそろえるため。
- 取り消しで前の組の `end_date` を NULL に戻す。改正の前の今の組は必ず NULL だったため（7.7）。
- 祝日の一覧は `from`・`to` を必須にした。2009 年からの全部を毎回返さないため。
- 新しい読み取りを `no-store` にした。管理の画面は書いた直後に読み直すため（7.2）。
- 運用と日付をまとめて足し消しする口は、1 つでも断る条件に当たれば何も書かない。半分だけ書けると、画面で何が残ったかを確かめ直すことになるため。
- 日付の POST で、すでに行がある日は 422 にした（黙って飛ばさない）。type を API が決めるので、逆の type の行があるときに飛ばすと、そろっていない日が見えなくなるため。
- 臨時の作成（`POST /v3/calendars`）の `operatingDates` は残す。作ると同時に運転日を入れるほうが、1 トランザクションで済むため。
- `copy-from-parent` は editor も呼べるままにする。運用番号を作る口なので、ユーザーが editor にも開いた「運用番号の足し消し」の側に入れた。

## 9. 書く ADR

実装のときに api の `docs/adr/` に書く。

- ADR-0028（仮題「ダイヤの日付と改正を /v3/calendars の下の口で書く」）: 7.2 の口、改正を `:startDate` で扱うこと、日付をサブリソース `/v3/calendars/:id/dates` でまとめて書き type を API がダイヤで決めること（7.10）、祝日を 2 つのダイヤの日付として持ち一覧で読み戻すこと（7.9）、`/v3/calendar-dates` の書き込みの口を消したこと（7.11）、権限を「ダイヤは manager・運用と列車は editor も」に分けたこと（7.12）、子の臨時の期間を計算し直すこと（7.15）、migration が無いこと。
  - ADR-0025 決定 6 の `/calendar-dates` の段を、この ADR で置き換えたと 1 行足す。同「結果」の「SQL で変えた定期ダイヤの期間を追わない」と、ADR-0027 決定 1 の書き込みの口の権限（`@RBAC(EDITOR, MANAGER)`）にも、変えたことを 1 行ずつ足す。
- 臨時の `PATCH` から `operatingDates` を外す別の PR では、ADR-0028 に「外した」と 1 行足す（新しい ADR は要らない）。

## 10. 確かめ方

- `TimetablePolicy` の spec: 改正の検査（始まりの日・今の組の形・`end_date`・期間の重なり）、写す運用と祝日、改正をまたぐ臨時で 422、子の運休日つきの `end_date`、子の臨時の期間の計算し直し、日の移動の前後の祝日の写し、取り消しの断る条件、`other` の行に触らないこと。
- 日付の spec: ダイヤごとの type（`weekday` は 2・`holiday` と臨時は 1・`other` と運休日つきは 422）、重なり・すでにある日・無い日・期間の外で 422、まとめて足して 1 つ当たれば何も書かないこと、臨時の運転日を外すと結んだ運休日つきの type2 からも外れること、平日ダイヤに運休日を先に足すと両親の臨時が 422 になり土休日ダイヤを先にすると通ること。
- 運用の spec: 重なりと追加の臨時との重なり、まとめて消すときの全か無か、足した運用が `GET /v3/operations/calendar/:calendarId` に出ること。
- 祝日の突き合わせ関数の spec: 7.9 の表の 5 通りと、期間の外の行を読まないこと。
- controller の spec: 各口の RBAC（editor は改正・日付・臨時の作成と編集と削除と差し替える列車で 403、運用は通る）、`/revisions` と `/holidays` が `/:id` に取られないこと、`/v3/calendar-dates` の POST・DELETE が無いこと。
- e2e（`test/`、手元の DB でロールバックするトランザクションの中）: 本番の写しの今の組で 2027-03-13 の改正を作り、運用が 105 と 94、祝日が 15 日ずつ写り、前の組の `end_date` が 2027-03-12 になること。2027-03-12 と 2027-03-13 で `GET /v3/calendars/active` が平日・土休日のどちらか 1 つずつだけを返すこと。取り消すと元に戻ること。
- 出したあと、本番で body 付きの `DELETE`（運用か日付）を 1 回呼び、CloudFront と Lambda を通って body が届くことを確かめる（7.2）。
- 本番に出したあと、M24（バックアップから戻す練習）を済ませてから、2027-03-13 の改正を管理の画面で作る（臨時の設計 4 章 1 と同じ前提）。

## 11. 作る人に任せること

- 日付と運用の口で定期と臨時を読み分けるクラスの置き方（`SpecialTimetableV3Service` を広げるか、新しい service を分けるか）。
- `kind=regular` の件数を 1 本の SQL で数えるか、分けるか。
- 改正の応答で、作った行の詳細をどこまで返すか（client が一覧を読み直すなら最小でよい）。
- 過ぎた日を多くまとめて書いたときの `sighting-date` のタグの数と、`CdnInvalidation` の上限（7.16）。
- PR を API の中で分けるか。分けるなら着手前にユーザーに聞く。

## 12. ユーザーに聞くこと

1. 花博の臨時ダイヤと 2027-03-13 の改正は、どちらを先に入れるか。設計は「先に改正を作り、改正後の定期を親にして臨時を作る」順とし、今の組を親にして改正の日より後に運転日を持つ臨時があるときは、改正を 422 で断る（今の `validate` のまま。7.15）。改正より先に臨時を作りたいなら、改正を作るときにその臨時の親へ新しい組の行を自動で足す仕組みが要る。
（2026-12-18 に答えが出た: 終わりの日は、改正の日を動かす形（7.6）でだけ変える。1 行の終わりの日だけを変える口は作らない。）

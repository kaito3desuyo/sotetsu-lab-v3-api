# ADR-0028: ダイヤの日付と改正を /v3/calendars の下の口で書く

- **日時**: 2026-12-19
- **Agent**: Claude Opus 5.5（実装は Claude Sonnet 5.5）
- **ステータス**: 採用済み
- **ブランチ**: feat/admin-regular-timetable
- **設計**: docs/superpowers/specs/2026-12-18-regular-timetables-design.md、docs/superpowers/plans/2026-12-18-regular-timetables.md
- **関連**: ADR-0025（運休日つきと失効。決定 6 の `/calendar-dates` の段を置き換える）、ADR-0027（運用の口と権限。決定 1 の権限を一部変える）
- **注記**: 決定 1・4・10 の一部（日付と運用のまとめて足す・消す口）は ADR-0029 で置き換えた。

---

## 背景

- 定期ダイヤの改正（次は 2027-03-13）、定期ダイヤの運用、祝日は、API から書けなかった。SQL で書いていた。
- 祝日は「平日ダイヤの運休日（type 2）」と「土休日ダイヤの運転日（type 1）」の組で持つ。2 つを書き違えると、片側だけの日が残る。
- client の管理画面（`/admin`）から書くため、2026-12-18 にユーザーが口の形と権限を決めた。

## 決定

1. **口は `/v3/calendars` の下に置く。** ADR-0027 決定 1 と同じく、URL を集約ルートに合わせる。口は `CalendarV3Controller` に置く。`/revisions` と `/holidays` は `/:id` より前に書く。
    - 読み取り（`@RBAC` なし、どちらも `Cache-Control: no-store`）
        - `GET /v3/calendars?kind=regular` は定期ダイヤの一覧を返す。項目は `CalendarDetailsDto` に `dayPattern`・`operationCount`・`tripCount`・`childCalendarIds` を足したもの。`kind` なしの応答は変えない。
        - `GET /v3/calendars/holidays?from=&to=` は祝日の一覧を返す。`from` と `to` は必須で、両端を含めて 1096 日までとする。
    - 改正（manager）
        - `POST /v3/calendars/revisions`、`PATCH /v3/calendars/revisions/:startDate`、`DELETE /v3/calendars/revisions/:startDate`。
    - 日付（manager）
        - `POST /v3/calendars/:id/dates`、`DELETE /v3/calendars/:id/dates`。
    - 運用（editor・manager）
        - `POST /v3/calendars/:id/operations` と `DELETE /v3/calendars/:id/operations/:operationId` は、定期ダイヤにも使えるようにした。
        - `DELETE /v3/calendars/:id/operations`（body `{ operationIds }`）は新しく足した。
    - `DELETE` に body を付ける口は、ユーザーが決めた形である。CloudFront と Lambda を通って body が届くかは、本番に出したあとに 1 回確かめる。届かなければ client を出す前に口の形を考え直す。
2. **改正は `:startDate` で扱う。** 改正は「この日から」という 1 つの事実なので、2 行の id のどちらかで呼ぶより間違えにくい。
    - 扱うのは `weekday` と `holiday` の 2 行だけである。同じ日に始まる `other` の行には触らない。
    - 作る（`POST`）: 今の組（`weekday` と `holiday` のそれぞれで `start_date` がいちばん新しい定期）から、新しい 2 行を作り、今の組の `end_date` を `startDate` の前日にする。`copyOperations` が true なら運用番号を同じ番号で写す（100 も含む。`trip_operation_lists` は写さない）。`copyHolidays` が true なら、`startDate` 以後の日付を同じ type と memo で写す。
    - 動かす（`PATCH`）: いちばん新しい改正の `start_date` と、前の組の `end_date` を一緒に動かす。1 行の終わりの日だけを変える口は作らない。前の組との間に、有効な定期が無い日や 2 つ重なる日ができるためである（2026-12-18 にユーザーが決めた）。前へ動かすときは、前の組の動かした分の日付を新しい組へ写す。後ろへ動かすときは、新しい組の動かした分の日付のうち前の組に無いものを、前の組へ写す。どちらも memo を写す。写さないと、改正のあとに足した祝日が期間の外に残り、その日は平日の扱いに戻る。
    - 取り消す（`DELETE`）: いちばん新しい改正の 2 行を消し、前の組の `end_date` を NULL に戻す。
    - 始まりの日は今日（4 時区切り）より後に限る。過ぎた日を新しい組へ移すと、その日の列車が無くなり、過去の運用情報が壊れるためである。
    - 取り消しは、次のどれかなら 422 で断る。列車がある。親に持つ臨時か運休日つきがある。運用に目撃か `trip_operation_lists` が残っている。`startDate` が今日以前である。
3. **moveRevision は、動かす幅が 366 日を超えると 422 にする。** 読む日付の数は動かす幅で決まり、上限が無いと `IN` の件数が増えすぎる。トランザクションを開く前に断る。1 年を超えて動かしたいときは、取り消して作り直す。
4. **日付はサブリソースでまとめて書き、type は API がダイヤで決める。**
    - type は、定期の `weekday` が 2、定期の `holiday` が 1、臨時が 1 とする。定期の `other` と運休日つきは 422 とする。
    - 1 回に 1〜400 個まで受ける。1 つでも断る条件に当たれば、何も書かない。断る条件は、同じ日の重なり、POST で行がすでにある日、DELETE で行が無い日、定期の期間の外の日付、`TimetablePolicy` の検査（臨時の運転日がどの親も有効でない日になる、置き換えや運用番号の重なり）とする。
    - `memo` は保存のあとに書く。Lambda は 3 秒で打ち切られるので、同じ memo の日をまとめて、値ごとに 1 本の UPDATE にする。
    - 臨時の運転日をすべて外す `DELETE …/dates` は 422 にする。臨時の作成と `PATCH` が運転日を 1 つ以上と決めているので、それにそろえる。「臨時ダイヤを消してください」と文で案内する。
    - `removeDates` は、期間の外の行も外せる。期間の検査は `addDates` だけに置く。改正の日を後ろへ動かすと、期間の外に行が残る。期間の外の行は、その日にダイヤが有効かどうかの判定には使われないが、消して片付けられるようにした。
5. **祝日は 2 つのダイヤの日付として持ち、一覧で読み戻す。** 祝日専用のテーブルも、2 つを一緒に書く口も作らない（2026-12-18 にユーザーが決めた）。
    - 2 つ目の書き込みが失敗すると、片側だけの日が残りうる。見つけるために、一覧で平日ダイヤと土休日ダイヤの行を突き合わせる。
    - `status` は `aligned`・`weekday-only`・`holiday-only`・`type-mismatch`・`no-pair` の 5 つとする。突き合わせは I/O を持たない関数で、calendar/domain に置く。
    - 期間の外の行は読まない。同じ日を期間に含む同じ形の定期が 2 つあれば、`start_date` の新しいほうを使う。
    - 書く順は、足すときは土休日ダイヤを先に、平日ダイヤをあとにする。消すときは平日ダイヤを先にする。逆にすると、両方を親に持つ臨時が 422 になり、あいだの日は有効な定期が無くなる。
6. **`POST /v3/calendar-dates` と `DELETE /v3/calendar-dates/:id` は消した。** `GET /v3/calendar-dates` は残す。client はこの書き込みの口を呼んでいない。定期の日付は決定 4 の口で書く。これで ADR-0025 決定 6 の「`/calendar-dates` の書き込みは、臨時と運休日つきには 422、定期には `TimetablePolicy` を通す」は置き換わった。
    - 臨時の `PATCH /v3/calendars/:id` の `operatingDates` は、この PR では残した。client の臨時ダイヤの画面を決定 4 の口に移して出したあと、別の PR で外す。先に外すと、出し替えの間に古い client が送った `operatingDates` が ValidationPipe の whitelist でエラーにならずに捨てられ、運転日が変わらないまま 200 が返るためである。外したときは、この ADR に 1 行足す。
7. **権限は「ダイヤは manager、運用と列車は editor も」に分ける。** 2026-12-18 にユーザーが決めた。
    - manager だけ: 改正、日付、臨時ダイヤの作成・編集・削除（`POST /v3/calendars`・`PATCH`・`DELETE /v3/calendars/:id`）、差し替える列車（`PUT …/replaced-trips`）。差し替える列車は、2026-12-25 に editor にも開けた（ADR-0034）。
    - editor も可: 運用番号の足し消し、親の運用を写す `copy-from-parent`、列車の入力。
8. **改正の作成・移動・取り消しのとき、子の臨時の期間を親から計算し直す。** 臨時の期間は、親を渡して更新したときにだけ計算し直される。そのため、親の終わりの日を変えても臨時の期間は古いままだった。改正の 3 つの口で、今の親を渡して計算し直す。ADR-0025 では、定期ダイヤの期間を SQL で変えても、臨時の期間は追って変わらなかった。改正の口では追って変わるようにした。
    - 改正をまたぐ臨時があると、改正は 422 で断られる。先に改正を作り、改正後の定期を親にして臨時を作る順にする。親を自動で足す仕組みは作らない（2026-12-18 にユーザーが決めた）。
9. **`kind=regular` の `Cache-Control` は `res.locals` で上書きする。** `GET /v3/calendars` は 1 つの handler で、`@CacheControl` は handler ごとに 1 つの値しか持てない。interceptor が `res.locals.cacheControl` に入った値を、メタデータより優先して書く。`findMany` は `kind=regular` のときだけ `no-store` を入れる。`kind` なしと `kind=special` は今までの `private, max-age=3600` のままである。`res.locals` は onHeaders のコールバックの中で読む。interceptor は handler より前に動くので、その時点ではまだ値が入っていないためである。
10. **運用のまとめ消しは `removeOperations` に一本化した。** 定期にも臨時にも使い、1 つを消す口も `operationIds` が 1 つの `removeOperations` を呼ぶ。1 つでも消せない運用があれば、1 つも消さずに 422 を返す。文は「列車か目撃が残っている運用は削除できません: <番号>」に変わる。
11. **CDN の失効は分けて送らない。** 過ぎた日をまとめて足し消しすると、`sighting-date:<日付>` のタグが日の数だけ増える。CloudFront の上限は、1 秒あたり 150 のパスまたはタグである（https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/cloudfront-limits.html。2026-12-19 に確かめた）。1 回の失効に渡せる数の上限は、ここには無い。祝日を足すのはほぼ先の日で、過ぎた日のタグが 150 を超えることはまれである。分けて送っても毎秒のレートは同じなので、分ける利点は無い。失効に失敗したときは、CLI で手で捨てる。
12. **migration は無い。** 表も列も索引も足さない。`operations` の `(calendar_id, operation_number)` に一意の制約を足す案もあったが、advisory lock の内側の検査で足りるので足さなかった。

## 結果

- 改正の口で定期ダイヤの期間を変えると、臨時の期間も追って変わるようになった。SQL で直接変えたときは、今までどおり追わない。
- 手元の DB で、改正を作る時間を測った。運用 199 本と祝日 15 日×2 を写して 77〜78ms だった（3 回。同じホストの DB）。Lambda の 3 秒には大きな余裕がある。本番は往復が増える。
- 祝日を足す・消すときの 2 つの書き込みの間は、その日に平日ダイヤと土休日ダイヤの両方が有効になる。その日の投稿は、2 つのダイヤに同じ運用番号があれば 500 になりうる（ADR-0026 決定 5）。あいだは数秒で、2 つ目が失敗したときは祝日の一覧に `holiday-only` か `weekday-only` として出る。
- 臨時ダイヤの作成・編集・削除・差し替える列車が manager だけになった。今の client の臨時ダイヤの画面を editor が開くと、保存が 403 になる。client の側で editor にはボタンを出さない。
- `type-mismatch` の日は、決定 4 の口では作れない。手で入れた古いデータにだけありうる。直すときは、逆の側の日付を消してから足し直す。

## 出すときの注意

- 本番に出したあと、body 付きの `DELETE`（`DELETE /v3/calendars/:id/dates` か `…/operations`）を 1 回呼び、CloudFront と Lambda を通って body が届くことを確かめる。
- client を出したあと、別の api の PR で臨時の `PATCH` の `operatingDates` を外す。
- 2027-03-13 の改正は、M24（バックアップから戻す練習）を済ませてから、管理の画面で作る。

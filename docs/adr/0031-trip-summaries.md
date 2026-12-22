# ADR-0031: 列車の一覧は、始発と終着だけを返す 2 つの口で出す

- **日時**: 2026-12-22
- **Agent**: Claude Sonnet 5.5
- **ステータス**: 採用済み
- **ブランチ**: feat/admin-trips
- **設計**: client リポジトリの docs/superpowers/specs/2026-12-22-admin-trips-design.md（「データ」の節）
- **関連**: ADR-0021（共有キャッシュ）、ADR-0026（その日のダイヤでの読み取り）

---

## 背景

- 管理画面に「列車」のページを作る。ダイヤと上り下りを選ぶと、列車を 1 行ずつ並べる。1 行に要るのは、列車番号・種別・始発と終着の駅と時刻・同じグループ（trip block）の列車の本数である。
- 一覧で全駅の時刻は要らない。全駅の時刻は、編集画面に移ったときに編集画面が取る。
- 今の `GET /v3/trip-blocks` は全駅の時刻を含む形でしか返せず、始発と終着だけを取る方法がない。一覧のために全駅の時刻を取るのは、無駄が大きい。
- グループの窓（グループの列車を並べて見せる画面）にも、一覧と同じ形の行が要る。

## 決定

1. **一覧用の口を 2 つ足す。** どちらも `trip-block` の controller に置き、権限は EDITOR と MANAGER にする。
    - `GET /v3/trip-blocks/trip-summaries?calendarId=&tripDirection=`: ダイヤと上り下りで引いた列車の一覧
    - `GET /v3/trip-blocks/:id/trip-summaries`: そのグループの列車の一覧
2. **置き場所は設計書の `GET /v3/trips/list` ではなく、trip-block の controller にする。** グループの口と同じ controller に並べるため。名前は設計書が作り手に任せている。
3. **1 行は列車 1 本とし、始発と終着の項目だけを持つ。** 項目は、`tripId`・`tripNumber`・`tripBlockId`・`calendarId`・`tripDirection`・`tripClassId`・`tripClassName`・`tripClassColor`・始発の駅と日数と時刻（`firstStationId`・`firstDays`・`firstTime`）・終着の駅と日数と時刻（`lastStationId`・`lastDays`・`lastTime`）・`groupSize`（同じ `trip_block_id` の列車の数）。
4. **種別の名前と色は api が返す。** 設計書は、client が持つ種別の一覧から引くとしていた。client には種別の一覧を持つ全体の状態がなく、この変更のために新しく持たせるより、api が行に含めるほうが小さい。設計書からの変更である。
5. **始発と終着は、`stop_sequence` の最小と最大の時刻の行を、相関サブクエリで取る。** 始発は出発の時刻を使い、出発がなければ到着の時刻を使う。終着は逆で、到着がなければ出発を使う。query は `createQueryBuilder` で書く。
6. **対象のダイヤは、ダイヤを広げる既存の処理（`#expandCalendarIds`）で決める。** `GET /v3/trip-blocks` が `includeSpecials` を付けないときと同じ広げ方で、定期ダイヤなら、そのダイヤと運休日つきの子のダイヤを含める。臨時ダイヤなら、そのダイヤだけを対象にする。
7. **一覧の口は共有キャッシュに載せる。** 名前空間は `trip-summaries-v1`、キーはダイヤの組と `tripDirection`、タグは `calendar:<id>`（ダイヤの組の分）にする。`Cache-Control` は時刻表系と同じ `CACHE_CONTROL.TIMETABLE` にする。`Cache-Control: no-cache` や `Pragma: no-cache` が付いたときは共有キャッシュを読み飛ばす。タグが既存の書き込みの失効と同じ名前なので、書き込み側の usecase は変えない。
8. **グループの口は共有キャッシュに載せない。** 口は `Cache-Control` も付けず、毎回読む。

## 結果

- 一覧は始発と終着の時刻だけを取る。手元の本番の写しでの実測は、平日ダイヤの下りが 931 本で 0.10 秒、上りが 938 本で 0.07 秒、臨時ダイヤ（2023 年 11 月の渋谷駅工事）の下りが 864 本で 0.14 秒だった。
- 種別の名前と色を api が返すので、client は種別を引き直さずに一覧を描ける。種別の名前や色を変えたときは、共有キャッシュの `trip-summaries-v1` を手で捨てる。種別は api に書き込みの口がなく、タグを付けていないため。
- 始発と終着の項目は、時刻の行がない列車では null になりうる。
- migration は無い。表・列・索引を足さない。

## 出すときの注意

- api を先に出す。

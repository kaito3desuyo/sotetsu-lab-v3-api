# ADR-0033: 列車のまとまりの書き込みもダイヤの書き込みのロックで並べ、運転日の置き換えは読んだときの一覧で確かめる

- **日時**: 2026-12-25
- **Agent**: Claude Opus 5.5
- **ステータス**: 採用済み
- **ブランチ**: fix/trip-block-write-lock
- **関連**: ADR-0025（決定 3 の advisory lock）、ADR-0029（`PUT /v3/calendars/:id/dates`）

---

## 背景

2026-12-25 のレビューで、同時に書かれるとデータが消えたり食い違ったりする書き込みが 2 つ見つかった。

- **列車のまとまりの書き込み**（`POST /v3/trip-blocks/bulk`・`PUT /v3/trip-blocks/:id`・`PATCH /:id/add-trip`・`PATCH /:id/delete-trip`）は、書き換え前の読み取り、列車のダイヤが変わっていないかの検査（`assertTripCalendarsUnchanged`）、次の運用の検査、書き込みを、ロックの外で別々に行っていた。置き換え（`PUT /v3/calendars/:id/replaced-trips`）は ADR-0025 の advisory lock の中で列車のダイヤを付け替える。この 2 つが同時に走ると、検査してから書くまでの間に列車のダイヤが変わりうる。
- **運転日の置き換え**（`PUT /v3/calendars/:id/dates`）は一覧を丸ごと置き換える。client は直前に今の行を読み、差分を当てて送る。読んでから送るまでの間に別の manager が同じダイヤに日付を足すと、あとの PUT がその日を消す。ロックは PUT のトランザクションの中でしか効かないので、読みと書きが別の要求に分かれていると守れない。

## 決定

1. **列車のまとまりの 4 つの書き込みは、1 つのトランザクションで行い、その最初の文で `lockTimetableWrites`（`pg_advisory_xact_lock(hashtext('timetable-write'))`）を取る。** 臨時ダイヤ・運行日例外の書き込みと同じロックなので、置き換えとも 1 本ずつになる。
    - 読み取り・検査・書き込みは、すべてそのトランザクションの `EntityManager` で行う。接続の上限が 1 本（`extra.max: 1`）なので、トランザクションの中から外の接続を待つと詰まる。
    - そのため、`TripBlockQuery`（`findOneTripBlockByTripBlockId`・`findOneTripBlockByTripId`・`findOneById`）、`TripBlockCommand`（`bulkCreate`・`replaceOneTripBlockByDomain`・`deleteOneTripBlockByDomain`）、`ItinerarySegmentQuery.findManyByCalendarId`、`OperationQuery.findCalendarIdByOperationIds` に、省ける `manager` を足した。省けば今までどおり自分の接続で動く。
    - 書き換え前の運用のダイヤ（失効のタグ用）はトランザクションの中で読み、失敗を握りつぶさない。失敗した文のあとはトランザクションが使えず、握りつぶすとコミットが黙ってロールバックになるからである。書き込んだあとの分はコミットのあとに読み、今までどおり失敗しても書き込みは成功のまま返す。
    - CDN と共有キャッシュの失効と socket への合図は、コミットのあとに行う。
2. **`PUT /v3/calendars/:id/dates` の body に、省ける `expectedDates` を足す。** client が読んだときの、そのダイヤの日付と memo の全部を送る。
    - 送られたときは、advisory lock の中で読んだ今の行と比べる。違えば `409 Conflict` を返し、何も書かない。並びは見ず、memo の省略と null は同じとみなす。
    - 送る一覧が今と同じでも、`expectedDates` が今と違えば 409 にする。読んだ一覧が古いことに変わりはないからである。
    - 省いたときは確かめない。今の client はそのまま動く。
3. **運転日の置き換えは、ロックではなく楽観的な検査にする。** 案は 3 つ比べた。
    - 案 1（採用）: 読んだときの一覧をそのまま送り返させる。版の列も migration も要らず、client はもう手元にある行を送るだけで済む。比べるのが行の中身そのものなので、SQL で直した行の変化も見落とさない。
    - 案 2: 行の数と最大の更新時刻を版として送らせる（レビューの案）。比べる値は小さいが、更新時刻を書き換えない書き方（SQL で直接直すときなど）があると変化を見落とす。GET の応答にも版を足す必要がある。
    - 案 3: 読みから書きまでロックを持つ。読みと書きが別の HTTP 要求なので、トランザクションをまたいでロックを持てない。
    - 断る状態は 422 でなく 409 にした。送られた内容は正しく、今の状態とぶつかっただけなので、`TimetablePolicy` の 422 と見分けられるようにする。

## 結果

- 列車のまとまりの書き込みと置き換えが同時に来ても、あとの方は先の方のコミットを待ってから読み直すので、検査した状態のまま書ける。書き込みはまれなので、待たせても困らない。
- client が `expectedDates` を送るようになれば、運転日の置き換えで他人の書いた日を消さなくなる。client は 409 を受けたら読み直して知らせる。
- migration は無い。

## 残したこと

- `PUT /v3/calendars/:id/operations`（運用の番号を一覧どおりにする）にも同じ形の穴があった。省ける `expectedOperationNumbers`（読んだときの運用番号の全部）を足し、今の番号と違えば 409 で断るようにした（2026-12-25）。
- CLI の列車のコピー（`TripBlockCliService` の `bulkCreate`）はロックを取らない。人が手で流す口で、HTTP の書き込みと並ぶことはまず無いので、そのままにした。

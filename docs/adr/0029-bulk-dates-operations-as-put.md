# ADR-0029: 日付と運用のまとめ書きを一覧ごと置き換える PUT にする

- **日時**: 2026-12-19
- **Agent**: Claude Sonnet 5.5
- **ステータス**: 採用済み
- **ブランチ**: feat/calendar-put-dates
- **関連**: ADR-0028（決定 1・4・10 の一部を置き換える）

---

## 背景

ADR-0028 は、日付と運用をまとめて消す口に、body 付きの `DELETE` を使った。本番に出したあと、2026-12-19 に実測した。

- 本番の api は、CloudFront の OAC が Lambda の Function URL を署名して呼ぶ。
- body 付きの `DELETE` は、`x-amz-content-sha256` を付けても CloudFront の署名が合わず 403 になり、Lambda に届かない。
- 同じ body の `POST` と、body の無い `DELETE` は届く。

そのため `DELETE /v3/calendars/:id/dates` と `DELETE /v3/calendars/:id/operations`（body あり）は、本番で使えない。client はこれらの口をまだ呼んでいない。2026-12-19 にユーザーが、一覧ごと置き換える冪等な `PUT` にすると決めた。

## 決定

1. **本文付きの `DELETE` の口は作らない。** CloudFront の OAC が通さない。まとめて消すときは、残す一覧を `PUT` で送る。
2. **`PUT /v3/calendars/:id/dates`（manager）を足す。**
    - body は `{ dates: [{ date, memo? }] }`。そのダイヤの `calendar_dates` を、この一覧どおりにする。
    - api が今の行と比べて、足す日・消す日・memo が変わる日を出し、1 つのトランザクションで書く。`TimetablePolicy` の検査は、書き終えた後の状態に対して 1 回だけ行う。足す・消すの途中の状態は検査しない。
    - type の決め方は ADR-0028 決定 4 と同じ。
    - memo を省くか null にした日は、memo を空にする。一覧ごと置き換えるためである。
    - 断る条件（422）は、同じ日の重なり、足す日が定期の期間の外、臨時で一覧が空、`TimetablePolicy` の検査。今ある行は、期間の外でもそのまま残せる。臨時で一覧が空のときの文は、ADR-0028 決定 4 の文のまま「運転日をすべては外せません。臨時ダイヤを消してください」とする。
    - 1 つでも断る条件に当たれば、何も書かない。件数の上限は 1000。定期は空の一覧を受ける。
    - 変わる日が無ければ、書き込みも失効もせず 204 を返す。
    - CDN と共有キャッシュは、そのダイヤのタグ（`calendar:<id>` と、関わるカレンダーの分）と、変わった日の過ぎた日のタグを捨てる。memo だけが変わったときも、そのダイヤのタグを捨てる。変わる日が無いときは捨てない。
3. **`PUT /v3/calendars/:id/operations`（editor・manager）を足す。**
    - body は `{ operationNumbers: string[] }`（重ならない、上限 500）。そのダイヤの運用番号を、この一覧どおりにする。
    - 足す番号は、定期なら `addRegularOperations`、臨時なら `addOperations` と同じ検査と作り方、消す運用は `removeOperations` と同じ検査（列車か目撃が残っていれば 422）で処理する。足す番号の検査は、消したあとの番号に対して行う。
    - 1 つでも断れば何も書かない。変わる番号が無ければ 204 で何もしない。定期にも臨時にも使える。
4. **次の口を消した。** `POST /v3/calendars/:id/dates`、`DELETE /v3/calendars/:id/dates`、body 付きの `DELETE /v3/calendars/:id/operations`。client はどれも呼んでいない。`POST /v3/calendars/:id/operations`（足す）と `DELETE /v3/calendars/:id/operations/:operationId`（body なし）は残す。
5. **ADR-0028 との関係。** 決定 1 の口の一覧のうち日付と運用のまとめ書き、決定 4 の「日付はサブリソースでまとめて足す・消す」、決定 10 の「運用のまとめ消し」を、この ADR で置き換えた。決定 10 の「1 つでも消せなければ 1 つも消さない」と文は、`PUT` の消す側にも引き継ぐ。

## 結果

- body 付きの `DELETE` を使わないので、本番の CloudFront を通る。
- 同じ一覧を送り直しても結果が変わらない（冪等）。
- 一覧ごと送るので、client は今ある行を先に読んでから送る。memo を省くと空になる点に注意する。
- migration は無い。

## 出すときの注意

- 本番に出したあと、`PUT /v3/calendars/:id/dates` を 1 回呼び、CloudFront と Lambda を通って届くことを確かめる。

## 追記（2026-12-21）

client v2.42.0 が `operatingDates` を送らなくなったので、臨時ダイヤの `PATCH /v3/calendars/:id` は `operatingDates` を受けない。運転日を変える口は `PUT /v3/calendars/:id/dates` だけにした。古い client が送っても、ValidationPipe の whitelist が body から落とすので、運転日は変わらない。作成（`POST`）の `operatingDates` は変えていない。

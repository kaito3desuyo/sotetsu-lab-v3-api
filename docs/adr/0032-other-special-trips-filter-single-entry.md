# ADR-0032: ほかの臨時の列車を外す決まりは、区間を読む口が 1 つの入口で当てる

- **日時**: 2026-12-24
- **Agent**: Claude Opus 5.5
- **ステータス**: 採用済み
- **ブランチ**: fix/itinerary-links-calendar-scope
- **関連**: ADR-0021（共有キャッシュ）、ADR-0026（その日のダイヤでの読み取り）、ADR-0030（臨時ダイヤの日の運用）

---

## 背景

- 運用に載せた列車のうち、ほかの臨時ダイヤの列車は、その日の運用から外す。外す決まりは 12/19 に運用の列車一覧（`OperationQuery#notOtherSpecialTrip`）へ、12/22 に臨時ダイヤの日のつながり（`filterSegmentsForSpecialDay`）へ、別々に足した。
- そのため、臨時ダイヤの日を指定しない読み方に漏れが残った。`GET /v3/operations/itinerary-links` の calendarId だけの呼び出しと、臨時の無い日の date の呼び出しで、定期の日に臨時の列車からのつながり（「↓ 54 から」など）が出た。
- 同じ区間を読む次の 3 か所（目撃の引き継ぎ）と「次の運用」の候補も、絞らずに使っていた。

## 決定

1. **区間を読む口は、`special-day-segments.ts` の `filterSegmentsForDay(segments, scope | null)` を必ず通す。** scope が null なら定期の日の決まり、あれば臨時の日の決まりを当てる。純粋な関数で、domain に置く。
2. **日付から決まりを選ぶ処理は `DaySegmentFilter` の 1 か所にまとめる。** その日に当たる臨時が 0 件なら定期の日、1 件ならその臨時の日の決まりを当てる。2 件以上は絞らない。運用の取得（`findManyActive`）も scope なしで運用を取るだけで、どの臨時の決まりに揃えるかが決まっていないため、今までの結果を変えない。
3. **一覧の SQL は別に持つ。** SQL は書き方の都合で、サブクエリを結合条件に置く形になる。区間は絞った結果を共有キャッシュ（ADR-0021・0026）から読んだあとで絞るので、キャッシュのキーとタグは変えない。
4. **揃いは、同じ例の spec で確かめる。** 例は `special-day-trip-cases.fixture-spec.ts` に 1 か所だけ置き、区間の側（`special-day-segments.spec.ts`）と SQL の側（`operation.query.spec.ts`）の両方が読む。決まりが片方だけ変わると、もう片方が落ちる。SQL の側は DB を使わず、組み立てた SQL の断片の意味を例に当てて評価する。DB を通した確認は e2e（`test/operation-trips.e2e-spec.ts`）に任せる。

## 結果

- 定期の日のつながりから、臨時の列車の区間が外れる。目撃の引き継ぎと送信の判定（TransferStart）も同じ区間を使う。
- 「次の運用」の候補は、省略できる `asSpecial` を受ける。あれば、itinerary-links と同じ読み方でその臨時の日の区間（臨時自身の運用も含む）を読み、臨時の日の決まりで絞る。親の運用に載せた臨時の列車が、交換先の候補から消えないようにするためである。無ければ、編集中の列車が分からないので定期の日の決まりで絞り、ほかの臨時の列車は候補に出さない。
- 新しく区間を読む口を足すときは、この入口を通す。通さない口が出た場合は、この ADR に理由を足す。
- 運用の現在位置（`GET /v3/operations/current-positions` と `/:id/current-position`）も、この入口を通す。当初は区間を読む口に数えておらず、5 つ目の見落としだった。臨時の日に、運休させた定期の列車が current に出たため足した。`tripOperationLists` を共有キャッシュから読んだあと、`serviceDateOfSearchTime`（searchTime の 4 時より前は前日）の日付で `DaySegmentFilter#applyTo` に通す。`applyTo` は区間でない行を区間に写して `filterSegmentsForDay` を当てるので、決まりの中身は 1 つのままである。共有キャッシュのキーとタグは変えない。
- 目撃の投稿の始発時刻の検証（`#resolveOperationContext`）も、専用の SQL をやめ、乗り移りの判定と同じ「入口を通した区間」の最小の出発から決める。
- 運用の列車一覧の口（`GET /v3/operations/:id/trips`）は、省略できる `date` でその日の決まりを受ける。決まりは `DaySegmentFilter#resolveRule`（定期・その臨時・絞らない）で選び、SQL（`#notOtherSpecialTrip`）には臨時の scope か、2 件以上の日だけ明示の `{ unfiltered: true }` を渡す。`asSpecial` と併用すると 422、運用のダイヤがその日に走らなければ asSpecial と同じ 422 で、一覧（`calendar/:calendarId/trips`）は client が special_id を持つので date を足さない。

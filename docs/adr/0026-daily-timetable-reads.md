# ADR-0026: その日のダイヤでの読み取り

- **日時**: 2026-12-12
- **Agent**: Claude Opus 5.5（実装は Claude Sonnet 5.5）
- **ステータス**: 採用済み
- **ブランチ**: feat/special-timetables-api3
- **設計**: docs/superpowers/specs/2026-12-11-special-timetables-design.md（2.3・4.3・4.4 章）
- **関連**: ADR-0024（カレンダーの種類）、ADR-0025（臨時ダイヤの書き込み）

---

## 背景

- （ADR-0027 で、臨時ダイヤの口は `/v3/calendars` の下へ移った。以下は当時の呼び名。）ADR-0025 の `PUT /v3/special-timetables/:id/replaced-trips` は、列車を親の定期から運休日つきダイヤへ付け替える。付け替えた列車は、`calendar_id = <親の定期>` で引く今の読み取りには出ない。
- 日付で動く読み取り（列車・運用・行程・目撃・時刻断面）は、日付から定期ダイヤを 1 つ決めて引いていた。臨時の日は、その日に有効なダイヤが複数になる。
- 運用は、臨時が定期を置き換える日と、定期に足す日がある。どのカレンダーの運用を使うかは、読み取りの側で決める必要がある。

## 決定

1. **`GET /v3/trip-blocks?calendarId=` は、運休日つきの子を必ず束ねる。** 指定されたカレンダーと、その運休日つきの子の列車を返す。運休日つきは利用者に見せない入れ物なので、client を直さなくても列車が消えない。臨時の子の列車は、`includeSpecials=true` を付けたときだけ足す。返す列車も、同じカレンダーの集まりに絞る。
2. **`calendarIds=a,b,c` は、渡された id だけを見る。** 子を足さない。1〜20 個の UUID を受ける。臨時の日は運休日つきダイヤが有効でないので、子を足すと、運休で抜けたはずの定期の列車が戻る。`calendarId` と `calendarIds` はどちらか 1 つだけを渡す。両方または無しは 422 にする。
3. **その日の運用は日付で取り、選び方は API が持つ。** `GET /v3/operations/active?date=` と `GET /v3/operations/itinerary-links?date=`（行程は `calendarId` でも取れる。どちらか 1 つだけ）を足した。選び方は、I/O を持たない関数 `resolveDailyOperationCalendarIds`（calendar/domain）が決める。replace の臨時は親の定期の運用に代わる。append の臨時の運用は足す。none の臨時は何も足さない。運休日つきには運用が無い。日付からその日のダイヤを組むのは `DailyTimetableReader`（calendar/usecase）で、ADR-0025 までに足した `findManyActiveBySpecificDate` を使う。
4. **共有キャッシュは、カレンダーごとのものをそのまま使う。** 日付で引く読み取りは、有効なカレンダーごとのキャッシュを読んで、つなげて返す。キーにカレンダーの組を入れないので、日が変わっても当たる。`trip-blocks` の名前空間は、返す列車の形が変わったので `trip-blocks-v2` に改めた。
5. **投稿・目撃の一覧・時刻断面も、その日に有効なダイヤ全部で読み書きする。**
    - 投稿で、その日の運用のうち同じ運用番号が 2 つ見つかったら、`UnexpectedError`（500）にする。ADR-0025 の `TimetablePolicy` が拒むのは append どうしのぶつかりだけで、append の臨時と定期の運用番号がぶつかる入力は止められない。そのため、データの不整合として扱う。
    - 乗り継ぎ元の確認は、その日の運用のカレンダーすべてから行程を読む。
    - 時刻断面のダイヤ改正日は、その日に有効な定期のうち、`startDate` がいちばん新しいものから取る。
6. **`trips.extra_calendar_id` を消す。** migration は `1797064089453-DropTripExtraCalendarId`。本番で NULL でない行が 0 件であることを 2026-12-12 に確かめた。client が送る `extraCalendarId` は、API のホワイトリストが捨てる。
    - 出す順番は、API、migration、client 1 の順にする。先に API を出し、古い Lambda の実体が無くなるのを待つ。古い実体はまだこの列を SELECT するためである。そのあとで `npm run migration:run:prod` を流す。逆に流すと、列車を読むすべての口が 500 を返す。
    - client は `fields` に `extraCalendarId` を書いていない（2026-12-12 に client のソースを grep して確かめた）。選択できる列から外しても 400 は出ない。
7. **spec 4.3 の「親と子のカレンダーを `calendar_dates` つきで返す口」は作らない。** 時刻表の ◆ と注記は、`GET /v3/special-timetables?parentCalendarId=`（今は `GET /v3/calendars?kind=special&parentCalendarId=`）が返す運転日（`operatingDates`）で足りる。運休日つきの運休日は、結んだ臨時の運転日を合わせたもので、client で出せる。

## 結果

- ADR-0025 の「API 3 が出るまで、本番では replaced-trips を呼ばない」は、この段が出れば解ける。ADR-0025 にも 1 行足した。
- client 1 は、日付で動くページを `/calendars/active`・`calendarIds`・`operations/active` に移す。`extraCalendarId` は送らなくなる。
- 同じ日に同じ運用番号の運用が複数あると、投稿が 500 で落ちる。append の臨時と定期の運用番号がぶつかる書き込みは、書き込みの側では止めていないので、この投稿の失敗で気づく。
- 列車の書き込みは、触れた列車に張った運用のダイヤのキャッシュも捨てる。臨時の運用が定期の列車を持てるため、定期の列車を書き換えると、臨時の運用の行程のキャッシュも古くなるからである。

## 本番で確かめたこと

2026-12-12 に本番の DB を読み取りだけで調べた。

- 2026-01-01 から 2027-12-31 まで、有効な定期のダイヤが 2 つ以上ある日も、1 つも無い日も無い。
- 1 つの trip_block に、複数のダイヤの列車や、ダイヤが NULL の列車が混ざるものは無い。
- そのため、定期だけの日の投稿・一覧・時刻断面の動きは、これまでと変わらない。ダイヤ改正日は「いちばん新しい定期から取る」か「定期すべてを合わせる」かで違いが出るが、違うのは定期が 2 つ重なる日だけである。
- あとで重なる日ができたとき（たとえば `calendar_dates` の入力ミス）は、その日の目撃の投稿が、運用番号の重複で 500 になりうる。その場合は、カレンダーのデータを直す。

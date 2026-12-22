# ADR-0030: 臨時ダイヤの日の運用は、運用の口の引数 asSpecial で返す

- **日時**: 2026-12-22
- **Agent**: Claude Sonnet 5.5
- **ステータス**: 採用済み
- **ブランチ**: feat/special-day-operations
- **設計**: docs/superpowers/specs/2026-12-22-special-day-operations-design.md
- **関連**: ADR-0026（その日のダイヤでの読み取り）、ADR-0027（臨時ダイヤの運用）

---

## 背景

- 運用表と行路図のダイヤを選ぶ欄には、定期ダイヤしか並ばない。臨時ダイヤの日にどの編成がどの列車を受け持つかは、定期の運用表を見て、置き換えた列車を頭の中で差し替えるしかなかった。
- 2026-12-19 に editor から、臨時の列車が定期の運用に二重に出ると報告があった。api #240（v4.17.1）で、定期の運用の応答から臨時の列車を外した。外した臨時の列車を、臨時ダイヤを選んだときに見せる。
- 管理の臨時ダイヤの画面は、運用の口を「そのダイヤが持つ運用」の意味で使っている。口の意味は変えられない。
- 2026-12-22 にユーザーと、ダイヤを選ぶ欄に臨時ダイヤを並べる形で進めると決めた。

## 決定

1. **口の意味は変えず、引数 `asSpecial=<臨時ダイヤの id>`（省略できる UUID）を足す。** 付けたときだけ臨時の日の形を返す。付けないときの応答は今と同じ。対象は次の 4 つの口で、運用表と行路図の両方を直す。
    - `GET /v3/operations/calendar/:calendarId`
    - `GET /v3/operations/calendar/:calendarId/trips`
    - `GET /v3/operations/:id/trips`
    - `GET /v3/operations/itinerary-links?calendarId=`
2. **`calendarId` と組で使う。** 追加・運用なしの臨時は親を 2 つ以上持てて、親ごとに運用番号が重なる。1 枚にまとめず、`calendarId` に親、`asSpecial` に臨時ダイヤ S を渡し、「どの親の表に S を重ねるか」を決める。
    - S が見つからないか臨時でなければ 422（「臨時ダイヤが見つかりません」）。
    - `calendarId` が S でも S の親でもなければ 422（「ダイヤが臨時ダイヤの親ではありません」）。
    - 置き換えの臨時は親が 1 つで、運用は S のものだけ。`calendarId` に親を渡しても S を渡しても、S の運用を返す。
    - 追加と運用なしで `calendarId` が S のときは、親が 1 つならその親を使う。0 件や 2 つ以上なら 422（「親を 1 つに決められません。親のダイヤを calendarId に指定してください」）。
3. **返す運用は、S の運用の持ち方（`operationMode`）で決める。** 追加は親の運用と S 自身の運用、置き換えは S 自身の運用だけ、運用なしは親の運用。運用のダイヤの組は、S と親から決める I/O の無い関数（calendar/domain）で出す。`calendarId` を受ける口は `resolveSpecialDay` で親を決め、`calendarId` の無い `/:id/trips` だけが、親を決めない `specialDayOperationCalendarIds` を使う。ADR-0026 の `resolveDailyOperationCalendarIds` は運用なしの臨時を入れないので使わない。
4. **列車を外す規則は 2 つの条件にまとめ、運用表・行路図・前後の運用で同じものを使う。**
    - 列車のダイヤが臨時で、運用のダイヤとも S とも違えば外す。S の列車は親の運用でも残る。
    - 運用のダイヤが S でなく、列車のダイヤが S が運休させる運休日つきのダイヤ（`calendar_cancellation_sources.special_calendar_id = S` の `cancellable_calendar_id`）なら外す。
    - S 自身の運用では、今の `#notOtherSpecialTrip` の除外がそのまま効く。置き換えの運用は、写したときに S が運休させた列車を写していない（ADR-0027 決定 6）ので、付く行をそのまま返す。
5. **`/:id/trips` は、運用のダイヤが S の日の運用に入るかで調べる。** この口には `calendarId` が無い。列車の外し方は親に依らないので、親は決めない。入らなければ 422（「運用が臨時ダイヤの日の運用ではありません」）。運用が無ければ、今と同じく 200 と null を返す（S の検査はする）。
6. **`itinerary-links` は `date=` と `asSpecial` を一緒に受けない。** class-validator の検証で 422（「asSpecial は date と一緒に使えません」）。
7. **前後の運用は、区間を読み込んだあとで絞る。** 区間（`ItinerarySegment`）に省略可の `operationCalendarId`・`tripCalendarId`・`tripCalendarSpecial` を足し、`ItinerarySegmentQuery` が詰める。`filterSegmentsForSpecialDay` が決定 4 の規則で絞る。省略可にしたのは、区間の型を目撃の推定など 5 か所とテストの fixture が使うため。
8. **共有キャッシュの名前空間を `itinerary-segments-v2` から `itinerary-segments-v3` に上げる。** 区間に項目を足したので、古い形のキャッシュを読まない。
9. **`OperationQuery` の with-trips の 4 つの口は、引数を `calendarIds: string[]` と `scope?: SpecialDayTripScope` に替える。** `scope` が無いときの SQL は今と同じ。`/calendar/:calendarId` の並びは、`asSpecial` を付けたときだけ `findManyByCalendarIds`（運用番号の順）を使い、付けないときは今の `findManyByCalendarId` のまま。
10. **キャッシュと書き込みは変えない。** `Cache-Control` は今と同じ `CACHE_CONTROL.TIMETABLE`。書き込み側の失効も変えない。運用番号 100 は api では外さない（client が外す）。
11. **退けた案**
    - 日付で選ぶ運用表（ダイヤグラムの `date=` のような形）。臨時ダイヤは日付ではなくダイヤの欄に並べると決めた。運転日が何日あっても、臨時ダイヤ 1 つにつき表は 1 つになる。
    - 新しい口を作る。管理の臨時ダイヤの画面が今の口の意味で使っているので、意味を変えずに引数で足すことにした。
12. **ADR-0026・0027 との関係。** ADR-0026 の日付で引く読み取りと、ADR-0027 の臨時ダイヤの運用の作り方は、そのまま残る。この ADR は、ダイヤを選んで臨時の日の運用を見る読み取りを足すだけである。

## 結果

- `asSpecial` を付けない応答は今と同じなので、先に出しても今の client は変わらない。
- 同じ日に臨時ダイヤが 2 つ以上重なるときの合わせた表は作らない。S を 1 つ選んだ表だけを返す。
- 追加の臨時が親を 2 つ持つとき、S 自身の運用（91K など）は親ごとの表の両方に出る。これは仕様とする。
- migration は無い。表・列・索引を足さない。

## 出すときの注意

- api を先に出す。出したあとに本番で、存在しない id の `asSpecial` で 422 が返ることだけ確かめる（本番の DB には書かない）。

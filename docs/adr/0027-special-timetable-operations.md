# ADR-0027: 臨時ダイヤの運用は臨時ダイヤの下の口で作る（口は /v3/calendars）

- **日時**: 2026-12-13
- **Agent**: Claude Opus 5.5（実装は Claude Sonnet 5.5）
- **ステータス**: 採用済み
- **ブランチ**: feat/special-timetable-operations
- **設計**: docs/superpowers/specs/2026-12-11-special-timetables-design.md（2.3 章）、docs/superpowers/plans/2026-12-13-special-timetable-operations.md
- **関連**: ADR-0025（臨時ダイヤの書き込み。段 2b に回した 1 つ目）、ADR-0026（その日のダイヤでの読み取り）

---

## 背景

- 臨時ダイヤの運用は、append の固定運用（91K など）も、replace の日の運用のひとそろいも、API で作れず、SQL で作っていた。
- append の運用番号が親の定期の運用番号と同じになる書き込みは、書く側で止めていなかった。ADR-0026 のとおり、投稿が 500 で落ちて初めて気づく状態だった。
- client の臨時ダイヤの管理画面から使うため、2026-12-13 にユーザーが「API に足す」と決めた。

## 決定

1. **エンドポイントは `/v3/calendars` の下に置く。** 集約の根はカレンダー（ADR-0025 決定 1）なので、URL も根に合わせる（2026-12-13 にユーザーが決めた）。臨時ダイヤ専用の `/v3/special-timetables` は置かず、別名も残さない（呼ぶ client はまだ無い）。定期の運用は、今までどおり API から作れない。書き込みの口は `@RBAC(EDITOR, MANAGER)` を付ける。口は `CalendarV3Controller` に集め、`CalendarV3Module` が `SpecialTimetableV3Service` も持つ。`/active` と `/as/of/:date` は `/:id` より前に書く。
    - 臨時ダイヤそのものの書き込み（作成・編集・削除・差し替える列車）は、ADR-0028 で manager だけにした。運用の足し消しは `@RBAC(EDITOR, MANAGER)` のまま。
    - 読み取り（`@RBAC` なし）
        - `GET /v3/calendars?kind=special[&parentCalendarId=]` は臨時ダイヤの一覧を返す。`kind` は `special` だけ受ける（それ以外は 422）。`kind` なしは今までの一覧のまま。
        - `GET /v3/calendars/:id` は今までの項目に `kind`（regular / special / cancellable）を足す。臨時のときだけ `parentCalendarIds`・`operationMode`・`operatingDates`・`replacedTripIds` も足す。足すだけなので、既存の読み手は変わらない。`fields` を付けたときは選んだ列だけを返し、`kind` も足さない。CDN と共有キャッシュは `calendar:<id>` で捨てる。書き込みが捨てるタグは変わらない（読み取りは API の共有キャッシュに載せていない）。
    - 書き込み
        - `POST /v3/calendars` は臨時ダイヤを作る（body は今までと同じ）。定期・運休日つきを作る口は無い。body の `kind` は省ける。付けるなら `special` だけで、それ以外は 422 にする。省いたまま ValidationPipe の whitelist で黙って落ちると、`kind: regular` を送っても臨時ができてしまうためである。
        - `PATCH /v3/calendars/:id`、`DELETE /v3/calendars/:id`、`PUT /v3/calendars/:id/replaced-trips` は臨時にだけ効く。臨時でないカレンダーには `UseCaseError`（422）を返す。
    - 運用
        - `POST /v3/calendars/:id/operations`（body `{ operationNumbers: string[] }`、1〜50 個）は運用を足し、足した運用を返す（201）。
        - `DELETE /v3/calendars/:id/operations/:operationId`（204）。運用が見つからない、またはその臨時の運用でないときは 404 を返す。
        - `POST /v3/calendars/:id/operations/copy-from-parent`（201）は replace のときだけ使える。
2. **書き込みは `SpecialTimetableV3Service` の既存の流れに載せる。** advisory lock、関わる定期の行のロックと読み込み、`TimetablePolicy`、保存、コミットの順にする。`removeOperation` は、定期の行を先に読み込んでから運用の行をロックする（ロックの順を、トリップブロックの保存と食い違わせないため）。コミットのあとに、`calendar:<臨時>` と親を CDN と共有キャッシュから捨て、socket に知らせる。
3. **断る条件は `TimetablePolicy` に足す。** どれも 422 で、`UseCaseError` を使う。
    - `addOperations` は、次のどれかなら断る。`operationMode === 'none'` の臨時に足す。同じ臨時の中で運用番号が重なる。append の運用番号が親の定期の運用番号と同じ。append どうしで同じ日に同じ運用番号を持つ。最後の append どうしの重なりは、これまでも `TimetablePolicy` が断っていた。運用を足すときにも同じ検査を通す。さらに、同じ日に有効な、逆の扱いの臨時（append に足すなら replace、replace に足すなら append）の運用番号と重なるときも断る。
    - `removeOperation`（`trip_operation_lists` か目撃が残っている運用は消せない）。
    - `copyParentOperations`（replace でない臨時、またはすでに運用を持つ臨時には写せない）。写し直しはしないので、消してから写す。
    - `updateSpecial`（臨時が運用を持つ間は、`operationMode` を別の値に替えられない。同じ値への更新は通す）。append の臨時の親を替えるときも、運用番号が新しい親の運用番号と同じなら断る。置き換えの臨時が運用を持つ間は、親を替えられない（写した運用が古い親の列車を指すため）。運転日を替えるときも、新しい日に有効な逆の扱いの臨時と番号が重なるなら断る。
    - `setReplacedTrips` は、その臨時自身の運用が `trip_operation_lists` で指している列車を置き換えの対象にできない。
4. **append の運用番号と、追加・置き換えの重なりの検査は、`addOperations` と `updateSpecial`（親の付け替え・運転日の変更）に置く。** `validate` には入れない。すでにこの決まりを破っているデータがあっても、無関係な編集が止まらないようにするためである。この検査のために、`snapshot.operationNumbers` に親の定期の id も入れる。loader が、親の運用番号を読み込む。
5. **`removeOperation` は、運用がその臨時のものかを service で確かめる。** snapshot は運用番号しか持たないので、`TimetablePolicy` では確かめられない。運用の行は `pessimistic_write` でロックしてから、`trip_operation_lists` と目撃の件数を数える。
6. **親から写す（replace）は、親の運用をすべて同じ番号で臨時に作る。** 100 も含めて、親の運用をそのまま写す。
    - 親の運用の `trip_operation_lists` のうち、列車の `calendar_id` が親の定期のものと、親の運休日つきのうちこの臨時が運休させていないもの（`calendar_cancellation_sources` にこの臨時が入っていないもの）を写す。ほかの臨時が置き換えた列車は、この臨時の日も走るためである。この臨時自身が置き換えた列車だけを写さない。
    - 臨時自身の列車への割り当ては作らない。それは client の編集画面で入れる。
    - `next_trip_operation_list_id` は、写した行どうしでつなぎ直す。写さなかった行を指す `next` は NULL のままにする。親の行は 1 行も変えない。
7. **写し方は `OperationCommand.copyFromParent` が持つ。**
    - 運用と `trip_operation_lists` の id は `randomUUID()` で先に振る。`RETURNING` の並びに頼らず、古い id から新しい id への対応を作るためである。
    - 行は、`next` を NULL にして 500 行ずつ挿入する。そのあと、`next` を `UPDATE ... FROM (VALUES ...)` で 500 行ずつ張り直す。行ごとの UPDATE だと往復が行数分になり、ロックを持つ間が長くなる。
    - replace の臨時の親は 1 つだけと `SpecialCalendar` が決めている。そのため、写す元は 1 つに決まる。親が 1 つでなければ `UnexpectedError`（500）にする。
8. **migration は無い。** 表は足さない。
9. **臨時ダイヤを消すときは、その運用と運用の `trip_operation_lists` もいっしょに消す。** 写した行は親の定期の列車に付くので、運用を 1 つずつ消すことはできない。以前は運用が 1 つでも残る臨時を断っていたため、写したあとの臨時は画面から消せなかった。
    - 断るのは、臨時自身の列車が残っているときと、運用に目撃が残っているときだけにする（422）。
    - 順は次のとおり。advisory lock を取り、定期の行をロックして読み込む。臨時の運用の行を `pessimistic_write` でロックしてから、目撃の件数を数える。`trip_operation_lists` の行が載っている列車の `calendar_id` を集め、その行を指す `next` を NULL にしてから、行、運用、臨時の順に消す。
    - コミットのあと、臨時と親に加えて、消した行が載っていた列車のダイヤ（運休日つきも）を CDN と共有キャッシュから捨てる。写すときも、写した行が載った列車のダイヤを同じように捨てる。

## 結果

- ADR-0025 が段 2b に回した 1 つ目（replace の運用のコピー）は、この ADR で済んだ。
- append の運用番号と親の定期の運用番号がぶつかる書き込みは、書き込みの側で 422 になる。ADR-0026 で投稿の 500 に頼っていた止め方は、ここで書き込みの時点に移る。ただし、すでに入っているぶつかったデータは、`validate` が見ないので止まらない。
- 運用を 1 つずつ消すには、先に `trip_operation_lists` と目撃を外す。外さずに消そうとすると 422 になる。臨時ごと消すときは、目撃が無ければ運用と行もいっしょに消える。
- 写し直しはできない。やり直すときは、運用を消してから写す。
- 定期の運用を API から作るエンドポイントは、まだ無い。

## テスト

- `TimetablePolicy` の spec に、断る場合と通る場合の両方を書いた。append の運用番号が親と同じなら 422、別の日の append とだけ重なるなら通る。
- service と controller の spec で、RBAC、201、422、404 を確かめた。
- 口を `/v3/calendars` に移したあとも、e2e は service を直接呼ぶので変わらない。
- `test/special-timetable.e2e-spec.ts` は、手元の DB（localhost:54322）で、ロールバックするトランザクションの中で流す。
    - 運用の追加、重なりと親の番号での 422、親の定期の運用を指定したときの 404、削除。
    - 写したあとに臨時を消すと、`trip_operation_lists` の行の数が写す前に戻り、親の行が変わらず、臨時の運用が無くなること。運用に目撃があれば 422 で、何も消えないこと。
    - 写した運用の数が親と同じになること。運休日つきへ移した列車を写さないこと。写した行の `next` が、写した行だけを指すこと。親の行が変わらないこと。2 度目の写しが 422 になること。別の臨時が置き換えた列車は写り、自分が置き換えた列車は写らないこと。
- `TimetablePolicy` の spec に、追加と置き換えの番号の重なり（両方向と、別の日なら通る場合）、置き換えの臨時の親の付け替え、自分の運用が指す列車の置き換えを書いた。
- 親から写した行を持つ定期の列車のまとまりを保存できること（次の運用の検査を、運用が属するダイヤで突き合わせる）は、trip-block の service spec で確かめた。

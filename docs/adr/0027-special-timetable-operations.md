# ADR-0027: 臨時ダイヤの運用は臨時ダイヤの下の口で作る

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

1. **エンドポイントは臨時ダイヤの下に置く。** 定期の運用は、今までどおり API から作れない。どれも `@RBAC(EDITOR, MANAGER)` を付ける。
    - `POST /v3/special-timetables/:id/operations`（body `{ operationNumbers: string[] }`、1〜50 個）は運用を足し、足した運用を返す（201）。
    - `DELETE /v3/special-timetables/:id/operations/:operationId`（204）。運用が見つからない、またはその臨時の運用でないときは 404 を返す。
    - `POST /v3/special-timetables/:id/operations/copy-from-parent`（201）は replace のときだけ使える。
2. **書き込みは `SpecialTimetableV3Service` の既存の流れに載せる。** advisory lock、関わる定期の行のロック、読み込み、`TimetablePolicy`、保存、コミットの順にする。コミットのあとに、`calendar:<臨時>` と親を CDN と共有キャッシュから捨て、socket に知らせる。
3. **断る条件は `TimetablePolicy` に足す。** どれも 422 で、`UseCaseError` を使う。
    - `addOperations` は、次のどれかなら断る。`operationMode === 'none'` の臨時に足す。同じ臨時の中で運用番号が重なる。append の運用番号が親の定期の運用番号と同じ。append どうしで同じ日に同じ運用番号を持つ。最後の append どうしの重なりは、これまでも `TimetablePolicy` が断っていた。運用を足すときにも同じ検査を通す。
    - `removeOperation`（`trip_operation_lists` か目撃が残っている運用は消せない）。
    - `copyParentOperations`（replace でない臨時、またはすでに運用を持つ臨時には写せない）。写し直しはしないので、消してから写す。
    - `updateSpecial`（臨時が運用を持つ間は、`operationMode` を別の値に替えられない。同じ値への更新は通す）。append の臨時の親を替えるときも、運用番号が新しい親の運用番号と同じなら断る。
4. **append の運用番号の検査は `addOperations` だけに置く。** `validate` には入れない。すでにこの決まりを破っているデータがあっても、無関係な編集が止まらないようにするためである。この検査のために、`snapshot.operationNumbers` に親の定期の id も入れる。loader が、親の運用番号を読み込む。
5. **`removeOperation` は、運用がその臨時のものかを service で確かめる。** snapshot は運用番号しか持たないので、`TimetablePolicy` では確かめられない。運用の行は `pessimistic_write` でロックしてから、`trip_operation_lists` と目撃の件数を数える。
6. **親から写す（replace）は、親の運用をすべて同じ番号で臨時に作る。** 100 も含めて、親の運用をそのまま写す。
    - 親の運用の `trip_operation_lists` のうち、列車の `calendar_id` が親の定期のものだけを写す。運休日つきへ移した列車は写さない。
    - 臨時自身の列車への割り当ては作らない。それは client の編集画面で入れる。
    - `next_trip_operation_list_id` は、写した行どうしでつなぎ直す。写さなかった行を指す `next` は NULL のままにする。親の行は 1 行も変えない。
7. **写し方は `OperationCommand.copyFromParent` が持つ。**
    - 運用と `trip_operation_lists` の id は `randomUUID()` で先に振る。`RETURNING` の並びに頼らず、古い id から新しい id への対応を作るためである。
    - 行は、`next` を NULL にして 500 行ずつ挿入する。そのあと、`next` を `UPDATE ... FROM (VALUES ...)` で 500 行ずつ張り直す。行ごとの UPDATE だと往復が行数分になり、ロックを持つ間が長くなる。
    - replace の臨時の親は 1 つだけと `SpecialCalendar` が決めている。そのため、写す元は 1 つに決まる。親が 1 つでなければ `UnexpectedError`（500）にする。
8. **migration は無い。** 表は足さない。

## 結果

- ADR-0025 が段 2b に回した 1 つ目（replace の運用のコピー）は、この ADR で済んだ。
- append の運用番号と親の定期の運用番号がぶつかる書き込みは、書き込みの側で 422 になる。ADR-0026 で投稿の 500 に頼っていた止め方は、ここで書き込みの時点に移る。ただし、すでに入っているぶつかったデータは、`validate` が見ないので止まらない。
- 運用を消すには、先に `trip_operation_lists` と目撃を外す。外さずに消そうとすると 422 になる。
- 写し直しはできない。やり直すときは、運用を消してから写す。
- 定期の運用を API から作るエンドポイントは、まだ無い。

## テスト

- `TimetablePolicy` の spec に、断る場合と通る場合の両方を書いた。append の運用番号が親と同じなら 422、別の日の append とだけ重なるなら通る。
- service と controller の spec で、RBAC、201、422、404 を確かめた。
- `test/special-timetable.e2e-spec.ts` は、手元の DB（localhost:54322）で、ロールバックするトランザクションの中で流す。
    - 運用の追加、重なりと親の番号での 422、他の臨時の運用での 404、削除。
    - 写した運用の数が親と同じになること。運休日つきへ移した列車を写さないこと。写した行の `next` が、写した行だけを指すこと。親の行が変わらないこと。2 度目の写しが 422 になること。

# ADR-0025: カレンダーの集約と臨時ダイヤの書き込み

- **日時**: 2026-12-12
- **Agent**: Claude Opus 5.5（実装は Claude Sonnet 5.5）
- **ステータス**: 採用済み
- **ブランチ**: feat/special-timetables
- **設計**: docs/superpowers/specs/2026-12-11-special-timetables-design.md（3 章）
- **関連**: ADR-0024（集約の形を改める）

---

## 背景

- ADR-0024 で、カレンダーを定期・臨時・運休日つきの 3 種類に分け、関係を 3 つのサブテーブルに持たせた。この段で、臨時ダイヤの書き込み（作る・直す・消す・置き換える列車を決める）を足す。
- 臨時ダイヤは親の定期ダイヤを複数持てる。運休日つきダイヤは、親の行と結んだ臨時の運転日から決まる。1 回の書き込みが、定期・臨時・運休日つきの 3 種類にまたがって変わる。
- ADR-0024 の決定 1 は、定期 1 つとその子を束ねる集約 `Timetable` を置く形だった。臨時が親を複数持てると、この境界は引けない。

## 決定

1. **集約ルートは `calendars` の 1 行にする。** `Calendar` には `RegularCalendar`・`SpecialCalendar`・`CancellableCalendar` の 3 つのサブクラスがある。`calendar_dates` とサブテーブルの行は、それを持つカレンダーの集約に属する。
2. **カレンダーをまたぐ決まりは、純粋なドメインサービス `TimetablePolicy` に置く。** 場所は `src/libs/calendar/domain/timetable-policy.domain.ts`。I/O を持たず、`NextOperationPolicy` と同じ static メソッドだけの形にする。
3. **読み書きとトランザクションは usecase が持つ。** 対象は `SpecialTimetableV3Service`・`CalendarDateV3Service`・`TimetableSnapshotLoader`・`persistTimetableChanges` である。順番は次のとおり。
    1. 関わる定期ダイヤの行を、id を昇順に並べて `FOR UPDATE` で押さえる。
    2. 子・関わる日の臨時・運用番号・列車を読む。
    3. `TimetablePolicy` で決まりを確かめ、変更を作る。
    4. 変更を保存する。

    臨時と運休日つきは必ず定期を親に持つので、定期を押さえれば同時の書き込みを直列にできる。CDN の失効と socket への合図は、コミットのあとに行う。
4. **規則違反は `UseCaseError` を投げ、422 になる。** 既存の domain と同じ扱いである。名前が合っていないことは承知しており、全ドメインを対象にした別のリファクタで直す（2026-12-12 ユーザーと決めた）。
5. **運休日つきダイヤは、書き込みのたびに作り直す。** 親の行と、結んだ臨時の運転日から組み立てる。`sourceKey` が同じものは使い回す。列車が 0 本になったものは消す。名前は `<親の名前>（<臨時の名前を「・」で結ぶ>の日は運休）` とする。
6. **口は次のとおり。** 書き込みの口は `@RBAC(Role.EDITOR, Role.MANAGER)` である。
    - `POST /v3/special-timetables`
    - `GET /v3/special-timetables`
    - `GET /v3/special-timetables/:id`
    - `PATCH /v3/special-timetables/:id`
    - `DELETE /v3/special-timetables/:id`
    - `PUT /v3/special-timetables/:id/replaced-trips`
    - `POST /v3/calendar-dates` と `DELETE /v3/calendar-dates/:id` は、臨時と運休日つきには 422 を返す。定期には `TimetablePolicy` を通す。
7. **失効は `calendar:<id>` だけを使う。** 書き込みに関わったカレンダーとその親の `calendar:<id>` を失効させる。`calendar-date:<日付>` のタグは作らない。日付で開くページは、その日に有効なカレンダーすべての `calendar:<id>` を付ける。その日の定期は必ず含まれるので、臨時や運休日つきの運転日を足した日も外した日も、親の定期のタグで捨てられる。日付ごとにタグを送らずに済む。親のタグを捨てると親の時刻表のページも捨てるが、書き込みはまれなので構わない。
8. **振る舞いの決めごと。**
    - 臨時の DELETE は、置き換えていた列車を親へ戻して 204 を返す。臨時自身の列車や運用が残っているときだけ 422 にする。消える臨時は、何も置き換えられないからである。
    - 置き換えられた列車が残っている親は、臨時の親から外せない。422 で断る。
    - `calendar_dates` の書き込みも、共有キャッシュの失効と socket の合図を送るようにした（`TripBlockV3Service` と同じ）。
9. **案は 4 つ比べ、初期の下書きも 1 つ退けた。**
    - 案 1（採用）: カレンダー 1 行を集約とし、またぐ決まりはドメインサービスに置く。
    - 案 2: 定期 1 つとその子を 1 つの集約にする。臨時が複数の親を持てるので、境界が決まらない。
    - 案 3: 系統を集約にする。重すぎる。系統の `calendar_dates` を全部読むことになる。
    - 案 4: 書き込みごとに関わる行を集めて閉包を作り、固定の id を持たせない。集約と呼べない。
    - 退けた下書き: 初期の下書きは、ドメインサービスを `TimetableService` と呼び、I/O も持たせていた。この repo の `domain/` には `@Injectable` も `EntityManager` も無いので採らなかった。

## 結果

- ADR-0024 の決定 1 にある集約 `Timetable` は作らない。ADR-0024 には、集約の形を改めたことを 1 行足した。
- 同じ日に replace の臨時が 2 つ重なる書き込みと、append の臨時どうしで同じ日に同じ運用番号を持つ書き込みは、`TimetablePolicy` が 422 で断る。
- 次は段 2b に回した。
    - replace の運用のコピー（定期の列車に臨時の運用を足す）
    - 手で入れる運休日（`PUT /v3/trips/:id/removed-dates`）
    - SQL で変えた定期ダイヤの曜日・期間を、運休日つきの写しや臨時の期間へ反映すること。API に口が無いので、この段では追わない。

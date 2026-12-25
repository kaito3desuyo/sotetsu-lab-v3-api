# ADR-0024: カレンダーの種類をサブテーブルで持つ

- **日時**: 2026-12-12
- **Agent**: Claude Opus 5.5（実装は Claude Sonnet 5.5）
- **ステータス**: 採用済み
- **ブランチ**: feat/special-timetables
- **設計**: docs/superpowers/specs/2026-12-11-special-timetables-design.md（2.1）
- **関連**: docs/superpowers/specs/2026-10-12-special-trips-design.md（3.1・3.2 を変える）

---

## 背景

- 2027-03-19 から花博（GREEN×EXPO 2027）の臨時電車が走る。臨時ダイヤを登録して、時刻表・ダイヤグラム・日付で動くページと目撃の投稿に出したい。期限は 2027 年 2 月中に本番で使える状態にすることである。
- もとの設計（2026-10-12）の 3.1・3.2 は、`calendars.parent_calendar_id` と組の表（`calendar_groups`・`calendar_group_members`）を足し、曜日がすべて false のカレンダーを臨時として見分ける形だった。
- 花博の臨時がどう走るか（毎日か土休日か、増発か延長か）は、2026-12-11 の時点で分かっていない。平日にも土休日にも走る臨時は、親が 1 つでは書けない。
- GTFS のメインテーブル（`calendars`・`calendar_dates`）には列を足さない、というユーザー指示（2026-10-21）がある。

## 決定

1. **カレンダーを 3 種類に分ける。** 定期ダイヤ（regular・親を持たない）、臨時ダイヤ（special・運転日を type1 で 1 日ずつ持つ）、運休日つきダイヤ（cancellable・親の写しに運休日 type2 を足したもの。利用者には見せない）である。もとの設計の「派生」は、独特すぎる言葉なので「運休日つきダイヤ」と呼び直す（2026-12-11 ユーザー指示）。domain のクラスは `RegularCalendar`・`SpecialCalendar`・`CancellableCalendar`、定期 1 つとその子を束ねる集約は `Timetable` にする。
    - 集約の形は ADR-0025 で改めた（`Timetable` は作らず、カレンダー 1 行を集約とする）。
2. **関係と設定は 3 つのサブテーブルに持ち、`calendars` と `calendar_dates` には列を足さない。** 3 つとも主キーは別の `id`（uuid）で、`created_at`・`updated_at`（timestamptz(3)）を持つ（2026-12-11 ユーザー指示）。
    - `calendar_parents`: `calendar_id`・`parent_calendar_id`（どちらも `calendars.id` への FK）。2 列の組で一意。臨時・運休日つき → 親の定期ダイヤ。
    - `calendar_cancellation_sources`: `cancellable_calendar_id`・`special_calendar_id`（どちらも `calendars.id` への FK）。2 列の組で一意。運休日つきダイヤ → 運休日の出どころになる臨時ダイヤ。
    - `calendar_special_settings`: `calendar_id`（`calendars.id` への FK）・`operation_mode`。`calendar_id` で一意。行があるカレンダーが臨時。`operation_mode` の値は `replace`・`append`・`none`（持ち方は設計 2.3）。
3. **種類は表で見分ける。** `calendar_special_settings` に行があれば臨時、`calendar_parents` に行があって臨時でなければ運休日つき、どちらにも無ければ定期とする。もとの設計の「曜日がすべて false なら臨時」は使わない。
4. **親は定期だけで、親の親は作らない。** 臨時ダイヤは複数の親を持てる（2026-12-11 ユーザー指示）。平日にも土休日にも走る臨時は、平日ダイヤと土休日ダイヤの両方を親にした臨時ダイヤ 1 つで書く。列車も運用も 1 回の入力で済む。運休日つきダイヤは親の写しなので、親は 1 つに限る。
5. **組の表（`calendar_groups`・`calendar_group_members`）は作らない。** 運休日つきダイヤと臨時の結びつきは `calendar_cancellation_sources` で持つ。1 本の定期列車が 2 つの臨時で延長されるときは、その運休日つきダイヤに 2 行が入る。
6. **`calendars` に `parent_calendar_id` を足さない。** 親が複数の臨時を書けず、メインテーブルに列を足さないという指示にも反する。
7. **外部キーは、`calendar_parents.parent_calendar_id` だけ RESTRICT にし、ほかは CASCADE にする。** 親の定期ダイヤは、子が残っているうちは消せない。子の側の行は、カレンダーを消すと一緒に消える。マイグレーションは `db/migrations/1797026384849-CalendarKindTables.ts`。
8. **その日に有効なカレンダーを全部返す取得口を足す。** `GET /v3/calendars/active?date=` は、曜日規則に合って type2 が無い、またはその日の type1 があるカレンダーをすべて返す。
9. **案は 3 つ比べた。**
    - 案 1（採用）: 3 つのサブテーブル。種類は表で見分ける。
    - 案 2: `calendars.parent_calendar_id` と組の表。もとの設計の形。親が 1 つに限られ、メインテーブルに列を足す。
    - 案 3: 曜日がすべて false で臨時を見分ける。もとの設計の形。

## 結果

- 既存の判定は定期だけを見る。`findOneBySpecificDate` とカレンダーの一覧は、臨時と運休日つきを返さない。臨時と運休日つきを含む全部の取得は `/v3/calendars/active` が受け持つ。
- 親の定期ダイヤは、子の臨時・運休日つきが残っている間は消せない。
- 表を足しただけで、時刻表・ダイヤグラム・目撃の投稿はまだ臨時を扱わない。運転日の登録、運休日つきダイヤの type2 の更新、運用の持ち方に応じた「その日の運用」の取得は、このあとの作業で足す。

# ADR-0020: 車両の改造の記録を、起きた日の出来事として車両ごとに持つ

- **日時**: 2026-11-24
- **Agent**: Claude Opus 5.5（実装は Claude Sonnet 5.5）
- **ステータス**: 採用済み（本番の migration は未適用。手元の DB には流して確かめた）
- **ブランチ**: feat/vehicle-modifications
- **設計**: docs/superpowers/specs/2026-11-19-records-formation-design.md（client リポジトリ）
- **関連**: ADR-0010（include・fields）、ADR-0018（子の行の扱い）

---

## 背景

- client の「編成の記録」ページは、編成の組成を車両の絵で出す。絵の塗装は編成と時期で変わる（10701 は YNB、10702 はグループカラー。8000・9000・10000 は旧塗装からグループカラー、YNB へ塗り替えられてきた）。
- 塗り替えのほかにも、リニューアル・機器更新・ホームドア対応のように、車両の経歴として残したい改造がある。見た目の変わらないものも記録したい。
- 始めは `formations` に塗装の列を足す案で、migration も作った（`FormationLivery1795444657610`）。編成は組み換わるが、塗装や改造は車両に付いて移るので、編成の列では持てないと分かり、やめた。

## 決定

1. **表 `vehicle_modifications` を足す。** 1 行が 1 回の改造で、車両（`vehicle_id`）に付ける。

   | 列 | 型 | 中身 |
   |---|---|---|
   | `id` | uuid | |
   | `vehicle_id` | uuid・`vehicles` への外部キー（ON DELETE CASCADE・ON UPDATE CASCADE） | 改造した車両。組み換えても記録は車両と一緒に移る |
   | `modified_on` | date・NULL 可 | 改造した日。NULL は「新製のときから」 |
   | `kind` | varchar | `livery`（塗り替え）・`exterior`（外観の変更）・`renewal`（リニューアル）・`equipment`（機器更新）・`platform-door`（ホームドア対応）の 5 つ。種類は増やしすぎない（2026-11-24 に決めた）。`exterior` は前灯の移設や前面の作り替えのように、塗装以外で見た目が変わる改造。パンタグラフの統一のような機器の改造は `equipment` に入れ、細かい中身は `description` に書く |
   | `value` | varchar・NULL 可 | 種類ごとの値。`livery` では塗装の値 |
   | `description` | text・NULL 可 | 中身の説明。日付が月までしか分からないときもここに書く |
   | `created_at`・`updated_at` | timestamptz | |

   `vehicle_id` にはインデックスを付けた（generate が作る既定の名前）。外部キーの動きは、同じ車両に付く `vehicle_formations` に合わせた。

2. **作り方は A を採る。** 改造を「起きた日」の出来事として 1 行ずつ持つ。ある日の状態は、種類ごとにその日までの最新の行で決まる。塗り替えても前の行を直さない。
   - B（どの種類も開始日と終了日の期間で持つ）: リニューアルのように終わりの無い改造に合わず、塗り替えのたびに前の行を閉じる手間がある。
   - C（塗装の表と改造の表に分ける）: 表と api が 2 つずつになり、前面の形が変わるリニューアルをどちらに入れるか迷う。

3. **集約ルートは編成にする。** 記録は車両に付けるが、読むのも保存するのも編成を通す（編成 → 号車 → 車両 → 改造の記録）。改造の記録を単独で保存・取得するリポジトリや api は作らない。`VehicleModel` に `modifications` の `OneToMany` を足すが、段 1 では cascade を付けなかった。段 2 で書き込みの api を作ったときに付けた（下の「追記」）。保存は、編成の集約をまとめて 1 回で書く形にした。

4. **取得は編成の `include` で返す。** `GET /v3/formations/from/:startDate/to/:endDate`（と `as/of/:date`）の `include` に `vehicleFormations.vehicle.modifications` を足した。
   - `include` に挙げたときだけ `vehicle_modifications` を結合する。挙げなければ SQL は変わらない（全部入りの応答にも出さない）。
   - 並びは `modified_on` の古い順で、NULL を先にする（`ORDER BY ... modified_on ASC NULLS FIRST`。編成の並びのあとに足す）。
   - `fields[vehicleModification]` で列を選べる。
   - 期間の取得の木には、これまで `agency` しか無かった。号車・車両・改造の記録の道筋は、`as/of` の木と同じ定義を共有する。

5. **段 1 では書き込みの api を作らない。** 値はユーザーが SQL で入れる。書き込みの api は次の段の管理画面のために、上の保存単位（編成を通す）に従って作った（下の「追記」）。

6. **migration は generate で作る**（`1795472690220-VehicleModifications`）。制約名は既定。本番への適用はユーザーが行う。

## 出す順番

1. この変更を含む api を出す。表が無い本番で `include` に挙げると落ちるので、先に migration を本番へ流す。`include` に挙げない既存の呼び出しは、表が無くても動く。
2. client は、api のデプロイのあとに出す。

## 結果

- 手元の DB で migration を流し、1 台の車両に 3 行（NULL の `livery`・日付つきの `livery`・`renewal`）を入れた。期間の取得に `include=vehicleFormations.vehicle.modifications` を付けると、その車両の `modifications` が NULL・2020-03-01・2022-01-01 の順で返った。記録の無い車両は空の配列。確認用の行は消した。
- `include` に挙げなければ、応答にも SQL にも `modifications` は出ない。
- 期間の取得は、全期間（150 行ほど）に記録を付けても 1 本の問い合わせで済む。結合で行が増えるぶん転送は増えるので、client は全期間を 1 度だけ取り、編成番号で絞って使う。

## 検討した代案

- **`formations` に塗装の列を足す**: 組み換えで車両と記録が離れる。見た目の変わらない改造を持てない。
- **車両に `livery` の列を足す**: 塗り替えの経歴が残らず、過去の日の絵が描けない。

## 追記（2026-11-30）: 書き込み

段 2 で、編成の行の改造の記録を置き換えるエンドポイントを足した。

- **エンドポイント**: `PUT /v3/formations/:formationId/modifications`。本文は `{ records: [{ vehicleId, modifiedOn, kind, value, description }] }`（500 件まで）。MANAGER だけが呼べる。成功すると 200 で、`GET /v3/formations/number/:formationNumber?include=vehicleFormations.vehicle.modifications` と同じ形（値が null の項目は省く）の編成の行を返す。
- **置き換える範囲**: その行（`formations` の 1 行）の号車の車両すべての記録を、渡した内容で全部置き換える。期間では絞らない。渡さなかった記録は消える。行に無い車両の記録、保存の直前に号車が組み換わっていたとき、`livery` で値の無い記録、5 つに無い `kind` は 422。行が無ければ 404。
- **`id` が変わる**: 外れた記録は削除し、渡した記録は新しい行として入れる。`VehicleModel.modifications` に `cascade: true` を、`VehicleModificationModel.vehicle` に `orphanedRowAction: 'delete'` を付けたので、外れた記録は TypeORM が消す（ADR-0018 と同じ仕組み）。記録の `id` は保存のたびに変わるので、client は `id` を覚えておかない。
- **空文字は null にする**: `value`・`description` は前後の空白を除き、空なら null として保存する（`kind` を問わない）。`livery` は null になった時点で 422。
- **同時の保存は車両の行のロックで順に処理する**: 保存のトランザクションの先頭で、その行の車両の `vehicles` を `SELECT ... FOR UPDATE` でロックする。同じ車両を触る保存が重なっても、あとの保存は先の保存が終わるまで待つ。行に同じ車両が重なって載っていても、車両の id は 1 つにまとめて保存する。
- **キャッシュは捨てない**: 改造の記録は共有キャッシュにも CDN のタグにも載せていない（編成の取得は `include` つきでも MASTER のキャッシュ。ADR-0021 の対象外）ので、`sharedCache.invalidate`・`cdnInvalidation.invalidate`・socket への合図は呼ばない。

### 確かめた結果（2026-11-30）

手元の DB（本番の写し）で、このブランチの api を立て、10701 の今の行（10 両・記録 21 行）に `PUT` を送った。最後に元の 21 行を送り直して戻した。

| 送ったもの | 結果 |
|---|---|
| トークン無し | 401 |
| editor | 403 |
| `kind: 'paint'` | 422 |
| 行に無い車両の id | 422 |
| 無い編成の id | 404 |
| MANAGER で 11 行（全車の `livery`・1 両の `platform-door`） | 200。行の車両の記録は 11 行になった。返した値は、同じ行の `GET /number/10701?include=…` と一致し、null の項目は無かった |
| 続けて 1 行 | 200。行の車両の記録は 1 行になった（外れた 10 行は消えた） |

行の外の車両の記録（117 行）は、どの段階でも変わらなかった。


# 共有版の起動と検証

製造管理の13個のデータ領域と、最適化比較用の2つの例題を提供する。両画面の接続と履歴は独立している。実設備の制御は行わない。専用の試験用 PostgreSQL を使用する。

## 工程版と経路・BOM

`/api/v1/workshops/revisions` は新旧製品の併産例。サーバー起動時にデータ領域を追加する。旧領域のイベントも同じ核で再生する。更新前にDBを退避し、サーバー・実行ファイル・単体HTMLを同じ版にそろえる。旧クライアントは版別設定や明細を扱えない。

`rules.processes[].revision` とマスタの `copy_conditions_from` は [版管理仕様](revisions.md) を参照。計画担当または管理担当が、最新の更新番号と要求IDを指定して登録する。未登録版は422、権限不足は403、古い更新番号は409。再取得して影響を再確認する。更新番号と工程版番号は異なる。

## 工程別人員と費用の比較

`/api/v1/workshops/workforce` を追加。共有前にデータを退避し、全クライアントとサーバーを v0.25 にそろえる。人員案と勤務交換の比較は端末で試算し、採用した `rules` だけを計画権限で送る。`rules.labor`、`workers[].profile`、`processes[].crew` の意味は [人員ガイド](workforce.md) と [入力例](../examples/workforce.json) を参照。応答の `workforce` には通常時間分・残業時間分の費用、延べ人分、遅延・遊休・稼働が含まれる。すべての閲覧権限で単価を取得できるため、試行用の匿名ID・標準単価を使用する。

着手時の `assigned` は区分別の `team` を含む。`issue` の各割付にも同じ情報を含める。サーバーは計算方式と開始時点の計画を再照合する。従来の5項目だけを送る旧クライアントで人員設定済み計画を操作しない。`start` と `start_run` の送信上限は作業者の引継ぎを含め192,000バイト。

## 人別ガントと変更の取り消し

`/api/v1/workshops/staff` は [人員配置・勤務帯サンプル](gantt.md) の領域。更新前にデータを退避し、サーバーと全端末を v0.25 にそろえる。人別の勤務・不在は `rules.workers`、個別指定は `rules.overrides[].worker`、表示用の勤務外区間は `worker_closed`。設備別と人別は同じ割付結果を使う。

`plan_history.undo` と `plan_history.redo` は次に操作できる元の `rules` の更新番号（1起算）。対象がなければ null。例として `{"type":"undo_plan","target":1}` を command に入れ、現在の revision と新しい request_id を送る。やり直しは `redo_plan`。計画担当は元の変更が自分のとき、管理・確定担当は他者分も操作できる。サーバーは権限と版を検査し、Rust が履歴の順序と取り消せる範囲を再検証する。操作ごとに履歴を1件追加し、既存イベントは削除しない。

## 生産計画と納期回復

`/api/v1/workshops/dispatch` が8製番の共有用サンプル。追加の行は起動時に登録する。更新前にDBを退避し、サーバーと端末を v0.25 にそろえる。画面の試算は取得した履歴と同じ計算方式を使い、端末内の WebAssembly で行う。反映時に `rules` または `mrp_rebind` を1件送る。サーバーは版、権限、設備の適合性と材料予約を再検証する。対象設備は `route_lanes`、指定は `state.rules.overrides[].lane`。表示方法は共有データに含めない。[納期回復案の使い方](planning.md) も参照。

## 入荷時刻と納入見込み

`/api/v1/workshops/delivery` が [試行用ハーネス](delivery.md) のデータ領域。サーバー起動時に既存データを保持して試行領域を追加する。サーバーとクライアントを同時に更新する。計画担当と管理・確定担当が `mrp_reschedule`、`mrp_delivery`、`mrp_rebind`、`mrp_time` を使用できる。予定に対する実績受入は現場と管理・確定担当が `mrp_receive` で登録する。試算は取得済みの履歴に変更を1件加え、端末の WebAssembly で行う。保存は共有版の版番号と要求IDを使い、同じ計算を実行した結果を返す。競合時は最新版を取得し直す。画面表示だけでは実績時点は進まない。

## 1. ビルド

README の Rust、WebAssembly、Node.js によるビルドを先に行う。サーバーは `target/release/schedule-core`（Windows では .exe）と `dist/board.html` を利用する。以下は Python 3.12 と PostgreSQL 16 を想定した手順。

## 2. Python とデータベース

データベース管理者が専用 DB とユーザーを用意する。接続先のスキーマ内にテーブルを作成・更新できる権限が必要。初回起動で `server/schema.sql` を適用し、2 件の合成モデルを初期登録する。起動後に同一名の入力ファイルが変更された場合は、自動上書きせず起動を止める。

Windows の PowerShell でリポジトリ直下から実行する。

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r server/requirements.txt
$env:APS_DSN = Read-Host "専用 DB の接続文字列" -MaskInput
$token = .\.venv\Scripts\python.exe -c "import secrets;print(secrets.token_hex(32))"
$env:APS_USERS = @{demo=@{role="publisher";token=$token}} | ConvertTo-Json -Compress
$token
.\.venv\Scripts\python.exe -m server
```

`-MaskInput` は PowerShell 7.1 以降を想定。端末に表示した試験用キーは管理者本人だけが使う。終了後には変数を削除する。Linux では以下を実行する。

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -r server/requirements.txt
read -rs -p 'Database DSN ' APS_DSN
export APS_DSN
export APS_USERS="$(.venv/bin/python -c 'import json,secrets; print(json.dumps({"demo":{"role":"publisher","token":secrets.token_hex(32)}}))')"
.venv/bin/python -c 'import os,json;print(json.loads(os.environ["APS_USERS"])["demo"]["token"])'
.venv/bin/python -m server
```

## 3. 画面での確認

[ローカル画面](http://127.0.0.1:8000/) の「保存・接続」で接続キーを入力し「共有版を開く」を押す。別端末で同じ初期データを選んで接続し、[操作例](manufacturing.md) に従い片方から見込を変更する。もう一方で「最新版を取得」して差を確認する。ブラウザの再読込後は再接続が必要。

独立した例題を試す場合は「最適化の比較」から接続する。「3 方式を比較」で選んだ案を「表示案をサーバーで照合」する。確定理由を入力して確定し、別画面で「最新版を取得」を押す。

停止条件を変更するには理由を入力し、「停止を設定」から追加または解除する。停止変更後の既存の確定案は履歴から参照でき、最新の表示は未確定に戻る。競合が表示された場合は手元の試算を必要に応じて JSON に保存し、最新版を取得した上で調整し直す。

## 4. 運用の境界

- 接続キーは利用者ごとに別の 32 文字以上のランダムな英数字を発行する。サーバー側の `APS_USERS` は利用者識別名をキーとし、各値に `role` と `token` を持つ JSON オブジェクト。端末での保管はページのメモリ内に限る。
- 製造管理は `viewer` が閲覧、`operator` が受入と着手・見込・完了、`planner` が工程改訂と作業登録・変更・取消、計画条件の設定、`publisher` が全操作と基準計画確定・保留判定を行う。
- 最適化の比較は `viewer` と `operator` が閲覧、`planner` は計画照合と停止更新、`publisher` はそれらに加えて確定を許す。承認者と作成者の職務分離は未実装。
- 起動既定値はループバック。LAN 試行には社内管理の TLS 終端、アクセス制限、接続キー更新と失効、DB バックアップと復元試験を別途用意する。画面は HTTPS またはループバック接続時に共有欄を表示する。サーバーに再計算を依頼できるのは登録された利用者だけ。
- 画面は手動更新。外部システムからの自動実績取込、作業者別の交替勤務、履歴保管期限、SSO は未実装。実データを公開リポジトリやテスト環境へ入れない。

## 材料所要量の共有

`/api/v1/workshops/mrp` がハーネスの架空の例。全領域で利用できる。更新前に記録を退避し、クライアントとサーバーを v0.25 にそろえる。起動時にサンプル用の行を追加する。画面の試算は端末の WebAssembly に `mrp_preview` として渡す。試算は履歴に保存されない。保存時は Rust が再検証する。結果は `mrp.items`、保存済み条件と入荷記録は `state.mrp` にある。

|操作|内容|担当|
|---|---|---|
|`mrp_plan`|`plan.demands` と `plan.policies` を全置換する。形式は [入力例](../examples/mrp.json) を参照。|planner|
|`mrp_supply`|`id`、品目コード `item`、数量 `qty`、予定時刻 `at` を登録する。|planner|
|`mrp_reschedule`|`id` の残数の予定時刻を `at` に変更する。|planner|
|`mrp_cancel`|`id` の未入荷残を取り消す。番号と受入済みのロットは残る。|planner|
|`mrp_receive`|入荷番号 `id`、新規ロット `lot`、受入数 `qty`、受入時刻 `at` を指定。品目・単位は入荷予定に従う。|operator|

`publisher` は上記の全操作、`viewer` は閲覧・端末での試算が可能。通常の `receive` と `import` による受入は予定分と紐づかないため、同じ入荷を両方に登録しない。予定分は必ず `mrp_receive` で記録する。同一の需要番号で製造指示を登録すると経路版・数量・期限を照合し、同一トランザクションで製造予定を予約へ移す。時刻と数量の扱いは [所要量の計算手順](mrp.md) を参照。

## 費用と複数切断機の共有

`/api/v1/workshops/cutcost` は4巻と2台の架空のサンプルを持つ。費用設定と見積は他のデータ領域でも使用できる。利用手順は [複数切断機と費用評価](cut-cost.md) を参照。従来の `cut_plan` で `plan.query.costing`、割付先を含む `slots` と0.001円単位の `estimate` を送る。計画担当と管理・確定担当が登録できる。Rust が材料、設備、所要時間、納期条件と見積の各項目を再計算する。不一致は422、版の競合は409。採用履歴と試算時点の単価は閲覧権限者にも見える。機密単価の実運用には閲覧範囲を別途検討する。

## 線材の取り合わせの共有

サーバーとクライアントを v0.25 にそろえ、更新前にデータの退避と履歴再生を確認する。起動時に `/api/v1/workshops/cutting` の試験領域を追加する。新機能は他の領域でも使用できる。試算は画面側の WebAssembly で履歴を再生し、[試算例](../examples/cutting.json) と同じ `cut_preview` で行う。試算専用の HTTP API は使用しない。

- 計画担当と確定権限者は `cut_plan` に採用案の `plan` をそのまま渡す。方法は外側の `method` と一致させる。サーバーは版と権限を確認し、Rust で入力の残長、注文、本数、作業と割付を再検査する。一部だけの登録は行わない。
- 同権限で `{"type":"cancel_cuts","id":"NEST1"}` を送ると未着手分を一括取消する。着手と完了は通常の作業コマンドで扱う。詳細は [操作手順](cutting.md) を参照。
- 同じ更新番号から別々に登録したとき、後の要求は競合となる。最新の履歴から再試算する。重複送信時は元と同じ要求IDを使う。

## 組立・修理の共有

`/api/v1/workshops/service` を追加した。導入時はサーバーとクライアントを揃え、既存データのバックアップと履歴再生の確認を行う。起動時にサンプル用の行を追加し、既存の記録を残す。イベントの必須項目は従来どおり。`receive.external`、`unit_rule.rule.substitutes` の使用期間・優先順、`unit_order.order.remove` が任意項目。部分分解後の `finish.counts` は取り外した位置の昇順で指定する。詳細は [組立と修理の操作・項目](service.md) と [修理の入力例](../examples/repair.json) を参照。

## 製造管理 API

- `GET /api/v1/workshops/{name}?method=base` で計画と履歴を取得する。name は demo、ready、blank、line（線材と組立の例）、service（組立・修理の例）、cutting（線材取り合わせの例）、cutcost（費用と複数切断機の例）、mrp（材料所要量の例）、delivery（入荷遅れ・納期の例）、dispatch（納期回復）、staff（人別ガント）、workforce（工程別人員）。任意の `revision` で過去の更新番号までを再生する。method は base、ga、sa、mix。
- `POST /api/v1/workshops/{name}/commands` の JSON は `revision`、操作ごとの UUID `request_id`、`method`、`command`。操作の例は [再計画入力](../examples/replan.json) の events を参照する。確定操作では command.method と method を一致させる。
- `aps_workshop` の対象行をロックし、権限・版・要求IDを確認する。`aps_event` の追加、Rust による全件の再検証、版の増加を同一トランザクションで処理する。古い版は 409。入力の不整合は 422。重複した同一要求は再登録せず現在の版を返す。
- 試作段階では各版が初期例と計算アルゴリズムに依存する。アプリと DB の版を一緒に管理し、更新前に控えを取る。別版への移行や監査用の改ざん防止は未実装。

### 線材管理と個体組立

[操作手順](tracking.md) と [入力例](../examples/line.json) を参照。`line` では初回組立までが初期状態となる。`blank` で同じ履歴を再現する場合は入力例の events を使う。

|権限|操作|検査内容|
|---|---|---|
|planner|`wire_order`|未消費の引当がない追跡材の残り全長を対象に、元巻ごとの向き、位置、残りの良品長、刃幅と設備を検査する。新規工程の保存と作業登録を一括で行う。|
|planner|`register_coil`|受入ロット `lot` が未消費の mm 材であることと、先頭座標 `origin` を検査する。|
|planner|`unit_rule`|組立工程の `code` と `revision` に対し、分解時間 `minutes` と位置別の代替品 `substitutes` を登録する。位置 `port` は1から。1件192,000バイトまで。|
|planner|`unit_order`|`order` に `serial`、`action`、`id`、`due`、`inputs`、`reason` を指定する。分解 `disassemble` は空の投入配列、再組立 `rebuild` は位置順の投入ロット配列とする。|
|operator|`start`、`finish`|現行ロット、引当、座標、代替条件と回収数量を検査する。分解後の回収ロットは位置ごとに判定する。|

`publisher` は上記全操作と保留品の判定を行える。着手時の `offsets` は追跡対象の投入ロットIDと、ロット先頭から既に消費された長さ（mm）の対応表。元巻の絶対座標とは異なる。初回組立時は `serial` を指定し、代替品を使用する場合は `reason` も必要。`state.tracking` に長さ、投入区間、切断ロス、取付位置と個体別の履歴を返す。旧式のExcelひな形には刃幅の欄がない。必要な場合は「工程マスタ」で設定する。

[線材指示の例](../examples/wire.json) は `line` の初期状態から実行する。`order.offset` は残長の先頭を表すロット内消費長。`job.kind` は `reverse`、`scale`、`cut` のいずれか。`scale` は仕上長 `length`、`cut` は残りの先頭からの距離 `begin`、切出長 `length` と刃幅 `kerf` を整数mmで指定する。`wire_plans` の `target` は1始まりの出力番号。指示の登録時は座標の試算のみを記録し、着手時に使用量と切断ロスを確定する。対応する通常工程版の `wire` は加工で `reverse` または `scale`、集合で `scale` を指定できる。旧版の省略値は等長・順送り。Excelひな形の項目は変更していない。

### 炉ラン

[操作手順](furnace.md) と [登録例](../examples/furnace.json) を参照。クライアントとサーバーをともに v0.24 に更新する。

|権限|操作|検査内容|
|---|---|---|
|planner|`furnace_recipe`、`load_run`、`unload_run`|版、工程、許可設備、位置、ウェハID、製品と監視用、再投入、依存関係、固定状態|
|operator|`start_run`、`forecast_run`、`finish_run`|ラン全体の割付・材料・開始時刻、完了見込、全枚の判定と完了時刻|
|publisher|上記と `issue`、`disposition`|基準計画の照合、保留ロットの数量と判定理由|

`start_run` は `id` にランID、`at` に始業からの分、`method` に表示中の方式、`assigned` に表示中の割付を指定する。`finish_run` の `results` は `{"wafer":"WF-001","grade":"good"}` のように1枚1件とし、`grade` に `good`、`hold`、`scrap` を指定する。編成と完了は各192,000バイトまで。複数の作業を1操作として保存し、1枚でも不整合があれば版を進めない。

`schedule` の各行は作業単位で返す。稼働分を合計するときは `state.work[].run` が同じ行を1件として扱う。基準計画には別に `baseline_run` を使う。どちらもランに属さない行は作業ごとに集計する。各出力ロットの `producer` は当該ウェハを処理した作業IDを維持する。

### 計画条件・着手・確定

`rules` は [計画条件](capacity.md) 全体を置き換える。現場担当は計画条件を変更できない。初回保存後の `start` は表示中の `method` と `assigned` を指定する。後者は `lane, family, setup, worker, tool` を含む。条件に合わなければ材料を消費しない。基準計画の `issue` には画面から `snapshot` を送る。`version` はランがあれば `workshop-12`、なければ `workshop-11`、`slots` は未着手作業を登録順に並べた `[id,a,b,assigned]` の配列。サーバーで同じ履歴から再計算して一致を検査する。旧式のスナップショットなしの確定イベントも再生できる。計画条件と確定は各192,000バイトまで。

### マスタ・指示の一括登録

`command` に `{"type":"import","batch":{...}}` を指定する。[サンプル](../examples/import.json) の events[0] が1件のコマンド。items、machines、masters、routes、receipts、orders の順に解決し、未指定の集合は空とする。取込時の役割は、材料受入のみが operator、材料受入を含まない計画とマスタが planner、組合せが publisher。Excelの元ファイルは送らない。1操作は変換後192,000バイトまで。履歴全体の再生には4 MiBの上限がある。

v0.9と同じデータベース構造を使う。新版の登録を行うと旧版の計算核はそのイベントを再生できないため、更新前にバックアップを取得し、UI、サーバー、計算核を一緒に更新する。

## 最適化の比較 API の受入条件

ルートは `/api/v1/boards/{name}`。`name` は `tiny` または `factory`。認証は Bearer ヘッダー。入力の詳細は [ローカル API 仕様](http://127.0.0.1:8000/docs) にある。

|操作|内容|
|---|---|
|GET ルート|版、設備停止を含むモデル、確定案、利用者の権限を返す。|
|POST /proposals|版を検査して Rust で計算する。保存直前にも版を調べる。|
|GET /proposals/{id}|案の起点、提案者、条件、計算結果を参照する。|
|PUT /calendar|停止一覧を置換。固定と衝突したら拒否。成功時に版を上げ既存案を無効にする。|
|POST /publish|計算条件から再現し、案の所属・版・結果を照合。版を条件にした更新と履歴記録を同一トランザクションで行う。|
|GET /history|直近 50 件の変更者、理由、時刻、確定案 ID、停止一覧を返す。|

古い版を指定した更新は HTTP 409。競合した場合の自動再試行は行わない。再照合してから採用する。

## 結合試験

`server/requirements-test.txt` をインストールし、試験専用 DB を示す `APS_TEST_DSN` を設定する。試験用ロールには専用スキーマの作成権限が必要。各テストでランダムな名前のスキーマを作成し、自分が作成したスキーマだけを終了時に削除する。

```sh
python -m unittest discover -s server_tests -v
```


## v0.25.4　製造記録の容量と基準計画の確定

[容量の計算と保存手順](history-capacity.md)を参照。応答の `capacity` と `calculation` はサーバー側で算出する。着手または計画変更によって進行中の完了枠を確保できなくなる場合、HTTP 422 で拒否し、挿入と更新番号をロールバックする。

起動時に `aps_issue_calculation` を追加する。事前にDBをバックアップし、追加テーブルの作成権限と `aps_event` への参照権限を確認する。新しい基準計画の確定だけで更新番号に結び付けて記録する。従来の操作に計算版を付け直さない。分割した記録はDBの復旧、承認者の移行、要求番号の引継ぎには使えない。

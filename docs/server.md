# 共有版の起動と検証

開発対象はサンプルの 2 計画。設備停止を共有し、サーバーで端末の案を再計算して確定する。実際の製造指示や設備制御は行わない。データは専用の空の PostgreSQL データベースで試す。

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

[ローカル画面](http://127.0.0.1:8000/) で接続キーを入力し「共有版を開く」を押す。「3 方式を比較」で選んだ案を「表示案をサーバーで照合」する。確定理由を入力して確定し、別画面で「最新版を取得」を押す。

停止条件を変更するには理由を入力し、「停止を設定」から追加または解除する。停止変更後の既存の確定案は履歴から参照でき、最新の表示は未確定に戻る。競合が表示された場合は手元の試算を必要に応じて JSON に保存し、最新版を取得した上で調整し直す。

## 4. 運用の境界

- 接続キーは利用者ごとに別の 32 文字以上のランダムな英数字を発行する。サーバー側の `APS_USERS` は利用者識別名をキーとし、各値に `role` と `token` を持つ JSON オブジェクト。端末での保管はページのメモリ内に限る。
- `viewer` は閲覧、`planner` は計画照合と停止更新、`publisher` はそれらに加えて確定を許す。承認者と作成者の職務分離は未実装。
- 起動既定値はループバック。LAN 試行には社内管理の TLS 終端、アクセス制限、接続キー更新と失効、DB バックアップと復元試験を別途用意する。画面は HTTPS またはループバック接続時に共有欄を表示する。サーバーに再計算を依頼できるのは登録された利用者だけ。
- 画面は手動更新。実績連携、複数日シフト、履歴保管期限、部品・原料の予約、品質保留、SSO は未実装。実データを公開リポジトリやテスト環境へ入れない。

## API の受入条件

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

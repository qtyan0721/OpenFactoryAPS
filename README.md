# OpenFactoryAPS

**Rust と WebAssembly で動く生産スケジューラ　v0.8.0**

Rust で設備別の日程を作り、手動案、遺伝的アルゴリズム（GA）、焼きなまし法（SA）、GA と SA の併用を比較する設計試作。データはすべて架空。実設備への指示と実績登録は対象外。

![設備停止を反映した生産日程ボード](docs/board.png)

## 共有版

[サーバーの起動と検証](docs/server.md) に沿って FastAPI と PostgreSQL を用意すると、複数のブラウザから同じ計画版を閲覧できる。照合した案の確定と設備停止の更新には版の一致が必要。更新履歴から担当者、理由、停止一覧を追跡できる。

[開発計画](docs/roadmap.md) には現場試行までの未実装項目と受入条件を記載した。

## Windows x64 の動作確認用ファイル

[GitHub Actions](https://github.com/qtyan0721/OpenFactoryAPS/actions/workflows/check.yml) の main ブランチで成功した実行を開き、Artifacts の **OpenFactoryAPS-Windows-x64** を取得する。展開後に `OpenFactoryAPS.html` を開くとオフラインで試せる。実行ファイルはコマンドライン用。テスト用の未署名ビルドで、保存期間は 30 日。使い方は [Windows 向け手順](docs/windows.md) を参照。

## 手元で試す

`app/index.html` を直接開くと、JavaScript の参照実装で動く。下の手順で作る `dist/board.html` は単体で開ける。通常は Rust から生成した WebAssembly で計算し、ブラウザが読み込めない場合は JavaScript に切り替わる。現在の実行方式は比較表の上部に表示する。

1. 「3 方式を比較」を押す。表の行を選択して日程を切り替える。
2. 設備別と製番別を切り替え、作業を選ぶ。設備別でバーを左右に移すと段取りを含む開始下限を変えられる。右欄の時刻や優先順での変更も可能。
3. 「全列挙と照合　5 製番」を選択する。初期条件の最良順は A → C → B → D → E。全列挙は先頭固定の 24 順列を調べる。
4. 「停止を設定」で設備と停止時間を選び、バーと日負荷の変化を確認する。
5. 「比較結果を保存」で表示用の全案を JSON に保存する。再起動後の読み戻しは未対応。

## ビルドと検査

Rust 安定版と Node.js 24 を使用。Rust のビルド環境がある Windows の PowerShell または Linux シェルで、リポジトリの直下から実行する。初回は依存物を取得する。Web 画面のための npm パッケージは不要。

```sh
rustup target add wasm32-unknown-unknown
cargo fmt --all --check
cargo test --locked
cargo build --release --locked
cargo run --release --locked -- examples/factory.json
cargo build --locked --profile web -p schedule-browser --target wasm32-unknown-unknown
node scripts/build.mjs
node --test
node scripts/bench.cjs
```

`cargo run` の引数を省くと、標準入力から JSON を 1 件読み、結果 1 件を標準出力に返す。エラー時は標準エラーと終了値 2。Windows では `target/release/schedule-core.exe` がネイティブ実行ファイル。2 種のビルドがそろうと、Node.js テストがネイティブ、WebAssembly、参照実装の 104 条件を突き合わせる。欠けていると比較テストをスキップする。CI は欠落を失敗扱いにする。

## 構成

|場所|役割|
|---|---|
|`src/lib.rs`|入力検査、先行関係の検査、共通の日程生成、評価|
|`src/search.rs`|順序交叉、交換・挿入、設備変更、焼きなまし、全列挙|
|`src/main.rs` と `browser/`|同一ライブラリを CLI と WebAssembly から呼ぶ|
|`app/`|画面、照合用 JavaScript、Rust との受け渡し|
|`examples/` と `tests/`|合成入力、受入例、エラーと再現性の試験|
|`scripts/`|単独 HTML の生成、計算時間の測定、独立した制約検査|
|[入力と評価](docs/contract.md)|入力の制限と評価順、試作の対象外|
|[試験記録](docs/validation.md)|数値の読み方、既知の限界、実運用までの試験|

## 開発とライセンス

[Apache License 2.0](LICENSE) で公開する。依存ライブラリの表示は [第三者ライセンス](THIRD_PARTY_NOTICES.txt) に収録。変更は [開発手順](CONTRIBUTING.md) に従い、再現用データには架空の値だけを使用する。

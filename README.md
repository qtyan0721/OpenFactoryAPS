# OpenFactoryAPS

**工程マスタ、設備別の生産計画と製造履歴　v0.18.0**

Rust の計算ライブラリを単体 HTML では WebAssembly、共有版ではサーバー上の実行ファイルとして使用する。架空の線材、エピ成長、チップ化、組立、検査を1つの計画で試せる。現場導入前の試作。

## 複数注文をまとめて切り、材料歩留まりと納期を比較する

右上の「取り合わせサンプル」→「取り合わせを比較」を押す。1芯の制御線4巻から、注文3件に必要な合計2,200 mmを切り出す。巻ごとの切断位置、残材、注文の完了時刻を見て採用案を選び、「この案を一括登録」で材料を予約する。注文は Excel の4列からも貼り付けられる。

|試算案|実質歩留まり|材料ロス|保管残材|納期遅れの合計|
|---|---:|---:|---:|---:|
|材料優先|98.21%|40 mm|0 mm|10分|
|総合|96.92%|70 mm|930 mm|2分|
|納期優先|95.86%|95 mm|1,000 mm|0分|

実質歩留まりは注文材を、保管残材を除く投入長で割った値。総合案は遅れ1分をロス5 mmに換算した初期設定での結果。設定値を変えて比較できる。候補を絞る探索のため、大域最適は保証しない。

![総合案での注文3件の完了と2巻の切断位置](docs/cutting18.png)

[操作と評価方法](docs/cutting.md)　／　[試算入力](examples/cutting.json)　／　[設計レビューと異常系試験](docs/design-review-v0.18.md)

## 装置の基板だけを交換し、使用先を追う

右上で「組立・修理サンプル」を選ぶ。「個体組立」から装置 SYS-1001 の位置2だけを外し、保留にした基板 PCB-0742 を代替品 PCB-0801 に交換する。ハーネスとケースは取付を維持する。「部品の影響先」で端子 `PIN-A#1` を検索すると、下位のハーネスと上位の装置を同時に確認できる。「部品の過不足」では別の製番 WO-202 に不足する基板1個を表示する。

![装置の構成、ハーネスの線材と端子、基板のシリアル](docs/assembly17.png)

[操作とデータ仕様](docs/service.md)　／　[交換の入力例](examples/repair.json)　／　[独立レビューと修正記録](docs/design-review-v0.17.md)

## 逆巻きした束から中央の試験片を切り出す

「線材・組立サンプル」→「線材管理」で「例を入力　逆巻き」を押す。試算、登録、着手、良品判定、完了の順に進めると、次の入力例が現れる。1,195 mmの束を反転し、中央から500 mmを抜き取り、収縮後の490 mmを再切断する。

|加工|確認できること|
|---|---|
|逆巻き|使用済みの部分を残し、未使用部分だけを新しい向きで次工程へ渡す。|
|区間切出し|190 mmの残材、刃幅5 mm、試験片500 mm、刃幅5 mm、495 mmの残材を芯線別に追う。|
|長さ補正|元巻で500 mmの範囲が現物の490 mmに対応する。現物を245 mm使うと元巻では250 mmに相当する。|
|残材検索|必要長・品目・芯数・刃幅を指定し、連続して取り出せる良品を比較する。|

[線材加工の操作ガイド](docs/wire.md)　／　[4工程の入力例](examples/wire.json)　／　[Windows用試験ビルド](https://github.com/qtyan0721/OpenFactoryAPS/actions/workflows/check.yml)

## 束線の切断位置から、部品交換後の製品をたどる

「線材・組立サンプル」→「線材管理」で赤線 RED-01 を開く。10,799 mm は組立品 SN-1001、10,800 mm は切断ロス、10,805 mm は残材 C1-2 に該当する。芯線が2本でも切断した束の長さは 800 ＋ 5 ＋ 1,195 ＝ 2,000 mm になる。

![元巻の位置から製品、切断ロス、残材を照会](docs/reel.png)

「個体組立」で SN-1001 の分解を指示し、回収した芯線を再使用して端子Aを許可済みの端子Bに交換する。分解と再組立を設備計画に入れ、取付位置ごとに交換前後の部品と使用理由を照合できる。

![同じ個体番号に初回組立、分解、再組立の記録が残る](docs/assembly.png)

[線材・組立の操作ガイド](docs/tracking.md)　／　[入力例](examples/line.json)　／　[設計と画面のレビュー記録](docs/design-review-v0.15.md)

## 複数のウェハを同じ炉で処理する

「着手前サンプル」→「炉ラン」→「レシピを登録」→「割付を試算」で、異なる2ロットを同時に処理する場合の設備負荷と後工程の完了時刻を比較できる。架空の例では、成長炉の負荷は120分から60分に、最終検査の完了は11:10から10:45に変わる。

「このランを登録」で1回の処理としてガントに反映する。ウェハごとの投入ロット、製番、搭載位置、出力ロット、良品・保留・不良の判定は個別に残る。

[レシピ、ラン編成と実績入力の手順](docs/furnace.md)　／　[計算例](examples/furnace.json)　／　[試験記録](docs/validation.md)

![同時処理する2枚の投入元とウエハ別判定](docs/furnace.png)

## 点検日と特急品が重なったときの計画を試す

「着手前サンプル」→「計画条件」→「点検と特急の例を試す」→「条件を保存して再計算」→「生産計画」→「4案を比較」と進む。初期状態のサンプルでは、代替設備で先に特急の E2 を処理し、E1 の前に15分の段取りを入れる。方式ごとに遅れ、未割付、段取り、完了時刻を確認できる。

[計画条件の設定と制限](docs/capacity.md)　／　[再現用の入力](examples/shifts.json)　／　[設計レビューと回帰試験](docs/design-review-v0.11.md)

![代替設備に割り付けた特急品と段取り](docs/capacity.png)

## Excelから計画を作る

単体HTMLで「新規データ」→「Excel取込」→「ひな形で試す」→「登録前に確認」と進む。空データでは製造指示1件から2セット、計14作業の予定を確認できる。「確認した内容を登録」で作業と材料予約を一括登録する。再度同じファイルを選んでも二重に予約しない。

[取込手順と部品表の仕様](docs/catalog.md)　／　[入力用ブック](examples/import.xlsx)　／　[同じデータの計算例](examples/import.json)

![工程経路から展開した設備別ガント](docs/workshop.png)

## 製造管理を試す

[操作手順とデータ仕様](docs/manufacturing.md) に沿って、実績入りサンプルの成長炉 E2 の見込を 11:30 に変更すると、最後の検査 Q2 の完了が 12:00 から 12:40 に移る。画面上部で「新規データ」に切り替えると、自分で工程から登録できる。

- 工程マスタを改訂しても、旧版の履歴を保持する。未着手作業の版、投入ロット、開始下限、期限を個別に変更できる。
- 製造履歴で投入元と使用先をたどる。集合・解束では元の芯線を識別する。
- 着手、完了見込、出力ごとの良品・保留・不良を反映して再計算する。良品が足りない後工程は確定を止め、保留の判定後に再計算する。
- 端末版は変更をブラウザに保存し、JSON で退避・復元できる。共有版は PostgreSQL に変更者と操作を記録する。

## Windowsで試す

[検証ビルド](https://github.com/qtyan0721/OpenFactoryAPS/actions) の main 成功分から `OpenFactoryAPS-Windows-x64` を取得し、展開後に `OpenFactoryAPS.html` を開く。単体版はブラウザで動作する。[同梱内容と利用手順](docs/windows.md) を参照。

## 共有版

[サーバーの起動と検証](docs/server.md) に沿って FastAPI と PostgreSQL を用意すると、同じ工程・実績・履歴を複数端末から扱える。更新時にサーバーの版と照合し、古い画面からの上書きを拒否する。

[開発計画](docs/roadmap.md) には現場試行までの未実装項目と受入条件を記載した。

## Windows x64 の動作確認用ファイル

[GitHub Actions](https://github.com/qtyan0721/OpenFactoryAPS/actions/workflows/check.yml) の main ブランチで成功した実行を開き、Artifacts の **OpenFactoryAPS-Windows-x64** を取得する。展開後に `OpenFactoryAPS.html` を開くとオフラインで試せる。実行ファイルはコマンドライン用。テスト用の未署名ビルドで、保存期間は 30 日。使い方は [Windows 向け手順](docs/windows.md) を参照。

## 最適化の比較

単体 HTML から「最適化の比較」を押すと、段取り、設備停止、代替設備、手動調整のある独立した例題を試せる。製造管理画面とはデータと接続が別になっている。ソースの `app/index.html` を直接開いた場合、または WebAssembly が使用できない場合は、この比較画面だけが JavaScript で動く。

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
cargo run --release --locked -- examples/cutting.json
cargo run --release --locked -- examples/shifts.json
cargo run --release --locked -- examples/import.json
cargo run --release --locked -- examples/replan.json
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
|`src/production/cutting.rs`|注文別の取り合わせ、日程評価、巻の一括予約と取消|
|`src/production/capacity.rs`|設備別勤務帯、非稼働時間、固定予約と段取り、資格者・治工具の同時割付|
|`src/production/catalog.rs`|品目・設備・版指定経路、材料所要量、製造指示の展開|
|`src/production.rs`|工程版・ロット・実績の再生、再計画、保留判定|
|`src/lib.rs`|入力検査、先行関係の検査、共通の日程生成、評価|
|`src/search.rs`|順序交叉、交換・挿入、設備変更、焼きなまし、全列挙|
|`src/main.rs` と `browser/`|同一ライブラリを CLI と WebAssembly から呼ぶ|
|`server/`|共有版の認証、PostgreSQL の更新履歴と版の照合|
|`app/`|画面、照合用 JavaScript、Rust との受け渡し|
|`examples/` と `tests/`|合成入力、受入例、エラーと再現性の試験|
|`scripts/`|単独 HTML の生成、計算時間の測定、独立した制約検査|
|[入力と評価](docs/contract.md)|入力の制限と評価順、試作の対象外|
|[試験記録](docs/validation.md)|数値の読み方、既知の限界、実運用までの試験|

## 開発とライセンス

[Apache License 2.0](LICENSE) で公開する。依存ライブラリの表示は [第三者ライセンス](THIRD_PARTY_NOTICES.txt) に収録。変更は [開発手順](CONTRIBUTING.md) に従い、再現用データには架空の値だけを使用する。

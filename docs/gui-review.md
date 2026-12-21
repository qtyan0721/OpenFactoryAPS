# 生産計画の設計レビューと品質確認

[公開仕様・操作手順](gui-planning.md) ・ [GUIの開発計画](gui-roadmap.md) ・ [PR #5 の検査結果](https://github.com/qtyan0721/OpenFactoryAPS/pull/5)

## 対象と判断

GUI担当の自己レビュー。起点は v0.24.1 と製品方針を含む `d9e4017`。作業途中で [履歴保護の修正 #8](https://github.com/qtyan0721/OpenFactoryAPS/pull/8) が main に入ったため、`f4c5c1a` を反映した。続いて本開発 #4 の統合後に v0.25.0（`cff3de5`）を取り込み、製番と指示番号が違う場合の誤表示を修正。最終の対象SHA、実行結果と未検証範囲は PR に記録する。公開する入力はすべて架空。

| 観点 | 設計判断 | 検査方法 |
|---|---|---|
| 確定の単位 | 検索条件、選択、ガントの表示本数を確定範囲と混同しない。確認の一覧と確定要求に同じ未着手配列を使い、一覧だけを条件不一致順に並べる | 0、2、4、14件一致の検索と納期超過の絞り込み。上下分割と複数の担当区間で件数と元の予定順を検査 |
| 新旧製品の混在 | 製番と指示番号を区別し、現行作業の工程版を使う | 指示 NEW の検索で、条件不一致の OLD-1-A は H101・FIT 第1版、一致する NEW-1-A は H102・FIT 第2版。両方を含む全4件を確認して戻る |
| 操作の取消 | 確認中は背面の生産計画を操作できない。初期フォーカスを「戻る」に置く。確定ボタンによる送信だけを受理する | Esc、初期位置での Enter、「戻る」を使い、操作履歴・検索条件・フォーカスを照合 |
| 試算と実績 | 試算の破棄を明示。納入遅れは製番単位、完了差は作業単位で表示 | 試算を残して戻る操作と現行計画の全件確定。エンジンが返す未着手作業の時刻・設備・担当などを保存後の全明細と比較。既着手と完了を除外 |
| 表示 | 生産計画用のCSS変数で文字、余白、操作領域を変更。表示設定は業務記録から分離。ガントの時間位置と行の高さは固定 | 3設定と5画面幅で見出し、ボタン、入力中の開始下限・特急、作業バー位置、再表示、保存失敗を検査 |
| 権限・競合 | 既存の管理・確定権限、未割付、見込、版番号、保存処理を維持。画面に出す製番、設備名などをエスケープ | 空データ、遅れて確定した別画面、共有APIの模擬応答で4権限と HTTP 409 を検査 |
| 自力での設定 | 専用AI、外部通信、追加ライブラリを要求しない | 画面と[架空の操作例](gui-planning.md)を突き合わせ、端末版で外部リクエストとブラウザ例外を監視 |

## 回帰試験の再現

旧配布版を初期状態で開き、人員最適化・交替勤務サンプルで `ZZZ` と検索すると表示は0件。「表示中」と案内する確認を受け入れると14件が保存される。この差は誤操作の原因になる。GUI開発版では条件不一致の14件を表示し、初期状態で Enter を押しても履歴は増えない。明示的に全件を選ぶと元の14件が登録される。

リポジトリ直下で[ビルド手順](../README.md)に従い、次を実行する。Python の画面試験には Playwright と Chromium が必要。標準以外のブラウザを使う場合は実行ファイルを `APS_CHROMIUM` で指定する。

```sh
cargo test --locked
cargo build --locked --release
cargo build --locked --profile web -p schedule-browser --target wasm32-unknown-unknown
node scripts/build.mjs
node --test
python3 scripts/check-gui.py
python3 scripts/check-planning.py
python3 scripts/check-gantt.py
python3 scripts/check-workforce.py
python3 scripts/check-capacity.py
python3 scripts/check-furnace.py
```

- [自動試験](../tests/plan-display.test.js) と [Linux のブラウザ試験](../tests/browser.test.js) は通常の CI に含める。画面の詳細は [GUI試験](../scripts/check-gui.py) を別途実行する。対象の HTML を引数で指定できる。
- 共有版のGUI試験は模擬通信。データベースの実際の更新競合、Windows 11 実機の拡大率、現場担当者が初見で操作する際の所要時間は別途確認する。ブラウザの幅を変える試験だけで実機検証を代替しない。
- 統合時は [本開発 #4](https://github.com/qtyan0721/OpenFactoryAPS/pull/4) の工程版、経路・BOM、[QA06](https://github.com/qtyan0721/OpenFactoryAPS/pull/6) と [QA07](https://github.com/qtyan0721/OpenFactoryAPS/pull/7) の Excel 取込を保持する。各担当の変更後に再度合流を検査する。

## 業務ビューの設計レビュー

対象は GUI 第4段階の開発版。[操作例](gui-planning.md#業務ビュー) ・ [単体試験](../tests/board-views.test.js) ・ [実画面の操作試験](../scripts/check-board-views.py)

| 観点 | 判断と確認手順 |
|---|---|
| 表示と計画の分離 | ガントの表示だけを再描画する。計算・試算・保存コマンドを発行しない。閲覧専用の旧記録で「生産計画」に切り替えても確定ボタンは無効で調整欄が出ないことを確認。 |
| 表示で入力が消える不具合 | 修正前の `65439db` で、移動量17分、開始下限11時32分、特急ありの状態から「表示」を押すと30分、8時、特急なしに戻ることを再現。表示を変える同期描画だけに入力の引継ぎを限定し、他作業・更新後の再読込へ持ち越さない。 |
| 共有端末 | `OpenFactoryAPS.board.views.v1` の保存・削除前に、開いた時点での保存文字列と再照合する。複数タブで変更を検知したら拒否。完全に同時の書込みを排他する仕組みは持たない。初期化はこのキーと基本表示・密度・共通寸法の3キーに限定。 |
| 入力の信頼境界 | 候補値、真偽値、比率25～75、拡大0～4、行高44～120、左列92～360の範囲と型を確認。名前は文字列としてエスケープする。破損・容量不足では成功を表示しない。 |
| フォーカス・一時表示 | ダイアログ中は背景操作を止める。Escで閉じて「業務ビュー」へ戻る。一時検索中は切替を無効にする。未反映の試算を残す。 |

ビルド後に `node --test tests/board-views.test.js tests/plan-display.test.js` と `python3 scripts/check-board-views.py` を実行する。後者は Playwright と Chromium を使用し、必要なら `APS_CHROMIUM` に実行ファイルのパスを指定する。Windows と Linux の `tests/browser.test.js` でも、入力保持、3種の切替、保存・再適用、初期化を確認する。実際の操作時間や Windows 11 の画面拡大は実機で別に確認する。

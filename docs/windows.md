# OpenFactoryAPS for Windows x64

## v0.25.4 の記録保全を試す

「保存・接続」で完了用に確保した件数・バイト数を確認する。「分割保存の準備」から全ファイルを保管し、別の環境で同じ対象を選び、「記録を読込」でまとめて選択する。[復元前の確認と対応範囲](history-capacity.md)

## v0.25.3 の承認と部品表を試す

ZIPを新しいフォルダーに展開し、OpenFactoryAPS.html をEdgeまたはChromeで開く。旧版で保存した記録は先に「保存・接続」から書き出す。「改訂承認・多階層BOMサンプル」で R002 に判定理由を入れ、承認後「多階層BOM」で HAR 第2版を選ぶ。10セットの不足は圧着端子5個と防水栓2個。端末版は単独で操作できる。別担当者による承認と同時編集には別途共有サーバーが必要。

[手順と一括設定の例](master-lifecycle.md) ・ [試験範囲](design-review-v0.25.3.md) ・ [ガントの位置検索](gui-gantt.md) ・ [前後工程の表示とドラッグ中の納期試算](gui-gantt-explore.md)

## v0.25 の工程版とBOMを試す

ZIPを新しいフォルダーに展開して `OpenFactoryAPS.html` を開き、右上で「新旧製品の併産・BOM改訂サンプル」を選ぶ。「経路・BOM」で10セットを指定し、第2版で変わった材料を確かめる。PowerShellでは `.\schedule-core.exe examples\revisions.json` でも計算できる。試作・未署名。利用企業のデータはサンプルに含まない。

[操作手順と設定仕様](revisions.md) ・ [試験範囲](design-review-v0.25.md) ・ [開発計画](roadmap.md)

旧版では更新前に「保存・接続」で記録をファイルに保存する。ブラウザーやHTMLの置き場所によって保存領域が異なる。新しいHTMLで同じデータ領域を選び、記録を読み込んで照合する。新版の記録を旧版に戻すことは保証しない。共有版はサーバーと全端末を同時に更新する。

## v0.24 の人員配置を試す

ZIP を新しいフォルダーに展開し、`OpenFactoryAPS.html` を Edge または Chrome で開く。「人員最適化・交替勤務サンプル」を選び、人別ガントの P03 の2台監視と P05・P06 の共同作業を見る。「人員案を比較」→「4通りを比較」で納期と残業費を確認する。「交替勤務・残業」では指定日の交換相手を探索できる。

[手順と評価額の内訳](workforce.md)　／　[設計レビュー](design-review-v0.24.md)　／　[開発ロードマップ](roadmap.md)

PowerShell から `.\schedule-core.exe examples\workforce.json` を実行して同じ条件を再計算できる。試行用の未署名ビルド。旧版は更新前に「保存・接続」で記録を保存する。共有版のサーバーは別途構築する。

## v0.23 の人別ガントを試す

ZIP を新しいフォルダーに展開し、`OpenFactoryAPS.html` を Edge または Chrome で開く。右上で「人員配置・勤務帯サンプル」を選び、「生産計画」→「人別」→「人員負荷」を見る。「上下分割」で下段を設備別にし、「工程待ち」を押す。登録順で H104 のコネクタ組付は P02 が組立台 02 で13:30から担当する。[担当の変更・一括移動の手順](gantt.md) を参照。

PowerShell で `.\schedule-core.exe examples\staff.json` を実行すると同じ40作業を再計算できる。更新前に旧版の「保存・接続」で記録を保存する。別のフォルダーで開くときは同じサンプルを選んで復元する。共有版はサーバーと各端末を同時に v0.24 に更新する。

## v0.22 の納期回復案を試す

ZIP を新しいフォルダーに展開し、`OpenFactoryAPS.html` を Edge または Chrome で開く。「納期回復・8製番サンプル」を選び、「登録順」で「納期回復案」→「ガントで比較」を押す。基準計画は灰色、振替案は緑の細線、中央の作業バーは現在の予定を示す。「比較表へ」で納入見込の差を確認し、保存する場合だけ「選択案を反映」を押す。詳しくは [表示と計画調整の手順](planning.md) を参照。

コマンドラインの例は `.\schedule-core.exe examples\dispatch.json`。40作業で、`delivery.orders` の H104、H105、H106 の `margin` はそれぞれ -25、-45、-10 分。端末版のデータはブラウザーに保存する。旧ファイルで「保存・接続」から記録を保存しておくと、別の保存場所へ移った場合も同じサンプルを選んで復元できる。

## v0.21 の納期影響を試す

ZIP を新しいフォルダーに展開し、`OpenFactoryAPS.html` を Edge または Chrome で開く。右上で「入荷遅れ・納期サンプル」を選択し、「＋2時間で試算」を押す。計算方式が登録順のとき、H101 は90分遅れ、H102 は35分遅れ、H103 は余裕0分。試算だけなら記録は変わらない。

[入荷・納期の確認手順](delivery.md) と [設計レビュー・品質保証](design-review-v0.21.md) を参照。PowerShell から `.\schedule-core.exe examples\delivery-delay.json` でも計算できる。旧版は「保存・接続」から記録を保存し、データ領域やファイルの場所が変わったときは同じ初期データに読み込む。共有版はサーバーと端末を同じ版に更新する。

## 材料所要量を計算する

ZIP を新しいフォルダーに展開し、`OpenFactoryAPS.html` を Edge または Chrome で開く。単体版はオフラインで動き、Python のインストールも不要。右上から「材料所要量サンプル」を選び、赤線の手配案 2,000 mm と端子の手配案 10個ずつ2件を確認する。

[所要量の計算例・受入手順](mrp.md) と [設計レビュー・品質保証](design-review-v0.20.md) を参照。予定分は「入荷管理」で受け入れる。通常受入や Excel 取込は入荷予定を消し込まない。

旧版は「保存・接続」から記録を保存しておく。保存場所が変わった場合は新版で同じ初期データを選んで記録を読み込む。共有版はサーバーと端末版を同時に更新する。

## v0.19 の費用比較を試す

ZIP を新しいフォルダーに展開し、`OpenFactoryAPS.html` を Edge または Chrome で開く。右上で「費用・複数切断機サンプル」を選び、「取り合わせを比較」を押す。費用最小の2台案は6,390.25円、基準機だけの案は6,490.25円。「全注文が納期内で、既存作業の遅れが増えない案に絞る」に切り替えて再計算すると、基準機だけの案は6,767.50円に変わる。

[費用と設備の設定手順](cut-cost.md) を参照。単価と設備時間は例。旧版を利用中の場合は「保存・接続」から記録を退避し、新版の同じ初期データで読み込む。共有版はサーバー側も同時に更新する。

## v0.18 の線材取り合わせを試す

ZIP を新しいフォルダーに展開し、`OpenFactoryAPS.html` を Edge または Chrome で開く。単体版には Python のインストールやネットワーク接続は不要。右上の「取り合わせサンプル」で「取り合わせを比較」を選ぶ。3案から総合を選ぶと、ロス70 mm、納期遅れ2分となる。保管残材を除いた実質歩留まりは96.92%。換算値を変えて再計算するか、「この案を一括登録」で2巻を予約して実績を登録できる。

[試算・実績登録・Excel 貼り付け](cutting.md) と [設計レビュー・異常系試験](design-review-v0.18.md) を参照。旧版を使っている場合は、先に「保存・接続」から履歴を退避する。

## v0.17 の組立・修理を試す

ZIP を新しいフォルダーに展開し、`OpenFactoryAPS.html` を Edge または Chrome で開く。右上の「組立・修理サンプル」を選び、「個体組立」で SYS-1001 の位置2の基板を交換する。操作の詳細は [部分分解と影響先の手順](service.md)、検証内容は [設計と画面のレビュー](design-review-v0.17.md) を参照。サンプルは架空。社内共有には別途サーバーが必要。

## 逆巻きと中抜きを試す

新しいフォルダーに展開し、`OpenFactoryAPS.html` を Edge または Chrome で開く。「線材・組立サンプル」→「線材管理」で「例を入力　逆巻き」を押す。1工程ずつ試算、指示登録、着手、出力判定と完了を行う。[4工程の手順と元巻座標の照合表](wire.md) を参照。

初回に既存データを移す場合は旧版の「保存・接続」から記録を退避する。新版で同じ初期データを選んで読み込む。更新後の記録に新しい操作が入ると旧版では再生できない。

## 線材を追跡し、組立品の端子を交換する

ZIP を新しいフォルダーに展開し、`OpenFactoryAPS.html` を Edge または Chrome で開く。右上で「線材・組立サンプル」を選ぶ。「線材管理」で RED-01 の 10800 mm を検索すると切断ロス、10805 mm なら残材が表示される。「個体組立」では SN-1001 の分解と端子交換を試せる。[操作ガイド](tracking.md) と [設計レビューの記録](design-review-v0.15.md) を同梱した。

## 2枚を同じ成長炉で処理する

ZIP を新しいフォルダーに展開し、`OpenFactoryAPS.html` を Edge または Chrome で開く。「着手前サンプル」→「炉ラン」→「レシピを登録」→「割付を試算」と進む。2ロット分の負荷が120分から60分に変わる。「このランを登録」で運転管理へ進む。詳しくは [炉ランの編成とウェハ追跡](furnace.md) を参照。

次の点検・特急の例を試す場合は編成前の状態を使う。試行後に初期状態に戻すときは、記録を保存してから「保存・接続」で対象データのみを初期化する。

## 計画画面を試す

1. ZIP 全体を新しいフォルダーに展開する。
2. `OpenFactoryAPS.html` を Edge または Chrome で開く。サーバーへの接続やソフトウェアの追加は不要。
3. 「着手前サンプル」→「計画条件」→「点検と特急の例を試す」→「条件を保存して再計算」と進み、「生産計画」で「4案を比較」を押す。詳しくは [計画条件](capacity.md) を参照。
4. Excelから計画を作る場合は「新規データ」に切り替える。「Excel取込」から「ひな形で試す」を押すか、同梱のブックを開く。詳しくは [Excel取込と経路の登録](catalog.md) を参照。
5. 「実績入りサンプル」の成長炉 E2 を選び、「作業・実績を開く」で完了見込を 11:30 に変更する。再計算後に Q2 の完了見込が 12:40 になれば成功。詳細は [製造管理の試行手順](manufacturing.md) を参照。
6. ブラウザ内の記録は「保存・接続」から JSON に保存できる。再読込時は同じ初期データを選択する。
7. 「最適化の比較」は別の例題。設備停止、段取りを含む案を「3 方式を比較」で試算する。比較結果のファイルは製造管理用の記録とは別形式。

## 計算核を単独で試す

コマンドライン用の `schedule-core.exe` を同梱する。HTML の閲覧だけなら実行する必要はない。PowerShell を展開したフォルダーで開いて実行する。

```powershell
.\schedule-core.exe examples\mrp.json
.\schedule-core.exe examples\cutting-cost.json
.\schedule-core.exe examples\cutting-stock.json
.\schedule-core.exe examples\cutting.json
.\schedule-core.exe examples\wire.json
.\schedule-core.exe examples\service.json
.\schedule-core.exe examples\repair.json
.\schedule-core.exe examples\line.json
.\schedule-core.exe examples\furnace.json
.\schedule-core.exe examples\shifts.json
.\schedule-core.exe examples\import.json
.\schedule-core.exe examples\replan.json
.\schedule-core.exe examples\factory.json
.\schedule-core.exe examples\tiny.json
```

成功時は JSON を返す。mrp の `mrp.items.RED.suggested` は2000、`mrp.items.TERM.suggested` は20。cutting-cost の先頭案の `plan.estimate.total` は6390250（0.001円単位）。cutting-stock は4巻を登録し、cutting は `cutting.choices` に総合・材料優先・納期優先の3案を返す。service は P1 の基板が EXT:PCB-0742、repair は B1 で EXT:PCB-0801 に交換され、D1-2 で旧基板1点が保留になる。wire の END1-1 は現物長245 mmで赤線の元巻範囲は11,555以上11,805未満となる。line の `state.tracking` では、残材 C1-2 の赤線は10,805 mmから始まり、個体 SN-1001 の初回組立 A1 の端子は PIN-A#1 になる。furnace は E1 と E2 の a が0、b が60で、Q2 の b が165。shifts は E2 の lane が7、E1 の setup が15、Q2 の b が275。import は14作業で、登録順での最終完了は始業190分後となる。replan は schedule 内の E2 の b が 210、Q2 の b が 280 になる。以下の指標は残りの2つの例題に対応する。`score` の順は納期超過件数、遅れ合計分、段取り分、変更工程数、始業から最終完了までの分。初期データの期待値は factory が `[0,0,35,9,410]`、tiny が `[0,0,30,4,125]`。読めない入力や制約違反は標準エラーへ出力する。

## 開発者向けの画面試験

Windows 11 ではソース一式を用意し、リポジトリの README に従い WebAssembly をビルドする。続いて PowerShell で次を実行する。配布 ZIP を通常利用する場合、この作業は不要。

```powershell
node scripts/build.mjs
node --test tests/browser.test.js
```

標準のインストール先とユーザー別のインストール先から Chrome と Edge を探し、検出したブラウザーごとに一時プロファイルで画面を操作する。どちらも見つからない場合は失敗する。独自の場所にあるブラウザーを単独で検査する場合は、実行前に環境変数 `APS_CHROMIUM` に実行ファイルのフルパスを設定する。

各ブラウザーの 1366 px と 390 px の両方で `APS_OK` が表示され、失敗とスキップが 0 件であることを確認する。Windows CI は Chrome と Edge の両方を必須とする。実機受入では Windows 11 のバージョン、ブラウザー名と版、表示倍率を記録し、日本語入力とタッチ操作も確認する。

## 配布の範囲

この試験ビルドは x64 用。コード署名と Windows 11 実機での受入は未実施。組織のソフトウェア利用基準に従う。`BUILD.txt` に対象コミット、`SHA256SUMS.txt` に各ファイルのハッシュを記録する。データは架空。製造指示の発行や実設備の操作には使用しない。

[ソースと共有版の起動手順](https://github.com/qtyan0721/OpenFactoryAPS) は GitHub を参照。サーバーを含む構成では別途 Python と PostgreSQL が必要。

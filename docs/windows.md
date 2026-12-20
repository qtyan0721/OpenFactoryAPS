# OpenFactoryAPS for Windows x64

## 計画画面を試す

1. ZIP 全体を新しいフォルダーに展開する。
2. `OpenFactoryAPS.html` を Edge または Chrome で開く。サーバーへの接続やソフトウェアの追加は不要。
3. 「3 方式を比較」で候補を計算する。「停止を設定」で設備停止を加え、日負荷と納期がどう変化するかを見る。
4. 「比較結果を保存」で JSON を保存する。ローカル版では再読み込みすると試算は消える。

## 計算核を単独で試す

コマンドライン用の `schedule-core.exe` を同梱する。HTML の閲覧だけなら実行する必要はない。PowerShell を展開したフォルダーで開いて実行する。

```powershell
.\schedule-core.exe examples\factory.json
.\schedule-core.exe examples\tiny.json
```

成功時は JSON を返す。`score` の順は納期超過件数、遅れ合計分、段取り分、変更工程数、始業から最終完了までの分。初期データの期待値は factory が `[0,0,35,9,410]`、tiny が `[0,0,30,4,125]`。読めない入力や制約違反は標準エラーへ出力する。

## 配布の範囲

この試験ビルドは x64 用。コード署名と Windows 11 実機での受入は未実施。組織のソフトウェア利用基準に従う。`BUILD.txt` に対象コミット、`SHA256SUMS.txt` に各ファイルのハッシュを記録する。データは架空。製造指示の発行や実設備の操作には使用しない。

[ソースと共有版の起動手順](https://github.com/qtyan0721/OpenFactoryAPS) は GitHub を参照。サーバーを含む構成では別途 Python と PostgreSQL が必要。

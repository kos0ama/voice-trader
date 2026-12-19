# VoiceTrader

声の音程をリアルタイムにトレースして、原曲と比較・採点できるブラウザアプリです。
[VocalScope](https://app.vocalscope.app/judge?lang=ja) と [VoiceScope](https://lemelson.github.io/VoiceScope/) の
「音程の線を見る」「その場で判定する」という体験を参考に、個人利用向けに作り直しました。

マイク入力も原曲の解析もすべてブラウザ内で完結し、音声が外部へ送信されることはありません。

## 主な機能

- **リアルタイム音程検出**（YIN 法）とピアノロール表示。リアルモードでは YouTube 伴奏を埋め込んで歌え、原曲の音符がない場合は「音程安定スコア」で評価
- **原曲の音程解析**: 音声ファイル（または音声をデコードできる動画ファイル）から基準の音程線と音符セグメントを自動作成
- **音程比較と採点**: セント単位のずれから `PERFECT` / `GREAT` / `GOOD` / `MISS` 判定と 0〜100 の一致度。`Breath`（息）・`Moving`（音程移動）・`ハイトーン` の状態表示、半音単位のずれ（`-0.5 st Flat` など）、マイク入力レベルの履歴
- **原曲の保存と呼び出し**: 分離済みの原曲を名前付きの 1 ファイル（`.vtvoice`）に保存でき、次回は「ファイルを開く」で読み込むだけで分離をやり直さずにカラオケ再生できる
- **ボーカル分離（Demucs）とカラオケモード**: 原曲をボーカルと伴奏に分離し、伴奏を再生しながらボーカルの音程をお手本に歌える（原曲／ボーカル／ハモリ／カラオケを ON/OFF で切り替え可能）
- **ハモリ分離**: ボーカルをリードとハモリ（バッキング）に分け、ピアノロールに2本のガイド線（原曲基準＋ハモリ基準）を表示。ミキサーの「ハモリ」フェーダーで音量を調整できる
- **ミキサー**: ボーカル／伴奏の音量、音ズレ補正、マイク感度、表示音域の中心・幅を縦フェーダーで調整。音量・マイク感度は 0〜150 のスケールで 100 が標準位置（音量は上端で +10 dB まで増幅）。音量チャンネルのバーは再生中の実音量（VU メーター）に追従し、その他のバーはフェーダー値を表示。フェーダーの値は再生中のゲインに即時反映（音量フェーダーは分離後に有効）
- **伴奏を避ける（メロディ優先）**: 伴奏入りの音源でも音程線が 1〜2 オクターブ上下に暴れないよう、オクターブ誤検出を折り畳み（オン／オフ可）
- **ビブラート検出**・**音程ジャンプ的中**などのバッジ
- **表示音域の自動調整**: 原曲や歌った音に合わせて音階の枠を自動で広げるので、C5 以上の高音も切れない（中心と幅の手動調整も可）
- **最高音の記録**（例: `G4 (最高 A4)`）
- **音ズレ補正**: マイクや声の遅れを ±500ms で合わせられる
- **デモモード**: マイクなしで合成メロディと採点を試せる
- **動画表示（任意）**: 歌っている人の動画を原曲再生に同期して表示
- **自由モード**: 原曲なしで、自分の音程の推移と中央値を確認

## 起動方法

```powershell
npm start
```

ブラウザで <http://localhost:5173> を開きます。
マイク入力（getUserMedia）は `localhost` か HTTPS でのみ動作するため、`index.html` を直接開かず必ずこのサーバー経由で使ってください。

### ボーカル分離（任意・Demucs）

「ボーカル分離」ボタンを使うには、サーバー側に Demucs を入れておきます（初回のみ）。

```powershell
uv venv --python 3.11 .venv-demucs
uv pip install --python .venv-demucs\Scripts\python.exe demucs numpy
```

- 分離は CPU で動きます。目安として 10 秒の音声に約 20 秒、3 分の曲で 6〜8 分ほどかかります
- 初回はモデル `htdemucs`（約 80MB）のダウンロードがあります
- 分離結果は一時フォルダに保存され、サーバー再起動時に削除されます（直近 5 曲分だけ保持）

### ハモリ分離（任意・Mel-Band RoFormer）

ボーカルを **リード** と **ハモリ（バッキング）** に分けます。2段構成で処理します:

1. Mel-Band RoFormer でミックスからボーカルを抽出
2. KARA2（UVR のカラオケモデル）でボーカルをリード／ハモリに分割

```powershell
# 1段目のモデル（約 464MB）を models\mel-band-roformer に置く
New-Item -ItemType Directory -Force models\mel-band-roformer
Invoke-WebRequest "https://huggingface.co/musetric/mel-band-roformer-duality-kara2-student/resolve/main/config.yaml" -OutFile models\mel-band-roformer\config.yaml
Invoke-WebRequest "https://huggingface.co/musetric/mel-band-roformer-duality-kara2-student/resolve/main/model.safetensors" -OutFile models\mel-band-roformer\model.safetensors

# 2段目のモデル（約 53MB）を models\kara2 に置く（任意。無い場合は1段目のみ）
New-Item -ItemType Directory -Force models\kara2
Invoke-WebRequest "https://huggingface.co/musetric/uvr-mdxnet-kara2-onnx/resolve/main/kara2.onnx" -OutFile models\kara2\kara2.onnx

# 追加の依存（Demucs の venv に）
uv pip install --python .venv-demucs\Scripts\python.exe librosa rotary_embedding_torch onnxruntime
```

- モデル: [mel-band-roformer-duality-kara2-student](https://huggingface.co/musetric/mel-band-roformer-duality-kara2-student)（Apache-2.0）＋ [uvr-mdxnet-kara2-onnx](https://huggingface.co/musetric/uvr-mdxnet-kara2-onnx)（MIT）。推論コードは MIT で `tools/vendor/` に同梱
- 44.1kHz ステレオを 11 秒ずつ処理します。CPU で 1 曲あたり数分かかります
- `models/` は git 対象外です
- API: `POST /api/harmony`（WAV を送ると `lead` / `backing` の URL を返す）、`GET /api/harmony/<id>/<lead|backing>.wav`
- 2段目を使わない場合: `$env:HARMONY_SPLIT='roformer'` で起動

### 外部ツールで分離した音源を使う

[Ultimate Vocal Remover](https://github.com/Anjok07/ultimatevocalremovergui) や [MVSep](https://mvsep.com) で「リード／バッキング」に分けた WAV は、アプリの **リード WAV / ハモリ WAV** から読み込めます（`tools/kara2.py` を単体で使うこともできます）。

### スマホで使う

同じ Wi-Fi 上で PC のサーバーに接続します。レイアウトは画面幅に合わせて自動で切り替わります。

1. PC 側で LAN に公開して起動:
   ```powershell
   $env:HOST='0.0.0.0'; npm start
   ```
   起動時に `LAN: http://192.168.x.x:5173` のように接続先が表示されます。
2. スマホのブラウザでその URL を開く
   - ピアノロールは指でドラッグして再生位置を移動できます
   - 音域は自動で広がるので、スマホでも高音が切れません

**スマホのマイクを使うには HTTPS が必要です。** `http://` の LAN アドレスではブラウザがマイクを許可しません（localhost のみ例外）。
次の手順で自己署名証明書を作り、HTTPS で起動してください。

```powershell
# 1. 証明書を作成（初回のみ）
powershell -ExecutionPolicy Bypass -File scripts\make-cert.ps1
# 2. HTTPS で起動
$env:HOST='0.0.0.0'; $env:HTTPS='1'; npm start
```

スマホで `https://192.168.x.x:5173` を開き、証明書の警告を一度だけ許可します。
（PC で使うときは今までどおり `npm start` だけで HTTP のまま動きます。）

テスト（Node.js のみで実行可能）:

```powershell
npm test
```

## 使い方

1. **ファイルを開く** から原曲（mp3 / wav / m4a、または音声入りの mp4 など）を読み込む（画面へのドラッグ＆ドロップも可）
   - 動画ファイルを選ぶと、その映像も下に表示されます
   - YouTube の URL を直接読み込むことはできません。YouTube で聞いている曲を使いたい場合は、手元にある音源ファイルを読み込んでください
2. **マイク開始** を押してマイクを許可する
3. **再生** で原曲を流しながら歌う
4. グラフをクリックすると再生位置を移動できる（スペースキーでも再生／一時停止）

### カラオケモード

1. 原曲を読み込み、**ボーカル分離** を押す（CPU では数分かかります）
2. 完了すると `原曲 / カラオケ / ボーカル` の切り替えと **ミキサー** が出るので、フェーダーで音量を調整する（`カラオケ` はボーカル 0・伴奏 100 のプリセット）
3. **再生** で伴奏が流れる。ピアノロールには元のボーカルの音程線がガイドとして表示される
4. **マイク開始** で歌うと、自分の音程が重なり、ガイドとの一致度が採点される

「ボーカル」を選ぶとボーカル単体を確認できます。ガイド線は分離したボーカルから作られます。

### 分離済みの原曲を保存する

1. 分離が終わったら、保存名（曲名など）を入力して **名前を付けて保存** を押す
2. `.vtvoice` ファイルがダウンロードされる（ミックス・ボーカル・伴奏・ミキサー位置、動画を読み込んでいれば動画も 1 ファイルにまとめたもの）
3. 次回は **ファイルを開く** でその `.vtvoice` を選ぶだけ。分離処理なしでカラオケ再生できる（`.vtvoice` は画面へのドラッグ＆ドロップでも開けます）

保存名には曲名を入れておくと、あとで探しやすくなります。音声は対応ブラウザでは Opus 圧縮で保存されるため（WAV の約 1/10）、ファイルサイズは 1 曲あたり動画＋十数 MB 程度です。WebCodecs が使えないブラウザでは WAV で保存されます。

### スマホから使う（Cloudflare Tunnel）

スマホのブラウザでアプリを開き、ボーカル分離だけ自宅 PC で実行する構成です。分離 API は PC 上で動き続け、スマホからは HTTPS のトンネル経由で呼び出します。

**準備（初回のみ）**

```powershell
winget install --id Cloudflare.cloudflared -e
```

**使うとき**

1. PC でサーバーを起動する（起動したままにする）

   ```powershell
   npm start
   ```

2. 別のターミナルでトンネルを起動する（必要なときだけ）

   ```powershell
   .\scripts\share.ps1
   ```

   - `https://xxxx.trycloudflare.com` の URL と、スマホ用のリンク（`?api=...` 付き）が表示され、クリップボードにコピーされます
   - スクリプトを使わない場合は `cloudflared tunnel --url http://localhost:5173` を実行し、表示された URL を使ってください

3. スマホで表示されたリンクを開く（例: `https://kos0ama.github.io/voice-trader/?api=https://xxxx.trycloudflare.com`）
   - 一度開けば API URL は端末に保存されます。次回からは普通のページ URL でも構いませんが、トンネルの URL が変わったら再設定が必要です
   - 手動で設定する場合は「分離 API の URL」欄に入力して「API を接続」を押します

**終わるとき**

```powershell
.\scripts\share.ps1 -Stop
```

サーバー（`npm start`）は Ctrl+C で停止します。

**注意点**

- クイックトンネルの URL は起動のたびに変わります。固定したければドメインを用意して名前付きトンネルを使ってください
- URL を発行した直後は DNS の反映に時間がかかることがあります（この環境では約 20 分かかったことがあります）
- PC とサーバー・トンネルが起動している間だけ使えます
- スマホと PC が同じ Wi-Fi でなくても使えます（インターネット経由）

### クラウド保存（Cloudflare R2）

分離済みプロジェクトを Cloudflare R2 に保存し、PC でもスマホでも同じ一覧から開けます。保存には `worker/` の Cloudflare Worker を使います。

**初回セットアップ**

```powershell
# Cloudflare アカウントにログイン（ブラウザが開く）
npx wrangler login

# R2 バケットを作成
npx wrangler r2 bucket create voice-trader-projects

cd worker
# 合言葉を設定（任意の文字列。アプリ側でも同じものを入力）
npx wrangler secret put AUTH_TOKEN

# Worker をデプロイ
npx wrangler deploy
```

デプロイ後に表示される URL（例: `https://voice-trader-projects.xxxx.workers.dev`）をメモします。

**アプリでの使い方**

1. 「クラウド保存」の Worker の URL と合言葉を入力して **接続**
2. 分離済みの原曲を開いた状態で **クラウドに保存**（保存名は「保存名」欄の名前）
3. 一覧から **開く** / **削除** ができます

**注意点**

- 合言葉は端末の localStorage に保存されます。Worker の URL を知っていても、合言葉がなければ読み書きできません
- 大きなファイルは自動で分割アップロードされます（1リクエスト 100MB の Workers 上限に対応）
- R2 の無料枠は 10GB まで（1曲あたり数十 MB なので数十曲保存できます）
- ローカルで試す場合は `cd worker` で `npx wrangler dev` を起動し、URL に `http://localhost:8787`、合言葉に `worker/.dev.vars` の値を入力します

### コツ

- 原曲は、アカペラ・歌だけ・カラオケなど **旋律がはっきりした音源** ほど解析しやすくなります（フルミックスだとベースや伴奏を拾うことがあります）。
- 伴奏入りの音源では **「伴奏を避ける（メロディ優先）」** をオンにしてください（既定でオン）。オフにすると検出される音符が増えますが、オクターブの上下が増えます。
- マイクは **ヘッドホン** と組み合わせてください。スピーカーだと原曲の音もマイクに入ります。
- 自分の声が原曲より遅れて記録される場合は **音ズレ補正** を右（プラス）へ動かします。
- 静かな部屋で、マイクを口から 10〜20cm 離すと安定します。
- マイクが音を拾っているかは **マイク感度** チャンネルのバーで確認できます（マイク入力中は入力レベル、停止中は感度の値）。
- 練習モードでは、停止中は現在の再生位置に自分の音程が表示され、再生すると曲の時間に合わせて流れます。

## 構成

```
voice-trader/
├─ index.html                 画面
├─ styles.css                 デザイン
├─ server.mjs                 静的サーバー + 分離 API
├─ tools/
│  └─ separate.py             Demucs によるボーカル／伴奏の分離
│  └─ harmony.py              リード／ハモリの分離（Mel-Band RoFormer）
├─ src/
│  ├─ main.js                 アプリ本体（状態管理・採点・UI 更新）
│  ├─ lib/
│  │  ├─ pitch.js             YIN 法による音程推定
│  │  ├─ notes.js             周波数 ⇔ MIDI ⇔ 音名の変換
│  │  ├─ filters.js           中央値フィルタ / EMA / ストリーミング平滑化
│  │  ├─ melody.js            オクターブ折り畳み（伴奏対策）
│  │  ├─ score.js             一致度・判定・スコア集計
│  │  ├─ wav.js               AudioBuffer → WAV
│  │  └─ demo.js              デモ用の合成歌声
│  ├─ audio/
│  │  ├─ pitch-worklet.js     AudioWorklet（波形チャンクの切り出し）
│  │  ├─ mic.js               マイク入力と YIN 解析のブリッジ
│  │  └─ reference.js         原曲の解析・音符セグメント化・フレーム参照
│  └─ ui/
│     └─ pianoroll.js         ピアノロール描画（Canvas）
└─ test/                      Node.js のユニットテスト
```

## 音程検出の仕組み

`src/lib/pitch.js` に [YIN](https://doi.org/10.1121/1.1458024)（de Cheveigné & Kawahara, 2002）を実装しています。

1. **差分関数** `d(τ) = Σ (x[j] − x[j+τ])²`（積分窓は W/2）
2. **累積平均で正規化（CMNDF）** `d′(τ) = d(τ) / ((1/τ) Σ_{k=1..τ} d(k))`
3. しきい値（0.15）を下回る最初の谷を基本周期 `τ` として選択
4. 放物線補間で `τ` を小数精度にし、`f0 = sampleRate / τ`

- マイクは 2048 サンプル窓・512 サンプルごとに解析（約 12ms 更新）
- 原曲は計算量を抑えるため 12kHz 程度にダウンサンプリングしてから 20ms ごとに解析
- 検出結果は MIDI ノート（対数スケール）上の中央値フィルタで外れ値を除去し、表示用に EMA で平滑化
- 無音・ノイズは RMS ゲートと CMNDF のしきい値で除外
- 「メロディ優先」では、前後 0.9 秒の有声フレームの中央値から 10.5 半音以上離れた音だけを、オクターブ単位で中央値へ寄せ、声域（A2〜C6）に収める

原曲の音符セグメントは、連続する有声フレームを同じ半音ごとにまとめ、短い無声ギャップ（子音・息継ぎ）は許容して作られます。

### 伴奏を避けるロジックの限界

これは **ボーカル分離ではありません**。YIN が伴奏のベース音や倍音を拾ったときに、オクターブの飛びを抑えてメロディらしく見せる後処理です。
伴奏と歌声が同じ音域・同じタイミングで鳴っている場合の誤検出は取り除けません。本格的に分離するには Demucs などの音源分離モデルが必要です。

## 採点の仕様

- 原曲と歌のずれをセントで計算: `1200 × log2(歌った周波数 / 基準の周波数)`
- 一致度: `100 − |ずれ|`（0〜100、100 セント以上は 0）
- 判定: 15 セント以内 `PERFECT`、35 セント以内 `GREAT`、60 セント以内 `GOOD`、それ以上 `MISS`
- 総合スコア: 一致度を時間で重み付けした平均。原曲が鳴っているのに歌えていない区間は、0.15 秒の猶予のあと 0 点として加算

## 制限と今後

- 原曲がポリフォニックな場合、ボーカル分離を使うとメロディを取り出しやすい（未使用時は旋律が強い音源を推奨）
- 分離モデルは `htdemucs`。コーラスやハモリはボーカル側に混ざることがある
- 録音の保存・書き出し、歌詞（LRC）表示、チューニング（音程補正）は未実装
- オクターブ違いのハーモニーは「ずれ」として扱います

## 動作環境

- Chrome / Edge / Brave / Firefox / Safari の最近のバージョン（AudioWorklet が必要）
- Node.js 18 以上（サーバーとテスト用）
- Windows / macOS / Linux

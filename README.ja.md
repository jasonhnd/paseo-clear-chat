<p align="right"><a href="https://github.com/jasonhnd/paseo-clear-chat/blob/main/README.md">English</a> | <a href="https://github.com/jasonhnd/paseo-clear-chat/blob/main/README.zh-CN.md">简体中文</a> | <b>日本語</b></p>

<p align="center">
  <img width="96" height="96" alt="Clear Chat のアイコン" src="images/icon.png">
</p>

<h1 align="center">Clear Chat</h1>

<p align="center">Clear Chat は <a href="https://paseo.sh">Paseo</a> のプラグインです。一日中チャットで作業する人のために、エージェントの選択式の質問をクリックできる回答カードに変え、自分が言ったことと決めたことをカレンダーで振り返れるようにします。</p>

<p align="center">
  <img width="800" alt="Paseo の画面：メッセージ欄の上に選択肢付きの回答カードが出ている。" src="docs/images/readme/hero.png">
</p>

<p align="center">
  <a href="https://github.com/jasonhnd/paseo-clear-chat/releases/tag/v0.19.1.2"><img alt="バージョン 0.19.1.2" src="https://img.shields.io/badge/version-0.19.1.2-blue"></a>
  <a href="LICENSE"><img alt="ライセンス：MIT" src="https://img.shields.io/badge/license-MIT-blue"></a>
  <a href="https://paseo.sh"><img alt="Paseo 0.18.0 以降、0.19.1 で確認" src="https://img.shields.io/badge/Paseo-%3E%3D0.18.0%20%C2%B7%20tested%200.19.1-5b5bd6"></a>
</p>

```bash
paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.19.1.2
```

<p align="center">Paseo 0.18.0 以降が必要です。Clear Chat は回答カードと振り返りの画面を足すだけで、会話の表示は変えません。</p>

## なぜ使うか

- **答えを打ち直さない。** A、B、C をクリックするか **自分で書く** を選ぶだけ。送られるのは `1B 2A` のような普通のメッセージです。
- **質問を待たせない。** サイドバーが回答待ちの会話を数え、通知と任意の再通知がその質問へ連れ戻します。
- **自分の発言が残る。** 日ごとのカレンダー、全発言の検索、各行の **コピー** と **引用**、そして丸ごとコピーできる 1 週間の決定。

## インストール

```bash
paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.19.1.2
```

1. Paseo で **Settings → Plugins → Clear Chat** を開きます。最初のカードが **回答カード** で、回答カードは既定でオンです。
2. Paseo 0.19.1 では、Clear Chat を初めてアプリで動かすときに **Allow plugin in this app?** と聞かれます。**Allow** を選んでください。許可するまで回答カードは開けません。**Settings → General → Run plugins without asking** でこの確認を止められます。0.19.1 ではこのスイッチは **General** ページにあり、オンにする前に確認が入ります。
3. チャットを再読み込みすると、すでにある返信にもカードが出ます。

あとから更新するとき（設定とデータは残ります）:

```bash
paseo plugin update clear-chat --ref v0.19.1.2 --yes
```

古い Paseo、ロールバック、Beautiful Chat からの移行は[ガイド](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.ja.md#インストール)にあります。

<details>
<summary><b>古い Paseo（0.13 / 0.12）を使っている場合</b></summary>

Paseo 0.13 を使い続ける場合、公開済みの Clear Chat 0.13.2.2 は Paseo 0.13.0 以降への対応を明記しています。以下のインストールコマンドは Paseo 0.13 でまだ確認していません:

```bash
paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.13.2.2
```

すでに Clear Chat が入っている場合は、こちらで切り替えます:

```bash
paseo plugin update clear-chat --ref v0.13.2.2 --yes
```

Paseo 0.12 では Clear Chat 0.12.0.1 を入れてください。コマンドとロールバックの手順は[ガイド](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.ja.md#インストール)にあります。

</details>


## 機能

### 回答カード

選択肢付きの質問がある返信が終わると、メッセージ欄の上にボタンが出ます。開いて選択肢を選ぶか **自分で書く** で書き、**送信** を押すと、`1B 2A` のような普通のメッセージとして届きます。入力中の文はそのまま残ります。**選択肢ではない** は、質問と間違えた返信を閉じます。

<img width="800" alt="選択肢と送信ボタンのある回答カード" src="docs/images/readme/answer-card.png">

### サイドバーの未回答数

サイドバーの各ワークスペース行に、回答待ちの会話の数が出ます。**自分の発言** の行はホスト全体の合計です。バッジは押せないので、一覧は **自分の発言** から開きます。

<img width="800" alt="サイドバーのワークスペース行に出る未回答数" src="docs/images/readme/sidebar-counts.png">

### 答えたあとの受領表示

送信すると、ボタンが短い受領表示に変わります。まず **送信済み**、エージェントが取りかかると **受け取りました · 13:24**。10 分間動きがなければ **10 分間新しい動きがありません** と **会話を開く** が出ます。

<img width="800" alt="送信後にメッセージ欄の上に出る受領表示" src="docs/images/readme/receipt.png">

### 前回この質問にどう答えたか

同じプロジェクトで答えた質問がまた出ると、質問の下に灰色の行で前回の答えが出ます。例：**前回（12月2日、「Move orders to Postgres」）：A — Yes — one window, no dual writes**。押すと前回の質問と選択肢が開きます。先に選ばれることはありません。

<img width="800" alt="同じ質問の下に出る前回の答え" src="docs/images/readme/last-time.png">

### 自分の発言

サイドバーから **自分の発言** を開くと、日ごとのカレンダー、全発言の検索、各行の **コピー** と **引用**、そして **まだ答えていない質問** の一覧があります。

<img width="800" alt="カレンダーと検索欄がある「自分の発言」画面" src="docs/images/readme/what-i-said.png">

### 今週の決定

**決定だけ** の行で **今週** を押すと、現地時間の月曜から日曜までの決定が日ごと、会話ごとに並びます。**Markdown としてコピー** か **CSV としてコピー** で一覧ごとクリップボードに入り、ノートやチケットにそのまま貼れます。

<img width="800" alt="「今週」の決定一覧とコピーのボタン" src="docs/images/readme/week-decisions.png">

### 質問の通知と再通知

回答待ちの返信があると、Paseo が会話名入りの通知を 1 件出せます。30 分たっても未回答ならもう 1 件、任意で 2 時間にもう 1 件。**通知しない時間帯** で夜を止め、**今日は再通知しない** でそのワークスペースを一日静かにできます。

<img width="800" alt="通知と再通知の設定" src="docs/images/readme/settings.png">

## 設定

スイッチは **Settings → Plugins → Clear Chat** にまとまっています。回答カード、5 秒の取り消し、通知と再通知、サイドバーの未回答数、カードの上の経緯、受領表示、前回の答え。**2 時間後にもう一度通知する** だけが既定でオフで、ほかは既定でオンです。設定はホストに保存され、そのホストにつないだクライアントで共有されます。全表は[ガイド](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.ja.md#設定)にあります。

## もっと見る

- [ガイド](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.ja.md)：回答カードと **自分の発言** の詳しい使い方、設定の全表、インストールの詳細
- [既知の制限](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.ja.md#既知の制限)
- [プライバシーとホスト上のデータ](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.ja.md#プライバシーとホスト上のデータ)
- [よくある質問](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.ja.md#よくある質問)
- [トラブルシューティング](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.ja.md#トラブルシューティング)
- [Beautiful Chat からのアップグレード](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.ja.md#beautiful-chat-からのアップグレード)
- [変更履歴](https://github.com/jasonhnd/paseo-clear-chat/blob/main/CHANGELOG.md)
- [問題の報告](https://github.com/jasonhnd/paseo-clear-chat/issues/new/choose)
- [ライセンス（MIT）](LICENSE)

Clear Chat は ABorakati の Beautiful Chat を元にした MIT ライセンスのソフトウェアです。元の著作権表示はライセンスファイルに残しています。

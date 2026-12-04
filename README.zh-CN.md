<p align="right"><a href="https://github.com/jasonhnd/paseo-clear-chat/blob/main/README.md">English</a> | <b>简体中文</b> | <a href="https://github.com/jasonhnd/paseo-clear-chat/blob/main/README.ja.md">日本語</a></p>

<p align="center">
  <img width="96" height="96" alt="Clear Chat 图标" src="images/icon.png">
</p>

<h1 align="center">Clear Chat</h1>

<p align="center">Clear Chat 是 <a href="https://paseo.sh">Paseo</a> 的插件，给整天在对话里干活的人：AI 助手用字母选项问你问题时，它变成一张点选的回答卡片；你说过的话、定过的事，另有一份日历可以回看。</p>

<p align="center">
  <img width="800" alt="Paseo 里的 Clear Chat：输入框上方是带字母选项的回答卡片。" src="docs/images/readme/hero.png">
</p>

<p align="center">
  <a href="https://github.com/jasonhnd/paseo-clear-chat/releases/tag/v0.19.1.2"><img alt="版本 0.19.1.2" src="https://img.shields.io/badge/version-0.19.1.2-blue"></a>
  <a href="LICENSE"><img alt="许可：MIT" src="https://img.shields.io/badge/license-MIT-blue"></a>
  <a href="https://paseo.sh"><img alt="Paseo 0.18.0 或更新，已在 0.19.1 上检查" src="https://img.shields.io/badge/Paseo-%3E%3D0.18.0%20%C2%B7%20tested%200.19.1-5b5bd6"></a>
</p>

```bash
paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.19.1.2
```

<p align="center">需要 Paseo 0.18.0 或更新。Clear Chat 只加回答卡片和回看界面，不重画对话。</p>

## 为什么用它

- **不用手打答案。** 点 A、B、C；一道题允许时能勾好几个；或者选 **自己写** 打一句自己的话。发出去就是一条普通消息，比如 `1B 2A` 或 `1A,C 2B`；还有题没答时，也能先把答好的发出去。
- **题目不会一直等着。** 侧栏数出哪些对话在等你答；一条通知、可选的再提醒，把你带回那道题。
- **说过的话找得回来。** 日历看每天说了什么，搜索覆盖全部发言，每行都有 **复制** 和 **引用**，一周的决定能整段复制走。

## 安装

```bash
paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.19.1.2
```

1. 在 Paseo 里打开 **Settings → Plugins → Clear Chat**。第一张卡是 **回答卡片**，回答卡片默认开着。
2. 用 Paseo 0.19.1 时，Clear Chat 第一次在某个 app 里运行，Paseo 会问 **Allow plugin in this app?**——选 **Allow**。允许之前，答题卡打不开。**Settings → General → Run plugins without asking** 可以关掉这个提示；0.19.1 上这个开关就在 **General** 页，打开前会再确认一次。
3. 刷新对话，已经在那里的回复才会出现答题卡。

以后升级（设置和数据都保留）：

```bash
paseo plugin update clear-chat --ref v0.19.1.2 --yes
```

旧版 Paseo、回退和从 Beautiful Chat 迁移，见[使用指南](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.zh-CN.md#安装)。

<details>
<summary><b>还在用旧版 Paseo（0.13 或 0.12）</b></summary>

还在用 Paseo 0.13？Clear Chat 0.13.2.2 已经发布，并声明支持 Paseo 0.13.0 或更新版本。下面这条安装命令尚未在 Paseo 0.13 上实测：

```bash
paseo plugin install git:jasonhnd/paseo-clear-chat --ref v0.13.2.2
```

已经装过 Clear Chat 的，用这条切换：

```bash
paseo plugin update clear-chat --ref v0.13.2.2 --yes
```

还在用 Paseo 0.12 的，改装 Clear Chat 0.12.0.1；命令和回退办法见[使用指南](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.zh-CN.md#安装)。

</details>


## 功能

### 回答卡片

回复里问了带字母选项的题，输入框上方就出现一个按钮。点开，选一项，或者选 **自己写** 自己写，再按 **发送**。答案以一条普通消息发出去，比如 `1B 2A`，你正在写的内容留在输入框里。**不是选项** 用来关掉认错成题目的回复。

<img width="800" alt="带字母选项和发送按钮的回答卡片" src="docs/images/readme/answer-card.png">

### 先发已答的

一张卡有三问、你只想先答两问时，按钮行上方会多一行短句，写明哪几问还空着：`未答：Q3`；空着几问时写作 `未答：Q2、Q3`。连着三题以上折成范围（`未答：Q2–Q6`），再多就变成计数（`未答：4 题`），这行始终很短。按钮行里，主按钮旁边多一个文字按钮 **先发已答的（2/3）**。按它只把已经答好的题发出去，就是一条普通消息，比如 `1A 3A`；**发送前留 5 秒撤销** 打开时（默认打开）和 **发送** 一样先等 5 秒，可以 **撤销**；关掉这个开关就直接发出去。这行短句只留在卡上，绝不进消息；读屏还会读出「只把已答的题发出去」这层意思。主按钮仍然要等每一问都有答案。agent 还在跑这一轮回复时，还能改的卡片在消息框上方没有按钮，已经打开的面板会说这一轮还在跑；等 agent 结束，按钮和答案一起回来。

<img width="800" alt="三问的答题卡答了两问：按钮行上方一行英文短句「Not answered: Q3」，下面是文字按钮「Send answered (2/3)」和一个仍要求先答第 3 题的主按钮。" src="docs/images/readme/send-answered.png">

### 一道题可以选多个

题干说 **select all that apply**、**可多选**、**複数選択** 这类话时，卡片把选项变成复选框，可以勾一个以上。每道题另有 **多选** 开关：卡片没认出来的题可以自己打开，认错的可以关掉。多选的答案发出去是 `1A,C 2B`；单选仍是 `2B`。**我说的话** 里的决定卡、搜索、**这一周**、两种复制和 **上次** 那行都显示成 `A, C`。关掉 **多选** 只保留这一串里的第一个字母，所以卡片不会存着一个单选版式显示不出的答案。

<img width="800" alt="答题卡上英文开关「Multiple」打开（绿色 ✓），勾了 A Type check 和 B Build 两项，发送按钮写着「Send 1A,B」。" src="docs/images/readme/multiple.png">

### 审批也算在等你

agent 停下来请求运行命令的权限时，这个对话会出现在 **我说的话** 的 **等你处理** 里，单独一行 **待审批 · execute**，带工具名；宿主记录了请求到达时间时，还会写等了多久。它也计入工作区角标和总数。按这一行只会打开对话，Clear Chat 从不替你批准或拒绝。审批通知是另一个开关，默认关闭。

<img width="800" alt="我说的话等待列表里有一行 Production deploy，写着待审批 · execute。" src="docs/images/readme/approvals.png">

### 子 AI 的问题浮到主对话

帮手 agent 的字母题现在会出现在父对话的等待列表里：**Release train** 下面缩进一行 **子代理 · Cache choice**，带子对话标题和问题。按它打开子对话，答案只发给子对话，绝不发给父对话。后台帮手仍然隐藏，一个对话只算一次。

<img width="800" alt="Release train 分组标题下面缩进一行子代理 · Cache choice。" src="docs/images/readme/subagent.png">

### 本对话已定

问题上方多一行灰字，写这个对话已经定过什么：**本对话已定：Postgres · Monday**，最多三个短项，多了写 **+N**。按它能看到日期、问题和当时选的选项；多选题显示 **A, C**。没有决定时卡片和以前一样。

<img width="800" alt="答题卡问题上方一行灰字：本对话已定：Postgres · Monday。" src="docs/images/readme/decided-here.png">

### 答完以后告诉你结果

发出答案后，回执会补上你答完之后第一个完成的回合的结果：**18:52 完成 · 2 个文件 · 3 条命令（1 条失败）**、**失败** 或 **已取消**。它数改了或写了的不同文件、shell 命令和失败的工具项，默认不显示文件路径；不会说这是你的答案造成的，跑得很久的回合仍然写 **没有新动静**。

### 答题队列

**答题队列** 从 **我说的话** 和通知打开：所有在等字母题的对话，最久在前，一次一张卡，按钮大，底部固定 **发送给 <对话名>**。发出后短暂显示回执，自动换下一张。发送前会再查一次题还在不在等；**发送前留 5 秒撤销** 打开时（默认打开），**撤销** 只撤这一张卡。

### 让 AI 查本项目以前定过什么

**让 AI 可以查本项目以前定过什么** 打开时（默认打开），agent 会拿到一个只读工具，从 Clear Chat 自己的决定账本里查本项目的决定（默认最近 90 天）。它只返回字母和选项文字，不返回你的备注或原始消息，也不往项目文件夹写东西。

### 侧栏里的未答数

侧栏每个工作区行标出有几个对话在等你回答，**我说的话** 那一行是全机总数。角标不能点，要看清单就打开 **我说的话**。

<img width="800" alt="侧栏工作区行上的未答数" src="docs/images/readme/sidebar-counts.png">

### 答完之后的回执

发送之后，按钮变成一条回执：先写 **已发送**，agent 开始处理时写 **已接上 · 13:24**。十分钟没有动静，就写 **10 分钟没有新活动**，并给出 **打开对话**。

<img width="800" alt="发送之后出现在输入框上方的回执" src="docs/images/readme/receipt.png">

### 上次这道题你是怎么答的

同一项目里答过的题再出现时，题目下面一行灰字写上次的答案，例如 **上次（12月2日，「Move orders to Postgres」）：A — Yes — one window, no dual writes**。点开能看到当时的问题和全部选项；不会替你预选。

<img width="800" alt="重复出现的题目下面写着上次的答案" src="docs/images/readme/last-time.png">

### 我说的话

从侧栏打开 **我说的话**：一张日历，按天列出你打过的字；一个搜索框，搜遍全部发言；每行都有 **复制** 和 **引用**；下面还有 **还没答的题** 清单。

<img width="800" alt="「我说的话」界面的日历和搜索框" src="docs/images/readme/what-i-said.png">

### 这一周的决定

在 **只看决定** 那一行按 **这一周**，列出当地周一到周日的决定，按天、再按对话分组。按 **复制为 Markdown** 或 **复制为 CSV**，整份清单进剪贴板，可以直接贴进笔记、工单或汇报。

<img width="800" alt="「这一周」决定清单和两个复制按钮" src="docs/images/readme/week-decisions.png">

### 题目通知与再提醒

有回复在等你答时，Paseo 可以发一条通知，写清是哪个对话。30 分钟后还没答，再提醒一次；可以再加一条两小时的。**静音时段** 管住夜里的提醒，**今天不再提醒** 让某个工作区当天安静下来。

<img width="800" alt="通知和再提醒的设置" src="docs/images/readme/settings.png">

## 设置

开关都在 **Settings → Plugins → Clear Chat** 里：答题卡、5 秒撤销、通知与再提醒、侧栏未答数、卡片上方的来龙去脉、答完的回执、上次怎么答的、给 agent 的一个只读查询。除了 **2 小时后再提醒一次** 默认关，其余开关默认都开。设置存在主机上，连到这台主机的客户端共用。完整表格见[使用指南](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.zh-CN.md#设置)。

## 已知限制

- **卡片看的是措辞，不是意思。** 题干出现 **select all that apply**、**可多选**、**複数選択** 这类话时默认多选；卡片认不出的说法要自己按 **多选**，只是顺带提到「多选」的题可以关掉。关掉 **多选** 只保留这一串里的第一个字母。
- **手打多选只有一种紧凑写法。** 写成 `1A,C` 或 `1A, C`，卡片才会把勾选还原、把 **多选** 打开。逗号后面空了格再跟文字——比如 `1A, B is better`——算单选答案的补充说明；全角逗号（`1A，C`）或逗号后两个空格也一样。
- **先发已答的，剩下的交给 agent。** 它可能自己答，也可能再问。哪几问没答只写在卡上，消息里只有你发出去的那些答案。
- **旧版 Clear Chat 只认一个字母。** 这一版之前的版本读到多选记录只显示第一个字母。
- **审批等了多久看宿主。** 宿主没有给权限请求记时间时，这一行写 **等待时间未知**；Paseo 0.19.1 就是如此。
- **子代理身份只在进程内。** 宿主清掉父标签后，靠插件自己的记录来认；重启或记录被淘汰后，可能看起来像无关对话。
- **结果回执只覆盖一个回合。** 只认你答完之后第一个完成的回合；不认识的失败只写通用 **失败**。

更多已知限制（含这一版没有查到的范围）见[使用指南](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.zh-CN.md#已知限制)。

## 更多

- [使用指南](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.zh-CN.md)：答题卡和 **我说的话** 的详细用法、设置全表、安装细节
- [已知限制](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.zh-CN.md#已知限制)
- [隐私与主机上的数据](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.zh-CN.md#隐私与主机上的数据)
- [大家常问的问题](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.zh-CN.md#大家常问的问题)
- [常见问题（排障）](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.zh-CN.md#常见问题)
- [从 Beautiful Chat 升级](https://github.com/jasonhnd/paseo-clear-chat/blob/main/docs/GUIDE.zh-CN.md#从-beautiful-chat-升级)
- [更新记录](https://github.com/jasonhnd/paseo-clear-chat/blob/main/CHANGELOG.md)
- [反馈问题](https://github.com/jasonhnd/paseo-clear-chat/issues/new/choose)
- [许可（MIT）](LICENSE)

Clear Chat 基于 ABorakati 的 Beautiful Chat，MIT 许可；原始版权声明保留在许可文件里。

# 风 · Gemini 助手（Chrome 扩展）

1. 打开 `chrome://extensions`，开启“开发者模式”，点“加载已解压的扩展程序”，选中风给出的**稳定扩展目录**（风的数据文件夹里的 `设置/插件数据/gemini-bridge/扩展`，`apps/shell/src/gemini-extension.ts` 的 `stableExtensionDir` 和 `connector/config.mjs` 的 `dataFolderExtensionDir` 算出来的都是这一处），不是「程序」里那份。程序里那份只是源头，连接器每次启动按新版同步到稳定目录（`connector/config.mjs` 的 `syncExtension`），只覆盖内容变了的文件。
2. 扩展在两个站上工作：`https://gemini.google.com`（Gemini 网页版）和 `https://www.google.com/search?udm=50`（谷歌搜索的 AI 模式页，`/aimode` 会 301 到这里），`manifest.json` 里两个内容脚本各认一个站。落到页面上它像人一样操作：等输入框出现，把提示词整段填进去（`execCommand('insertText')`，textarea 走原生 `value` setter，两条路都派发 `input`/`change`），再点发送（在按钮中心坐标派发 pointerdown/mousedown/pointerup/mouseup 之后 `click()`；AI 模式优先点刚变成可用的那个按钮；都找不到就往编辑器派发回车），然后盯到回答写完才把全文和引用链接取回来：Gemini 先看页面完成标记（重新生成、反馈按钮，连看两轮才认），看不到标记就看停止按钮（它消失且文本静止 3 秒才算写完），连停止按钮都没出现过才用文字静止 30 秒兜底，深度研究 60 秒；停止按钮还在时文本再稳也不判完成，上一轮回答的完成标记不算这一轮。AI 模式 1 秒。不读别的网页，也不看浏览记录。
3. 配对文件是这个稳定目录里的 `src/bootstrap.js`，由**连接器**写：`connector/bridge.mjs` 启动时先 `syncExtension` 刷新扩展代码，再调 `connector/config.mjs` 的 `writeBootstrap` 写进 `self.FENG_BRIDGE = { url, token }`。扩展启动时和每 30 秒（`chrome.alarms` 闹钟）重读这份文件，端口或口令变了就自己换掉重连；连上后每 20 秒心跳，断了按 1–5 秒退避重连。风自己的后端（`server/index.mjs`）只读这份文件，不写。
   只有占住默认端口 18765 的连接器才写这个配对文件，临时换端口起的连接器不写，扩展始终连回正在用的那个连接器。
4. 这个目录在「程序」之外、在风的数据文件夹里：便携版换台机器、换个用户，数据在哪扩展就在哪；风换版只替换「程序」，扩展不用重装，配对文件也不会被换掉。

## 已实现

| 功能 | 现状 |
| --- | --- |
| 连回本机连接器 | `src/service-worker.js`：从 `src/bootstrap.js` 取 `url` 和 `token`，以 `ws://127.0.0.1:<端口>/gemini-bridge?token=…` 连本机，先发 `hello`（扩展 ID、版本）；20 秒一次 `ping` 保活；断开后按 1.8 倍退避重连、最长等 5 秒；`chrome.alarms` 每 30 秒重读引导文件，口令变了就换掉重连，不用手动重载扩展。没配上对时状态记 `unpaired`；状态只写 `chrome.storage.local`，不记口令。 |
| 一件题一个后台标签页 | `src/service-worker.js`：收到 `ask` 按 `site` 开 `gemini.google.com/app` 或 `google.com/search?udm=50`，`active: false` 不抢焦点；等标签页 `complete`、内容脚本能回话才投递，60 秒没就绪按 `no-page:not-loaded`/`no-page:content-not-ready` 报回；回答或报错后关掉那一页，标签页被手动关掉报 `no-page:tab-closed`。 |
| Gemini 网页版代问 | `src/content.js`：填词、点发送、等写完，取回答正文和回答里的外链；未登录、页面出错、限流（额度用完、请稍后再试这类字样）分别报回；深度研究走「+」→「更多工具」→「Deep Research」，点发送后再等「开始研究」确认，最多等 120 秒。页面选择器集中在文件头的 `SELECTORS`，谷歌改版只改这一处。 |
| 谷歌搜索 AI 模式代问 | `src/ai-mode-content.js`：只在 `google.com/search` 且 `udm=50` 的 AI 模式页生效，等输入框、填词、点发送（优先点填完字后刚变成可用的按钮，其次按 aria-label 找，最后回车），取回答正文和引用链接；限流、登录墙同样单独报回。 |
| 配对交给连接器 | 扩展不自己写配对文件，只读 `src/bootstrap.js`；写它的是连接器（占住默认端口的那一个），所以扩展始终连回正在用的连接器。 |

## 计划开发

暂无。

## 扩展 ID

这个目录的 `manifest.json` 带了一把固定的 RSA 公钥当 `key`，Chrome 由它算出扩展 ID：

```
dkfjckffdmlmjhciddfibbopjpnllnmd
```

算法是 Chrome 的老规矩：公钥 DER（SubjectPublicKeyInfo）取 SHA-256，头 16 个字节按半字节换成 `a`–`p`，就是这 32 个字母。算的是公钥，和扩展目录放在哪个盘、第几层文件夹无关。单测 `tests/unit/gemini-extension-key.test.ts` 每次都从 manifest 里的 `key` 重算一遍，核它等于上面这个 ID。

这对 RSA 公私钥里的私钥生成后没有落盘，也没进仓库，仓库里只有公钥。

没有 `key` 的时候 Chrome 按扩展目录的绝对路径算 ID：把目录挪个地方、改个名，ID 就变一次，Chrome 就当成了一个新扩展——原来那个 ID 下的 `chrome.storage.local`（扩展自己存的配对结果、上次连上的端口这些）和 `localStorage`、IndexedDB 都读不到了，等于从零开始。带了 `key` 以后，整份目录搬到别的路径、换台机器换个用户名，ID 还是 `dkfjckffdmlmjhciddfibbopjpnllnmd`，存过的东西跟着这个 ID 走。

## 浏览器里存了什么

Chrome 不给未打包的扩展留一个文件夹，而是按扩展 ID 散在它自己的用户目录里（Windows 上是 `%LOCALAPPDATA%\Google\Chrome\User Data\<配置>\`，`<配置>` 一般是 `Default`，多用户时还有 `Profile 1` 之类）。这个扩展在里面的几处：

| 位置 | 存的是什么 |
| --- | --- |
| `Secure Preferences` 里的 `extensions.settings.<ID>` 一条 | 这个扩展的登记：`location: 4` 表示“加载已解压的扩展程序”，`path` 指向风那个稳定目录的绝对路径。换目录后 Chrome 按这条找扩展。 |
| `Local Extension Settings\<ID>\` | `chrome.storage.local` 的 leveldb，扩展自己存的东西都在这儿。 |
| `Extension State\<ID>` | Chrome 记的扩展状态（安装时间、开关记录这类）。 |
| `Extension Rules\<ID>\`、`Extension Scripts\<ID>` | 声明式规则和内容脚本的注册。 |
| `Local Storage\leveldb\` | 扩展页面用 `localStorage` 时存在这儿，键名前缀是 `chrome-extension_<ID>_0`。 |
| `IndexedDB\chrome-extension_<ID>_0.indexeddb.leveldb\` | 扩展页面用 IndexedDB 时存这儿。 |
| `Service Worker\`（`CacheStorage`、`Database`、`ScriptCache`） | 后台 service worker 的缓存和登记，同样按 ID 分。 |
| `Sync Extension Settings\<ID>\` | 开了同步、且扩展用了 `chrome.storage.sync` 时才有。 |

在 `chrome://extensions` 里点「移除」，Chrome 会把上面按 ID 的东西一并清掉：`Secure Preferences` 里那条登记、`Local Extension Settings\<ID>`、`Extension State`、`Extension Rules`、`Extension Scripts` 里这个 ID 的那几份，以及 `Local Storage`、`IndexedDB`、`Service Worker` 下带 `chrome-extension_<ID>_0` 的那几份——下次再加载同一把 `key` 的扩展，`chrome.storage.local` 是空的，得重新配对。

不会自动清的只有扩展目录本身：它在风的数据文件夹里，不在 Chrome 用户目录下，Chrome 从不删用户自己选的文件夹。要清干净就连那个稳定目录一起删掉；重装扩展时风会把这份代码重新同步过去。

风自己只往那个稳定目录写 `src/bootstrap.js`，不读也不写上面这些 Chrome 文件；这份说明是照 Chrome 158 的一份用户配置只读看出来的。

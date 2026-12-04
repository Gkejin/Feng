# 风 · Gemini 助手（Chrome 扩展）

1. 打开 `chrome://extensions`，开启“开发者模式”，点“加载已解压的扩展程序”，选中风给出的**稳定扩展目录**（风的数据文件夹里的 `设置/插件数据/gemini-bridge/扩展`），不是「程序」里那份。
2. 扩展只在 `https://gemini.google.com` 上工作，不操作页面。
3. 端口和口令由风写进这个稳定目录的 `src/bootstrap.js` 完成配对；第 1 轮只做连接、配对和保活。
4. 这个目录在「程序」之外、在风的数据文件夹里：便携版换台机器、换个用户，数据在哪扩展就在哪；风换版只替换「程序」，扩展不用重装，配对文件也不会被换掉。
   只有占住默认端口的连接器才改写这个配对文件，临时换端口起的连接器不写，扩展始终连回正在用的那个连接器。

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

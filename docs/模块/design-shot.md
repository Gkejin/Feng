# 设计稿截图器（`tools/design-shot`）：用法与结构

> 从原 `tools/design-shot/README.md` 搬来；功能、要点和计划在 [docs/功能/design-shot.json](../功能/design-shot.json)。

## 用法

```bash
npx pnpm 设计稿截图 <html 路径> <png 路径> [宽] [高]
```

相对路径按当前工作目录解析，通常从仓库根运行；绝对路径也可以。

```bash
npx pnpm 设计稿截图 ./主界面.html ./主界面.png
npx pnpm 设计稿截图 ./设置页.html ./输出/设置页.png 1280 800
```

## 输出与退出码

正常时最后一行 `结果：通过`；有异常时逐条打印 `[异常] …`，最后一行 `结果：不通过（N 项异常）`。

| 退出码 | 含义 |
| --- | --- |
| 0 | 截图成功且没发现异常 |
| 1 | 截到了图但有异常：加载失败／页面报错／可见文字太少／整页纯色／空图像／渲染进程退出／超时 |
| 2 | 用法不对：缺参数、宽高不是 1–10000 的整数、找不到要渲染的 HTML |

异常判定口径：

- **加载失败**：主页面或子资源 `did-fail-load`（错误码 -3 的主动中止不算）。少一个 CSS/JS 就足以让稿子变空白，所以子资源失败也报。
- **页面报错**：页面 console 的 error 级消息，含未捕获异常。Electron 自己在开发期喊的 CSP 警告说的是本工具的渲染器、不是稿子，已滤掉。
- **可见文字太少**：`body.innerText` 去掉空白后少于 8 个字。空白页正是 0 字。
- **整页纯色**：采样截图像素只有一种颜色。这条抓的是「文字在 DOM 里但没画出来」——只看字数会漏掉它。
- **空图像**：`capturePage` 返回空图。
- **渲染进程退出**：`render-process-gone`，带 reason 与退出码。
- **超时**：字体等待最多 2 秒、首帧后再等 400 毫秒；整个截图最长 30 秒。

## 实现上踩过的三个坑（改这个文件前先读）

1. **缩放**：Windows 显示缩放 125% 会把 1280×800 截成 1602×1003。必须在**模块顶层同步** `app.commandLine.appendSwitch('force-device-scale-factor', '1')`；放进 `whenReady` 之后再设就晚了。
2. **退出时机**：截完 `window.destroy()` 会触发 Electron「窗口全关就退出应用」的默认行为，进程可能在报告写出前就退了。所以订阅 `window-all-closed` 什么都不做，由工具自己决定何时退。
3. **输出冲刷与退出码**：报告攒起来一次性 `process.stdout.write`，并等写回调落地再退；退出用 `app.exit(code)`——`process.exitCode` + `app.quit()` 实测会被吞成 0。

## 验收

`tests/e2e/design-shot.spec.ts` 用系统临时目录里的最小 HTML 跑通命令（断言退出码 0 与 PNG 尺寸），并造空白稿、抛错稿各一份断言非零退出与异常文案——这两条就是本工具「会报红」的证据。

跑 `npx pnpm verify:e2e`（需先 `npx pnpm build`，`verify` 已含）。

# 第三方声明

风使用了下列开源软件。各组件仍受自己的许可证约束；完整依赖版本见 `pnpm-lock.yaml`。

| 组件 | 版本 | 许可证 | 说明 |
| --- | --- | --- | --- |
| DeepSeek Harness / Cordis | 仓库内固定快照 | MIT | 插件内核与配套包，源码和许可证保留在 `vendor/cordis/` |
| pi / pi-ai | 1.5.2 | MIT | 风执行层的 Agent 循环与模型接口，许可证全文在 `apps/风/LICENSE-pi` |
| Model Context Protocol TypeScript SDK | 1.32.2 | MIT | MCP 客户端与服务端协议 |
| ws | 8.23.0 | MIT | 本机 WebSocket 通信 |
| Electron | 45.3.4 | MIT | 桌面窗口与系统集成；Electron 分发时另带 Chromium 第三方声明 |
| React | 工作区锁定版本 | MIT | 界面渲染 |
| React Flow（@xyflow/react） | 12.9.3 | MIT | 画布插件的无限画布；画面角上的署名关掉了，在设置的「关于与更新」里致谢 |
| Vite | 工作区锁定版本 | MIT | 界面构建 |
| TypeScript | 工作区锁定版本 | Apache-2.0 | 类型检查与构建 |
| Vitest | 工作区锁定版本 | MIT | 单元测试 |
| Playwright | 工作区锁定版本 | Apache-2.0 | 端到端与视觉测试 |

第三方 npm 包随构建产物分发时，保留其包内许可证与声明文件。发布者应在每次公开发布前重新核对依赖闭包和许可证。

完整依赖清单（包名、版本、许可证、主页，按许可证分组）见 `THIRD_PARTY_LICENSES.md`。

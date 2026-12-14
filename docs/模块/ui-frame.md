# 基础界面插件（ui-frame）：用法与结构

> 从原 `plugins/ui-frame/README.md` 搬来；功能、要点和计划在 [docs/功能/ui-frame.json](../功能/ui-frame.json)。

## 边界

- iframe 的桥 SDK（`client/index.mjs`）是独立 ESM 入口，不 import 宿主模块，不声明 React 组件，也不拿 `window.fengApp`；进程内界面在 `client/ui/`，只经宿主接口和插槽跟外界打交道。
- iframe 的 sandbox、CSP、主题令牌注入和禁止顶层导航都在宿主侧，插件不自己放宽这些属性；样式不用 `vw`/`vh`。
- 业务界面（任务清单、执行条、群聊等）是进程内界面插件，不走这里的 iframe 声明；成员、审批、记忆目前没有 iframe 落点。
- 卸载时模板文件不删，状态只停止更新；输入框的「/」挑选框跟着这个插件开关出现和消失。

# magpie-agent（Magpie 智能体）

让风出现在 Magpie 的智能体列表里，在 Magpie 里给风换模型。走 Magpie 的「本地导入插件」，不需要 Magpie 官方收录。没装 Magpie 的可以在设置的插件里关掉它。

## 已实现

- **写插件文件夹**：装载时在风的家里写「Magpie插件」文件夹，里面 `package.json`（`magpie.agent` 指向 `feng.agent.js`）和 `feng.agent.js`（风的设置文件位置、模型写在哪一项、Magpie 网关的地址和密钥填进哪两项）。内容没变不重写；风的家搬了，下次装载按新位置重写。只经受限文件接口写风的家。
- **资源库 MCP**：在 Magpie 的「资源库 → MCP 服务器」给风勾上的服务器，会写进风的家里的 `Magpie的MCP.json`，风下一件任务起能用。
- **设置页入口**：风那一块的「用 Magpie 换模型」点「复制位置」，到 Magpie 的 Plugins → Add a plugin 粘贴。本插件关着时这一行不出现。
- **关掉不删文件**：用户的 Magpie 已经导入了这个文件夹，关掉插件只是不再重写。

## 计划开发

- 在真的 Magpie 里导入验一遍：风出现在 Agents 页，选模型后 `设置.json` 的三项被写对。

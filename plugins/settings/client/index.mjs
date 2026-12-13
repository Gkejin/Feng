// 客户端只占插件入口的位置：不 import 宿主模块，不声明 UI 组件，也不拿宿主接口。
// 分组、每组说明和深链索引都由后端声明（server/index.mjs 的 SETTING_GROUPS），设置页照那一份画；这里不再写第二份。
export const CLIENT_DESCRIPTIONS = Object.freeze({});

export default CLIENT_DESCRIPTIONS;

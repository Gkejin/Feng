/**
 * 插件的后端：风装上插件时调这个函数，卸下时收回它经 resources 开的定时器、文件和端口。
 * 只能用 Node 自带的模块和本文件夹里的文件；这个模板的面板不需要后端，留空。
 */
export default async function apply(ctx, resources) {
  void ctx;
  void resources;
}

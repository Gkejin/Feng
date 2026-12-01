/** Magpie 智能体插件：装载时在风的家里写好「Magpie插件」文件夹，用户在 Magpie 里导入后风出现在它的智能体列表。 */
import { fileURLToPath } from 'node:url';
import { ensureMagpieAgentPlugin } from '../files.mjs';

/** 风的家：和风自己一样，设了 FENG_HOME 就用它，否则是仓库里的 apps/风/。 */
function fengHome() {
  return process.env.FENG_HOME ?? fileURLToPath(new URL('../../../apps/风/', import.meta.url));
}

export default async function apply(ctx) {
  const home = fengHome();
  try {
    await ensureMagpieAgentPlugin(ctx.fs({ allow: [home] }), home);
  } catch (error) {
    // 写不进去不挡风打开；设置页点「复制位置」时壳会说文件夹不在。
    ctx.emit('plugin/log', {
      type: 'plugin/log',
      pluginId: 'magpie-agent',
      level: 'warn',
      message: `Magpie 插件文件夹没写成：${error instanceof Error ? error.message : String(error)}`,
    });
  }
  // 写出去的文件留着：用户的 Magpie 已经导入了它，关掉本插件只是不再重写。
  return undefined;
}

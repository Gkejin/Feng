import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 让风出现在 Magpie 的「Agents」页：Magpie 支持从本地文件夹导入智能体插件（Plugins → Add a plugin，选文件夹）。
 * 文件夹里一份 package.json 指向 feng.agent.js；agent.js 在 Magpie 自己的进程里跑、用不了 Node，
 * 所以风设置文件的位置只能写成字面路径：这里按本机风的家现写一份，家搬了再点一次就重写。
 * Magpie 只在用户给风选了模型时才写 设置.json 的「模型.模型名」「模型.地址」「模型.密钥」三项，
 * 关掉或选回原来的，它按原样还原（官方文档 https://usemagpie.ai/docs/plugins#agents ，2026-12-01 查）。
 */

/** 插件文件夹放在风的家里，跟着设置走。 */
export const MAGPIE_PLUGIN_DIR_NAME = 'Magpie插件';

/** 路径统一写正斜杠，Magpie 在 Windows 上也认，JSON.stringify 再负责转义。 */
function slashed(path: string): string {
  return path.replace(/\\/g, '/');
}

/** 两份文件的正文：纯函数，测试直接比。 */
export function magpieAgentPluginFiles(fengHome: string): Record<string, string> {
  const home = slashed(fengHome);
  const agent = [
    '// 风（Feng）作为 Magpie 的智能体：在 Magpie 的 Agents 页给风选模型，Magpie 写进风的 设置.json。',
    '// 这份由风自动生成，风的家搬了在风的设置里再点一次「复制位置」就会重写。',
    'export const agent = {',
    '  id: "feng",',
    '  name: "风",',
    `  dir: ${JSON.stringify(home)},`,
    `  config: ${JSON.stringify(`${home}/设置.json`)},`,
    '  format: "json",',
    '  model: "模型.模型名",',
    '  notice: "风每接一件任务都重新读设置，下一件任务起用新模型。",',
    '}',
    '',
    'export function connect({ gateway }) {',
    '  return {',
    '    "模型.地址": gateway.url,',
    '    "模型.密钥": gateway.key,',
    '  }',
    '}',
    '',
  ].join('\n');
  const pkg = {
    name: 'feng-magpie-agent',
    version: '1.0.0',
    description: '风（Feng）作为 Magpie 的智能体：在 Agents 页给风选 Magpie 的模型',
    type: 'module',
    private: true,
    magpie: { agent: './feng.agent.js' },
  };
  return {
    'package.json': `${JSON.stringify(pkg, null, 2)}\n`,
    'feng.agent.js': agent,
  };
}

/** 写好插件文件夹并返回它的位置；内容没变的文件不重写。 */
export function ensureMagpieAgentPlugin(fengHome: string): string {
  const dir = join(fengHome, MAGPIE_PLUGIN_DIR_NAME);
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(magpieAgentPluginFiles(fengHome))) {
    const path = join(dir, name);
    if (existsSync(path) && readFileSync(path, 'utf8') === text) continue;
    writeFileSync(path, text, 'utf8');
  }
  return dir;
}

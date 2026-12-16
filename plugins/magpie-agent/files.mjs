/**
 * 让风出现在 Magpie 的「Agents」页：Magpie 支持从本地文件夹导入智能体插件（Plugins → Add a plugin，选文件夹）。
 * 文件夹里一份 package.json 指向 feng.agent.js；agent.js 在 Magpie 自己的进程里跑、用不了 Node，
 * 所以风设置文件的位置只能写成字面路径：按本机风的家现写一份，家搬了插件下次装载时重写。
 * Magpie 只在用户给风选了模型时才写 设置.json 模型那一段（模型名、地址、密钥，连同服务和接口），
 * 关掉或选回原来的，它按原样还原（官方文档 https://usemagpie.ai/docs/plugins#agents ，2026-12-01 查）。
 */

import { FENG_ICON_DATA_URL } from './icon.mjs';

/** 插件文件夹放在风的家里，跟着设置走；壳的受控来源「Magpie插件」按同一个名字找。 */
export const MAGPIE_PLUGIN_DIR_NAME = 'Magpie插件';

/**
 * Magpie 给风选模型时写进风设置的接口：OpenAI 兼容格式，地址带 /v1。
 * 风只在 OpenAI 兼容格式的请求里带 web_search_options（apps/风/src/cli.ts 的 withWebSearch），
 * Magpie 认它、替不会自己搜的模型代搜；以前写死 Anthropic 格式、地址去掉 /v1，联网从没生效过。
 */
export const MAGPIE_FENG_API = 'openai-completions';

/** 路径统一写正斜杠，Magpie 在 Windows 上也认，JSON.stringify 再负责转义。 */
function slashed(path) {
  return path.replace(/\\/g, '/').replace(/\/+$/, '');
}

/** 两份文件的正文：纯函数，测试直接比。 */
export function magpieAgentPluginFiles(fengHome) {
  const home = slashed(fengHome);
  const agent = [
    '// 风（Feng）作为 Magpie 的智能体：在 Magpie 的 Agents 页给风选模型，Magpie 写进风的 设置.json。',
    '// 这份由风的「Magpie 换模型」插件自动生成，风的家搬了会自动重写。',
    'export const agent = {',
    '  id: "feng",',
    '  name: "风",',
    `  dir: ${JSON.stringify(home)},`,
    `  config: ${JSON.stringify(`${home}/设置.json`)},`,
    '  format: "json",',
    '  model: "模型.模型名",',
    '  notice: "风每接一件任务都重新读设置，下一件任务起用新模型。",',
    '  library: {',
    `    mcp: ${JSON.stringify(`${home}/Magpie的MCP.json`)},`,
    '    mcpFormat: "claude",',
    '  },',
    `  icon: ${JSON.stringify(FENG_ICON_DATA_URL)},`,
    '  ua: ["feng", "magpie-feng"],',
    '}',
    '',
    // connect 由 Magpie 在用户给风选模型时调用：把网关地址、密钥和模型名写进风的设置。
    'export function connect({ gateway, model } = {}) {',
    "  if (!model) throw new Error('connect 缺少 model：Magpie 选中的模型名');",
    // 风按 OpenAI 兼容接口发请求：地址要带到 /v1，风在后面拼 /chat/completions；
    // 只有 OpenAI 格式的请求会带 web_search_options，Magpie 才会代搜（见 MAGPIE_FENG_API 的说明）。
    "  let base = (gateway && (gateway.v1 || gateway.url)) || '';",
    "  while (base.endsWith('/')) base = base.slice(0, -1);",
    "  if (!base) throw new Error('connect 缺少网关地址：gateway.v1 或 gateway.url');",
    "  if (!base.endsWith('/v1')) base = base + '/v1';",
    "  if (!gateway || !gateway.key) throw new Error('connect 缺少 gateway.key：网关密钥');",
    '  return {',
    // 服务和接口也一起写：用户改过这两项时，Magpie 接管后风照样按 Magpie 网关发请求。
    '    "模型.服务": "magpie",',
    `    "模型.接口": ${JSON.stringify(MAGPIE_FENG_API)},`,
    '    "模型.模型名": model,',
    '    "模型.地址": base,',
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
    magpie: {
      name: '风',
      summary: {
        zh: '在 Magpie 里给风选模型，风下一件任务起用新模型。',
        en: "Choose Feng's model in Magpie; Feng uses it from the next task.",
      },
      agent: './feng.agent.js',
      icon: FENG_ICON_DATA_URL,
    },
  };
  return {
    'package.json': `${JSON.stringify(pkg, null, 2)}\n`,
    'feng.agent.js': agent,
  };
}

/**
 * 写好插件文件夹并返回它的位置；内容没变的文件不重写。
 * fs 是插件拿到的受限文件接口（ctx.fs），只放行风的家。
 */
export async function ensureMagpieAgentPlugin(fs, fengHome) {
  const dir = `${slashed(fengHome)}/${MAGPIE_PLUGIN_DIR_NAME}`;
  await fs.mkdir(dir, { recursive: true });
  for (const [name, text] of Object.entries(magpieAgentPluginFiles(fengHome))) {
    const path = `${dir}/${name}`;
    if ((await fs.exists(path)) && (await fs.readText(path)) === text) continue;
    await fs.writeTextAtomic(path, text);
  }
  return dir;
}

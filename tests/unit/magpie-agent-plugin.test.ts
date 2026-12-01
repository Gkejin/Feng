import { describe, expect, it } from 'vitest';
import {
  MAGPIE_PLUGIN_DIR_NAME,
  ensureMagpieAgentPlugin,
  magpieAgentPluginFiles,
} from '../../plugins/magpie-agent/files.mjs';

/** 只在内存里记文件的受限文件接口，数写了几次。 */
function memoryFs() {
  const files = new Map<string, string>();
  let writes = 0;
  return {
    files,
    writes: () => writes,
    mkdir: () => Promise.resolve(),
    exists: (path: string) => Promise.resolve(files.has(path)),
    readText: (path: string) => Promise.resolve(files.get(path) ?? ''),
    writeTextAtomic: (path: string, text: string) => {
      writes += 1;
      files.set(path, text);
      return Promise.resolve();
    },
  };
}

describe('Magpie 智能体插件', () => {
  it('package.json 指向 agent 文件，路径写成正斜杠并带上风的设置文件', () => {
    const files = magpieAgentPluginFiles('D:\\数据\\设置\\风');
    const pkg = JSON.parse(files['package.json'] ?? '') as { magpie: { agent: string } };
    expect(pkg.magpie.agent).toBe('./feng.agent.js');
    const agent = files['feng.agent.js'] ?? '';
    expect(agent).toContain('config: "D:/数据/设置/风/设置.json"');
    expect(agent).toContain('dir: "D:/数据/设置/风"');
    expect(agent).toContain('model: "模型.模型名"');
    expect(agent).toContain('"模型.地址": gateway.url');
    expect(agent).not.toContain('\\');
    // 服务和接口也一起写：用户改过这两项时，Magpie 接管后风照样按 Magpie 网关发请求。
    expect(agent).toContain('"模型.服务": "magpie"');
    expect(agent).toContain('"模型.接口": "anthropic-messages"');
  });

  it('id 不撞 Magpie 自带的智能体', () => {
    const agent = magpieAgentPluginFiles('/x')['feng.agent.js'] ?? '';
    expect(agent).toMatch(/id: "feng"/);
  });

  it('写进风的家，内容没变不重写', async () => {
    const fs = memoryFs();
    const dir = await ensureMagpieAgentPlugin(fs, 'D:/家/风/');
    expect(dir).toBe(`D:/家/风/${MAGPIE_PLUGIN_DIR_NAME}`);
    expect(fs.writes()).toBe(2);
    await ensureMagpieAgentPlugin(fs, 'D:/家/风');
    expect(fs.writes()).toBe(2);
    expect(fs.files.get(`${dir}/package.json`)).toContain('feng-magpie-agent');
  });
});

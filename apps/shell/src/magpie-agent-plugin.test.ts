import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MAGPIE_PLUGIN_DIR_NAME,
  ensureMagpieAgentPlugin,
  magpieAgentPluginFiles,
} from './magpie-agent-plugin';

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('风的 Magpie 智能体插件', () => {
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
  });

  it('id 不撞 Magpie 自带的智能体', () => {
    const agent = magpieAgentPluginFiles('/x')['feng.agent.js'] ?? '';
    expect(agent).toMatch(/id: "feng"/);
  });

  it('写进风的家，内容没变不重写', () => {
    const home = mkdtempSync(join(tmpdir(), '风-magpie-'));
    made.push(home);
    const dir = ensureMagpieAgentPlugin(home);
    expect(dir).toBe(join(home, MAGPIE_PLUGIN_DIR_NAME));
    const agentPath = join(dir, 'feng.agent.js');
    const first = statSync(agentPath).mtimeMs;
    ensureMagpieAgentPlugin(home);
    expect(statSync(agentPath).mtimeMs).toBe(first);
    expect(readFileSync(join(dir, 'package.json'), 'utf8')).toContain('feng-magpie-agent');
  });
});

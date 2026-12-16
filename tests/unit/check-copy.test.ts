import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  copySpacingIssues,
  copySpacingProblems,
  pluginTitleIssues,
  retiredNameIssues,
  uiCopyIssues,
} from '../../scripts/check-copy.mjs';

/** 在一个临时仓库里放一份插件清单，扫完就删。 */
function withPluginManifest(manifest: unknown, run: (repoRoot: string) => void) {
  const repoRoot = mkdtempSync(join(tmpdir(), 'check-copy-'));
  try {
    const dir = join(repoRoot, 'plugins', '某插件');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest));
    run(repoRoot);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
}

/** 在一个临时仓库里放几个插件的客户端入口和清单，扫完就删。 */
function withPluginClients(
  plugins: { dir: string; clientTitle?: string; manifestTitle?: string }[],
  run: (repoRoot: string) => void,
) {
  const repoRoot = mkdtempSync(join(tmpdir(), 'check-copy-'));
  try {
    for (const plugin of plugins) {
      const dir = join(repoRoot, 'plugins', plugin.dir);
      mkdirSync(join(dir, 'client', 'ui'), { recursive: true });
      writeFileSync(
        join(dir, 'client', 'ui', 'index.ts'),
        [
          "import { definePlugin } from '@host';",
          'export default definePlugin({',
          `  id: '${plugin.dir}',`,
          ...(plugin.clientTitle === undefined ? [] : [`  title: '${plugin.clientTitle}',`]),
          '});',
          '',
        ].join('\n'),
      );
      if (plugin.manifestTitle !== undefined) {
        writeFileSync(
          join(dir, 'package.json'),
          JSON.stringify({ fengApp: { title: plugin.manifestTitle } }),
        );
      }
    }
    run(repoRoot);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
}

describe('文案检查：一样东西只用一个名字', () => {
  it('界面字串和 JSX 文字里的旧叫法都报，并说出现在的名字', () => {
    expect(retiredNameIssues("const title = '知识中心';")).toEqual([
      '1: 「知识中心」已改名「资料库」',
    ]);
    expect(retiredNameIssues('<span>任务板</span>')).toHaveLength(1);
    expect(retiredNameIssues("const title = '任务清单';")).toEqual([
      '1: 「任务清单」已改名「任务中心」',
    ]);
  });

  it('aliases、keywords 里留的旧名和注释不报', () => {
    const text = [
      "  aliases: ['定时暂停接活', '风休息'],",
      '  keywords: [',
      "    '恢复',",
      "    '记忆块',",
      '  ],',
      '// 原来叫知识目录',
      ' * 任务清单改名任务中心',
    ].join('\n');
    expect(retiredNameIssues(text)).toEqual([]);
  });

  it('读配置的旧键名那行写了「旧配置键照读」，旧叫法就不报', () => {
    const line = "  pick(data, 'modelRoutes', 'routes', '模型路由规则'),";
    expect(retiredNameIssues(`${line} // 旧配置键照读`)).toEqual([]);
  });

  it('没写「旧配置键照读」的旧键名照报', () => {
    const line = "  pick(data, 'modelRoutes', 'routes', '模型路由规则'),";
    expect(retiredNameIssues(line)).toEqual(['1: 「模型路由」已改名「按任务选模型」']);
  });

  it('决策卡、审批卡的「不能撤回」也登记成旧叫法', () => {
    expect(retiredNameIssues("const hint = '不能撤回';")).toEqual([
      '1: 「不能撤回」已改名「不可撤回」',
    ]);
  });

  it('「不可撤销」里的「可撤销」也报，指向「可撤回」', () => {
    expect(retiredNameIssues("const hint = '不可撤销';")).toEqual([
      '1: 「可撤销」已改名「可撤回」',
    ]);
  });
});

describe('文案检查：插件清单的插件名和说明', () => {
  it('清单 title 写旧名字会报，并写明是哪个字段', () => {
    withPluginManifest({ fengApp: { title: '统一危险动作闸门' } }, (repoRoot) => {
      expect(copySpacingProblems(repoRoot)).toEqual([
        'plugins/某插件/package.json:fengApp.title: 「统一危险动作闸门」已改名「危险动作拦截」',
      ]);
    });
  });

  it('清单 summary 里汉字紧挨数字会报', () => {
    withPluginManifest({ fengApp: { summary: '一键查3个成员' } }, (repoRoot) => {
      expect(copySpacingProblems(repoRoot)).toEqual([
        'plugins/某插件/package.json:fengApp.summary: 「查3」数字和汉字之间要留半角空格',
      ]);
    });
  });

  it('清单里没有 fengApp 的不报', () => {
    withPluginManifest({ name: 'plugin-host' }, (repoRoot) => {
      expect(copySpacingProblems(repoRoot)).toEqual([]);
    });
  });
});

describe('文案检查：插件客户端标题和清单名字', () => {
  it('客户端标题和清单名字一样的、没有 package.json 的都不报', () => {
    withPluginClients(
      [
        { dir: '画布', clientTitle: '画布', manifestTitle: '画布' },
        { dir: '对话', clientTitle: '对话' },
      ],
      (repoRoot) => {
        expect(pluginTitleIssues(repoRoot)).toEqual([]);
        expect(copySpacingProblems(repoRoot)).toEqual([]);
      },
    );
  });

  it('客户端标题和清单名字不一样就报一处', () => {
    withPluginClients(
      [
        { dir: '画布', clientTitle: '画布', manifestTitle: '画布' },
        { dir: '白板', clientTitle: '画布', manifestTitle: '白板' },
      ],
      (repoRoot) => {
        expect(pluginTitleIssues(repoRoot)).toEqual([
          'plugins/白板/client/ui/index.ts: 客户端标题「画布」和清单名字「白板」不一致',
        ]);
      },
    );
  });
});

describe('文案检查：数字两边留半角空格（规格 05 第 375 行）', () => {
  it('汉字紧挨字面数字、紧挨算数字的占位都报', () => {
    expect(copySpacingIssues("const text = '停了不到1分钟';")).toHaveLength(1);
    expect(copySpacingIssues('message += `排队的${state.queuedTasks.length}件没动`;')).toHaveLength(
      1,
    );
    expect(copySpacingIssues('return `停了不到${Math.max(1, minutes)} 分钟`;')).toHaveLength(1);
    expect(copySpacingIssues('<span>已改{count}项</span>')).toHaveLength(1);
  });

  it('留了空格的、占位不是数字的、占位里出标点的、注释里的都不报', () => {
    for (const line of [
      "const text = '停了不到 1 分钟';",
      'message += `排队的 ${state.queuedTasks.length} 件没动`;',
      '<span>已把{removedNotice.name}移出辅助蜂群</span>',
      "message += `${stopped.length > 0 ? '，' : '。'}排队的 ${n} 件没动`;",
      "只看我改过的{modified.size > 0 ? ` ${String(modified.size)}` : ''}",
      '// 改了3处，等会再拍',
      'run(); // 改了3处',
      ' * 第3步先读完',
      "const url = 'http://localhost:3000/'; // 本机3000口",
      "const name = '假成员（M5）';",
      "const width = '1024 宽';",
      "const raw = '第3版'; // 文案检查：放行 这是用户给的文件名",
    ]) {
      expect(copySpacingIssues(line), line).toEqual([]);
    }
  });

  it('仓库里会显示给人的源码现在一处都没有', () => {
    const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
    expect(copySpacingProblems(repoRoot)).toEqual([]);
  });
});

describe('界面文案：口头说法、复述字、快捷键原文', () => {
  it('口头说法和退掉的叫法要报，改成实际的模型或主会话', () => {
    const issues = uiCopyIssues(
      "const label = '和风一样';\nconst who = '主助手';\nconst t = '在想';\n",
    );
    expect(issues.join('\n')).toContain('和风一样');
    expect(issues.join('\n')).toContain('主会话');
    expect(issues.join('\n')).toContain('思考');
  });

  it('控件旁复述的字要报，数据键、词里带的字和放行行不报', () => {
    expect(uiCopyIssues("return on ? '开' : '关';\n")).not.toHaveLength(0);
    expect(uiCopyIssues('<b>你</b>\n')).not.toHaveLength(0);
    expect(uiCopyIssues("label: '成功',\n")).not.toHaveLength(0);
    expect(uiCopyIssues("const n = counts['在岗'];\n")).toHaveLength(0);
    expect(uiCopyIssues("const word = '开关';\n")).toHaveLength(0);
    expect(uiCopyIssues("return on ? '开' : '关'; // 文案检查：放行\n")).toHaveLength(0);
  });

  it('快捷键原文不进界面', () => {
    expect(uiCopyIssues('<span>CommandOrControl+Shift+K</span>\n')).not.toHaveLength(0);
  });
});

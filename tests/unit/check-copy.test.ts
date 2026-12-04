import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  copySpacingIssues,
  copySpacingProblems,
  retiredNameIssues,
} from '../../scripts/check-copy.mjs';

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

// t1688 文案普查前端部分（t1750）：界面不印出错代号、不贴英文报错原文，每句报错都说清下一步。
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import type { MemoryClientStatus, MemorySyncResult } from '@feng/contracts';
import { HostCommandUnavailableError } from '../../apps/ui/src/host/contracts/dispatch';
import { Fault, RootBoundary } from '../../apps/ui/src/host/react';
import { failureLine, plainReason } from '../../apps/ui/src/components/settings/ModelServices';

// 根目录没装 React：静态渲染用界面那份 react / react-dom（和单测里 react 别名指的是同一份）；
// 插件的界面代码按地址动态引入，根 tsconfig 不去解析插件目录里的 react。
const requireFromUi = createRequire(new URL('../../apps/ui/package.json', import.meta.url));
const { createElement } = requireFromUi('react') as {
  createElement: (type: unknown, props: Record<string, unknown>) => unknown;
};
const { renderToStaticMarkup } = requireFromUi('react-dom/server') as {
  renderToStaticMarkup: (element: unknown) => string;
};
const pluginUi = (path: string): string => new URL(`../../plugins/${path}`, import.meta.url).href;

const { exportFailureText } = (await import(pluginUi('canvas/client/ui/ExportDialog.tsx'))) as {
  exportFailureText: (raw: unknown) => string;
};
const { MemorySyncClients, syncReasonText } = (await import(
  pluginUi('memory/client/ui/MemorySyncClients.tsx')
)) as {
  MemorySyncClients: (props: {
    clients: readonly MemoryClientStatus[];
    sync: MemorySyncResult | null;
    error: string;
  }) => unknown;
  syncReasonText: (raw: string | undefined, empty: string) => string;
};
const { rerunFailureText } = (await import(pluginUi('render-run/client/ui/ExecutionBar.tsx'))) as {
  rerunFailureText: (what: string, failure: unknown) => string;
};
interface RestoreOptionLike {
  readonly ok: boolean;
  readonly retry: boolean;
  readonly reason: string;
  readonly createdAt: number;
  readonly checkedAt: number;
}
const { fileStateOf, restoreFailureText } = (await import(
  pluginUi('render-run/client/ui/S19.tsx')
)) as {
  fileStateOf: (
    option: RestoreOptionLike | undefined,
    askedAt: number,
    memberId: string,
    askError: string,
  ) => { kind: string; text?: string };
  restoreFailureText: (failure: unknown, action: string) => string;
};
const { fileActionFailure } = (await import(
  pluginUi('knowledge/client/ui/KnowledgeCenter.tsx')
)) as { fileActionFailure: (what: string, raw: unknown) => string };
const { folderFailureText } = (await import(pluginUi('gemini-bridge/client/ui/connection.ts'))) as {
  folderFailureText: (raw: unknown) => string;
};
const { cleanupFailureText } = (await import(pluginUi('session-cleanup/client/ui/session.ts'))) as {
  cleanupFailureText: (what: string, raw: unknown, next: string) => string;
};

/** 界面上看得见的字：去掉标签（属性一起去掉），只留文字。 */
function visibleText(html: string): string {
  return html.replace(/<[^>]+>/g, '');
}

describe('宿主出错卡：不印出错代号，给重试或重新加载', () => {
  it('插件出错的三种样子都不把代号印成字，都能点「重试」', () => {
    for (const variant of ['block', 'toast', 'inline'] as const) {
      const html = renderToStaticMarkup(
        createElement(Fault, {
          variant,
          pluginId: 'task-board',
          title: '任务清单',
          code: 'UI_PLUGIN_CRASH',
          onRetry: () => undefined,
        }),
      );
      expect(html).toContain('data-fault-code="UI_PLUGIN_CRASH"');
      expect(visibleText(html)).not.toContain('UI_PLUGIN_CRASH');
      expect(html).not.toContain('state-code');
      expect(html).toMatch(/<button[^>]*>重试<\/button>/);
      expect(visibleText(html)).toContain('任务清单');
    }
    const block = visibleText(
      renderToStaticMarkup(
        createElement(Fault, {
          variant: 'block',
          pluginId: 'task-board',
          title: '任务清单',
          code: 'UI_PLUGIN_START',
          onRetry: () => undefined,
        }),
      ),
    );
    expect(block).toBe(
      '「任务清单」这块出错了，别的部分照常能用。点「重试」再试一次，还不行就重启风。重试',
    );
  });

  it('界面整个画崩时不印 UI_HOST_CRASH，说先点「重新加载」、还不行就关掉风再打开', () => {
    const boundary = new RootBoundary({ children: null });
    boundary.state = RootBoundary.getDerivedStateFromError();
    const html = renderToStaticMarkup(boundary.render());
    expect(html).toContain('data-fault-code="UI_HOST_CRASH"');
    expect(visibleText(html)).not.toContain('UI_HOST_CRASH');
    expect(visibleText(html)).toContain('点「重新加载」再试一次，还不行就关掉风再打开');
    expect(html).toMatch(/<button[^>]*>重新加载<\/button>/);
  });
});

describe('界面没接上外壳传话口子的那句', () => {
  it('留着原来的说法，后面接上重启风这一步', () => {
    expect(new HostCommandUnavailableError().message).toBe(
      '风的后台服务暂时无法响应操作，重启风再试一次',
    );
  });
});

describe('原因换成人话（各处同一套写法）', () => {
  it('有中文的照写，英文报错先认常见的，认不出就写一句人话；空的给兜底', () => {
    expect(plainReason('成员配置文件正被别的程序占着。')).toBe('成员配置文件正被别的程序占着');
    expect(plainReason(new Error('socket hang up'))).toBe('连不上风的后台，稍后再试');
    expect(plainReason(new Error('Unexpected end of input at line 3'))).toBe('出了没认出来的错');
    expect(plainReason('')).toBe('原因不明');
    expect(plainReason('', '没收到原因')).toBe('没收到原因');
  });

  it('路径里的中文不算人话：带中文路径的英文报错照样换掉', () => {
    const error = new Error(
      "Error invoking remote method 'x': Error: EACCES: permission denied, open 'D:\\项目\\风\\a.json'",
    );
    expect(plainReason(error)).toBe('没有权限打开它');
    expect(plainReason("ENOENT: no such file or directory, open 'D:\\资料\\笔记.md'")).toBe(
      '找不到这个文件或文件夹',
    );
    // 人话里带着路径的照写。
    expect(plainReason('文件不在（D:\\项目\\派活配置.json）')).toBe(
      '文件不在（D:\\项目\\派活配置.json）',
    );
  });

  it('「中文：英文报错」只换冒号后面那段，「（原因：…）」的右括号留着', () => {
    expect(plainReason('Claude Code 托管段没删掉：EPERM: operation not permitted')).toBe(
      'Claude Code 托管段没删掉：没有权限打开它',
    );
    expect(plainReason('自动清理没能完成（原因：Something odd happened）')).toBe(
      '自动清理没能完成（原因：出了没认出来的错）',
    );
  });

  it('设置页的报错补下一步；原因里已经说了再试或稍后的，不再重复', () => {
    expect(
      failureLine('没能保存', new Error('Something odd happened'), '再点一次「保存」试试'),
    ).toBe('没能保存：出了没认出来的错。再点一次「保存」试试');
    expect(failureLine('没能换模型', new Error('ETIMEDOUT'), '再选一次试试')).toBe(
      '没能换模型：等太久没有回应，稍后再试',
    );
  });
});

describe('插件里的报错句：不贴英文原文，说清下一步', () => {
  it('画布导出', () => {
    expect(exportFailureText(new Error('Failed to fetch'))).toBe(
      '没导出：出了没认出来的错。再点一次「选文件夹并导出」试试',
    );
    // 画布后端回的话已经带了下一步，不再补。
    expect(exportFailureText('画布没有响应，再试一次；一直这样就重启风')).toBe(
      '没导出：画布没有响应，再试一次；一直这样就重启风',
    );
  });

  it('记忆同步到各 AI 应用', () => {
    expect(syncReasonText(undefined, '没收到原因')).toBe('没收到原因');
    expect(syncReasonText('技能目录不可写；EBUSY: resource busy or locked', '原因不明')).toBe(
      '技能目录不可写；文件被别的程序占着，关掉那个程序再试',
    );
    const html = renderToStaticMarkup(
      createElement(MemorySyncClients, {
        clients: [
          {
            id: 'claude',
            label: 'Claude Code',
            installed: true,
            selected: true,
            path: 'C:\\Users\\me\\.claude',
            error: "EACCES: permission denied, open 'C:\\Users\\me\\.claude\\CLAUDE.md'",
            hint: '检查目录是否存在且可读写，必要时在记忆设置里重新选择，然后重试',
          },
        ],
        sync: { enabled: true, status: 'error', path: '', error: 'Something odd happened' },
        error: 'Something odd happened',
      }),
    );
    const text = visibleText(html);
    expect(text).toContain('没能同步给它：没有权限打开它');
    expect(text).toContain(
      '没能同步到这台电脑上的 AI 应用：出了没认出来的错。到「记忆管理」页点「同步到其他 AI 应用」，看是哪一步没成',
    );
    expect(text).toContain(
      '没能读到各 AI 应用的同步状态：出了没认出来的错。关掉设置再打开试试，还不行就重启风',
    );
    expect(text).not.toMatch(/permission denied|Something odd/);
  });

  it('执行条重跑：下一步是紧跟着的「重试」按钮', () => {
    expect(rerunFailureText('没能整轮重跑', new Error('socket hang up'))).toBe(
      '没能整轮重跑：连不上风的后台，稍后再试。',
    );
    expect(rerunFailureText('没能按改过的这一步重跑', new Error('Cannot read x'))).toBe(
      '没能按改过的这一步重跑：出了没认出来的错。',
    );
  });

  it('回到这句之前：查恢复点和还原没成都换成人话', () => {
    expect(fileStateOf(undefined, 100, 'claude', 'Request aborted by peer').text).toBe(
      '没能查到恢复点：出了没认出来的错，关掉菜单再打开试试',
    );
    const retry: RestoreOptionLike = {
      ok: false,
      retry: true,
      reason: 'ETIMEDOUT',
      createdAt: 0,
      checkedAt: 100,
    };
    expect(fileStateOf(retry, 100, 'claude', '').text).toBe(
      '没能查到恢复点：等太久没有回应，稍后再试，关掉菜单再打开试试',
    );
    expect(
      fileStateOf({ ...retry, retry: false, reason: 'not a git repository' }, 100, 'claude', '')
        .text,
    ).toBe('出了没认出来的错，文件退不了');
    expect(restoreFailureText(new Error('Something odd happened'), '只退文件')).toBe(
      '没能回到这句之前：出了没认出来的错。再点一次「只退文件」试试',
    );
  });

  it('资料库打开、定位文件', () => {
    expect(fileActionFailure('没能打开', 'Failed to open path')).toBe(
      '没能打开：出了没认出来的错。确认文件还在资料文件夹里，再试一次',
    );
    expect(fileActionFailure('没能打开', '文件不在知识索引里，请重新搜索后再操作')).toBe(
      '没能打开：文件不在知识索引里，请重新搜索后再操作',
    );
  });

  it('Gemini 扩展文件夹', () => {
    expect(folderFailureText(new Error("EPERM: operation not permitted, open 'C:\\x'"))).toBe(
      '没打开扩展文件夹：没有权限打开它。再点一次「打开扩展文件夹」试试',
    );
    expect(folderFailureText('')).toBe(
      '没打开扩展文件夹：原因不明。再点一次「打开扩展文件夹」试试',
    );
  });

  it('帮手对话清理', () => {
    expect(
      cleanupFailureText(
        '没能读到帮手对话列表：',
        '自动清理没能完成（原因：EBUSY: resource busy or locked）',
        '。重启风再试',
      ),
    ).toBe('没能读到帮手对话列表：自动清理没能完成（原因：文件被别的程序占着，关掉那个程序再试）');
    expect(cleanupFailureText('没能删除帮手对话：', '', '。再点一次「全部删除」试试')).toBe(
      '没能删除帮手对话：原因不明。再点一次「全部删除」试试',
    );
  });
});

describe('这几处源码不再直接取报错原文往界面上贴', () => {
  const root = new URL('../../', import.meta.url);
  const files = [
    'apps/ui/src/host/react.tsx',
    'apps/ui/src/components/settings/ModelServices.tsx',
    'apps/ui/src/components/settings/DispatchMembers.tsx',
    'plugins/canvas/client/ui/ExportDialog.tsx',
    'plugins/memory/client/ui/MemorySyncClients.tsx',
    'plugins/render-run/client/ui/ExecutionBar.tsx',
    'plugins/render-run/client/ui/S19.tsx',
    'plugins/knowledge/client/ui/KnowledgeCenter.tsx',
    'plugins/gemini-bridge/client/ui/connection.ts',
    'plugins/session-cleanup/client/ui/session.ts',
  ];

  it.each(files)('%s', (file) => {
    const source = readFileSync(new URL(file, root), 'utf8');
    expect(source).not.toMatch(/instanceof Error \? \w+\.message/);
    expect(source).not.toMatch(/className="state-code"/);
    expect(source).not.toMatch(/\$\{\s*(?:client\.error|result\.reason)\b/);
  });
});

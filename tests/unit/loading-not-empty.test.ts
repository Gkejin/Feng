// 加载中显示加载状态，不显示「空」（走查第 47、49 条）：
// 记忆页、资料库、写小说这些异步读的列表，第一次读回来之前不说「还没有」「已读进 0 份」「还没接上」。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { listPhase } from '../../apps/ui/src/host/kit/list-phase';
import { folderListView } from '../../plugins/memory/client/ui/model';
import { notesSummary } from '../../plugins/knowledge/client/ui/excerpt';

const read = (file: string): string =>
  readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');

describe('宿主的四态判断 listPhase', () => {
  it('没读回来是加载中，哪怕列表是空数组', () => {
    expect(listPhase({ loaded: false, count: 0 })).toBe('loading');
  });

  it('读回来了才分空和有', () => {
    expect(listPhase({ loaded: true, count: 0 })).toBe('empty');
    expect(listPhase({ loaded: true, count: 3 })).toBe('ready');
  });

  it('读失败优先说失败，不说空', () => {
    expect(listPhase({ loaded: true, error: '读不到', count: 0 })).toBe('error');
    expect(listPhase({ loaded: false, error: '读不到', count: 0 })).toBe('error');
    expect(listPhase({ loaded: true, error: '', count: 0 })).toBe('empty');
  });
});

describe('记忆页的几组文件夹清单', () => {
  it('便签清单没回来：加载中，不说「还没接上记忆文件夹」', () => {
    expect(folderListView({ listed: false, rulesPath: '', rulesListed: false, count: 0 })).toBe(
      'loading',
    );
  });

  it('知道文件夹在哪、这组文件还没读回来：加载中，不说「文件夹里还没有文件」', () => {
    expect(
      folderListView({ listed: true, rulesPath: 'D:/记忆', rulesListed: false, count: 0 }),
    ).toBe('loading');
  });

  it('清单回来了、确实没接文件夹：才说没接上', () => {
    expect(folderListView({ listed: true, rulesPath: '', rulesListed: false, count: 0 })).toBe(
      'no-folder',
    );
  });

  it('都读回来了：空就是空，有就列', () => {
    expect(
      folderListView({ listed: true, rulesPath: 'D:/记忆', rulesListed: true, count: 0 }),
    ).toBe('empty');
    expect(
      folderListView({ listed: true, rulesPath: 'D:/记忆', rulesListed: true, count: 2 }),
    ).toBe('list');
  });
});

describe('资料库的概况那句', () => {
  it('还没读完这个文件夹：不写「已读进 0 份资料」', () => {
    expect(notesSummary({ directory: 'D:/资料', scanned: false, notes: 0, links: 0 })).toBe('');
  });

  it('没选文件夹：不写', () => {
    expect(notesSummary({ directory: '', scanned: true, notes: 0, links: 0 })).toBe('');
  });

  it('读完了才写读进几份', () => {
    expect(notesSummary({ directory: 'D:/资料', scanned: true, notes: 546, links: 12 })).toContain(
      '已读进 546 份资料、12 处链接',
    );
  });
});

describe('各页用这些判断画四态（防回退）', () => {
  it('记忆页按 folderListView 出骨架和空状态', () => {
    const page = read('plugins/memory/client/ui/MemoryPage.tsx');
    expect(page).toContain('folderListView');
    expect(page).toContain('rulesListed');
  });

  it('资料库的概况那句走 notesSummary，空串时整行不画', () => {
    const page = read('plugins/knowledge/client/ui/KnowledgeCenter.tsx');
    expect(page).toContain('notesSummary(');
    expect(page).not.toMatch(/已读进 \$\{/u);
  });

  it('写小说的作品列表没读回来时说「正在读」，不说「还没有作品」', () => {
    const app = read('plugins/novel/client/ui/NovelApp.tsx');
    expect(app).toContain('listPhase(');
    expect(app).toContain('正在读作品列表');
    expect(app).not.toContain('novels ?? []');
  });

  it('设置里自己的插件、主题，写小说的模型服务：读回来之前不说「还没有」', () => {
    expect(read('apps/ui/src/components/settings/UserPlugins.tsx')).toContain('正在读插件文件夹');
    expect(read('apps/ui/src/components/settings/UserThemes.tsx')).toContain('正在读主题文件夹');
    expect(read('plugins/novel/client/ui/SettingsDialog.tsx')).toContain(
      'services !== null && services.length === 0',
    );
  });

  it('任务中心的已结束组展开后没取回来时说「正在读取」', () => {
    expect(read('plugins/task-board/client/ui/CenterFinished.tsx')).toContain('正在读取…');
  });
});

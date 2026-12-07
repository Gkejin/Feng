import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  applyPreviewState,
  closePreview,
  extensionOf,
  isAbsoluteLocalPath,
  middleEllipsis,
  middleEllipsisKeepTail,
  isLocalAppUrl,
  localAppUrlOf,
  openPreview,
  openPreviewUrl,
  previewKindOf,
  previewNameOf,
  previewState,
  refreshPreview,
  resetPreview,
  RECENTS_LIMIT,
} from './store';

function sourceOf(path: string): Record<string, unknown> {
  return { path, name: previewNameOf(path), kind: previewKindOf(path) ?? 'html' };
}

describe('预览：本机路径', () => {
  it('只认完整路径：盘符、网络共享、POSIX 根；相对路径不认', () => {
    expect(isAbsoluteLocalPath('C:\\work\\a.txt')).toBe(true);
    expect(isAbsoluteLocalPath('d:/a')).toBe(true);
    expect(isAbsoluteLocalPath('\\\\server\\share\\a.txt')).toBe(true);
    expect(isAbsoluteLocalPath('/home/me/a.txt')).toBe(true);
    expect(isAbsoluteLocalPath('work\\a.txt')).toBe(false);
    expect(isAbsoluteLocalPath('C:a.txt')).toBe(false);
    expect(isAbsoluteLocalPath('')).toBe(false);
  });
});

describe('预览：类型与名字', () => {
  it('只有网页和图片算能预览', () => {
    expect(previewKindOf('C:\\工作\\a.html')).toBe('html');
    expect(previewKindOf('b.HTM')).toBe('html');
    expect(previewKindOf('c.jpeg')).toBe('image');
    expect(previewKindOf('d.svg')).toBe('image');
    expect(previewKindOf('e.pdf')).toBe('pdf');
    expect(previewKindOf('f.txt')).toBeNull();
    expect(previewKindOf('')).toBeNull();
  });

  it('取扩展名和文件名，反斜杠与正斜杠都认', () => {
    expect(extensionOf('C:\\a\\b.PNG')).toBe('png');
    expect(extensionOf('/tmp/x.tar.gz')).toBe('gz');
    expect(extensionOf('没有扩展名')).toBe('');
    expect(previewNameOf('C:\\a\\示例 页面.html')).toBe('示例 页面.html');
    expect(previewNameOf('a.png')).toBe('a.png');
  });

  it('路径中间省略，头尾都留着', () => {
    expect(middleEllipsis('短', 10)).toBe('短');
    const long = 'C:/repo/feng/数据/我的/项目/风/方案/界面设计规范/非常长的文件名.html';
    const cut = middleEllipsis(long, 20);
    expect(cut.length).toBe(20);
    expect(cut.startsWith('C:/')).toBe(true);
    expect(cut).toContain('…');
  });

  it('路径与原因省略时保住尾部文件名', () => {
    const path = 'C:\\Users\\someone-else\\Documents\\项目归档\\2026 年\\季度报告.html';
    const reason = '没加载出来：' + path;
    expect(middleEllipsisKeepTail(path, 32)).toBe('C:\\Users\\someone-else\\…季度报告.html');
    const reasonCut = middleEllipsisKeepTail(reason, 36);
    expect(reasonCut.endsWith('季度报告.html')).toBe(true);
    expect(reasonCut).toContain('…');
    expect(reasonCut).not.toContain('项目归档');
  });
});

describe('预览：状态照主进程的来', () => {
  beforeEach(() => {
    resetPreview();
  });

  it('加载中开出窗格，加载完成才算显示', () => {
    applyPreviewState({
      status: 'loading',
      visible: false,
      url: 'preview://local/C%3A/a.html',
      source: sourceOf('C:\\a.html'),
      failure: null,
    });
    expect(previewState().open).toBe(true);
    expect(previewState().status).toBe('loading');
    expect(previewState().visible).toBe(false);
    applyPreviewState({
      status: 'ready',
      visible: true,
      url: 'preview://local/C%3A/a.html',
      source: sourceOf('C:\\a.html'),
      failure: null,
    });
    expect(previewState().visible).toBe(true);
  });

  it('最近看过的排在最前、同一个来源只留一条、最多十个', () => {
    for (let index = 0; index < RECENTS_LIMIT + 3; index += 1) {
      applyPreviewState({
        status: 'ready',
        visible: true,
        url: '',
        source: sourceOf(`C:\\a\\${index}.png`),
        failure: null,
      });
    }
    expect(previewState().recents).toHaveLength(RECENTS_LIMIT);
    expect(previewState().recents[0]?.name).toBe('12.png');
    applyPreviewState({
      status: 'ready',
      visible: true,
      url: '',
      source: sourceOf('C:\\a\\5.png'),
      failure: null,
    });
    expect(previewState().recents).toHaveLength(RECENTS_LIMIT);
    expect(previewState().recents[0]?.name).toBe('5.png');
  });

  it('打不开的样子照搬，认不出的原因按打不开算', () => {
    applyPreviewState({
      status: 'failed',
      visible: false,
      url: '',
      source: sourceOf('C:\\a\\没有.html'),
      failure: {
        reason: 'missing',
        title: '打不开这个文件',
        message: '文件不在了：C:\\a\\没有.html',
        filePath: 'C:\\a\\没有.html',
      },
    });
    expect(previewState().failure?.reason).toBe('missing');
    expect(previewState().failure?.title).toBe('打不开这个文件');
    expect(previewState().failure?.filePath).toContain('没有.html');
    applyPreviewState({
      status: 'failed',
      visible: false,
      url: '',
      source: null,
      failure: {
        reason: '谁知道',
        title: '显示不了「a.html」',
        message: '坏了',
        filePath: 'C:/a.html',
      },
    });
    expect(previewState().failure?.reason).toBe('load-failed');
  });

  it('状态认不出来就整条丢掉，不把窗格弄乱', () => {
    applyPreviewState({ status: '乱写', visible: true, url: '' });
    expect(previewState().status).toBe('idle');
    expect(previewState().open).toBe(false);
  });

  it('没接上界面桥的时候打开不成，也不会崩', () => {
    expect(openPreview('C:\\a\\x.png')).toBe(false);
    expect(openPreview('C:\\a\\x.pdf')).toBe(false);
    refreshPreview();
    closePreview();
    expect(previewState().open).toBe(false);
  });
});

describe('本机应用地址入口', () => {
  it('和主进程同一个判断：localhost、127.x 与 IPv6 回环都算', () => {
    expect(localAppUrlOf('http://localhost:3000/app')).toBe('http://localhost:3000/app');
    expect(localAppUrlOf('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080/');
    expect(localAppUrlOf('http://127.0.0.2:8080')).toBe('http://127.0.0.2:8080/');
    expect(isLocalAppUrl('http://[::1]:3000')).toBe(true);
  });

  it('填进来的不是本机地址：不开预览，回那一句给填地址的地方', () => {
    resetPreview();
    expect(openPreviewUrl('https://example.com/')).toBe('只能预览本机地址（localhost、127.0.0.1）');
    expect(openPreviewUrl('example.com')).toBe('只能预览本机地址（localhost、127.0.0.1）');
    expect(openPreviewUrl('不是地址')).toBe('这个地址格式不对');
    // 没写协议的本机地址按 http 补上，判得过（这里没有主进程，不会真开）
    expect(openPreviewUrl('localhost:3000')).toBe('');
    expect(previewState().open).toBe(false);
    expect(previewState().source).toBeNull();
  });

  it('外网、局域网、0.0.0.0 与坏地址不算本机应用', () => {
    expect(isLocalAppUrl('https://example.com')).toBe(false);
    expect(isLocalAppUrl('http://192.168.1.2:3000')).toBe(false);
    expect(isLocalAppUrl('http://0.0.0.0:3000')).toBe(false);
    expect(isLocalAppUrl('不是地址')).toBe(false);
  });

  it('主进程来源里的 PDF 与本机应用不会被误读成 HTML', () => {
    resetPreview();
    applyPreviewState({
      status: 'ready',
      visible: true,
      url: 'preview://local/C%3A/a.pdf',
      source: { path: 'C:\\a.pdf', name: 'a.pdf', kind: 'pdf' },
      failure: null,
    });
    expect(previewState().source?.kind).toBe('pdf');
    applyPreviewState({
      status: 'ready',
      visible: true,
      url: 'http://localhost:3000/',
      source: { path: 'http://localhost:3000/', name: 'localhost:3000', kind: 'app' },
      failure: null,
    });
    expect(previewState().source?.kind).toBe('app');
  });
});

describe('预览：打开没成要说', () => {
  const host = globalThis as { window?: unknown };
  afterEach(() => {
    delete host.window;
    resetPreview();
  });

  it('主进程那边打开直接出错：不一直停在「正在打开…」，改成打不开并写原因', async () => {
    host.window = {
      fengApp: { previewOpen: () => Promise.reject(new Error('预览窗口没建起来')) },
    };
    expect(openPreview('C:/a/x.png')).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(previewState().status).toBe('failed');
    expect(previewState().failure).toEqual({
      reason: 'load-failed',
      title: '打不开这个文件',
      message: '预览窗口没建起来',
      filePath: 'C:/a/x.png',
    });
  });

  it('先开甲再开乙，甲的回话晚到：不把窗格换回甲；关上以后晚到的回话也不把窗格再打开', async () => {
    const replies: ((view: Record<string, unknown>) => void)[] = [];
    host.window = {
      fengApp: {
        previewOpen: () =>
          new Promise((resolve) => {
            replies.push(resolve);
          }),
        previewHide: () => Promise.resolve({ status: 'idle', visible: false, url: '' }),
      },
    };
    const reply = (path: string) => ({
      status: 'ready',
      visible: true,
      url: 'preview://local/x',
      source: sourceOf(path),
      failure: null,
    });
    openPreview('C:/a/甲.png');
    openPreview('C:/a/乙.png');
    replies[1]?.(reply('C:/a/乙.png'));
    replies[0]?.(reply('C:/a/甲.png'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(previewState().source?.path).toBe('C:/a/乙.png');

    openPreview('C:/a/丙.png');
    closePreview();
    replies[2]?.(reply('C:/a/丙.png'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(previewState().open).toBe(false);
  });
});

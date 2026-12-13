import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** 外壳主进程起不来单测（要 Electron 运行时），这里只钉住启动顺序：窗口不干等基座握手。 */
const mainSource = readFileSync(new URL('../main.ts', import.meta.url), 'utf8');

function startBody(): string {
  const index = mainSource.indexOf('async function start(): Promise<void>');
  expect(index).toBeGreaterThanOrEqual(0);
  return mainSource.slice(index);
}

describe('t48 启动：窗口不干等基座握手', () => {
  it('先建窗，握手在后台接着等', () => {
    const body = startBody();
    const createIndex = body.indexOf('await createWindow();');
    // 只认 start() 末尾「void waitStartupHandshakeOnce()」那句；前面 replayJournalOnStartup 回调里也有 await 同函数，别先撞上。
    const waitIndex = body.indexOf('void waitStartupHandshakeOnce()');
    expect(createIndex).toBeGreaterThanOrEqual(0);
    expect(waitIndex).toBeGreaterThan(createIndex);
  });

  it('建窗前面不再有握手宽限的竞速', () => {
    expect(mainSource).not.toContain('WINDOW_HANDSHAKE_GRACE_MS');
    expect(mainSource).not.toContain('Promise.race');
  });

  it('窗口首帧画好就显示启动页', () => {
    expect(mainSource).toContain("window.once('ready-to-show'");
    // 首帧万一画不成，加载收尾也把窗口露出来。
    expect(mainSource).toContain(
      'if (showWhenReady && !window.isDestroyed() && !window.isVisible())',
    );
  });
});

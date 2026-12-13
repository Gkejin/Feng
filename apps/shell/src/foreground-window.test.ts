// 覆盖：呼出随手记时读前台窗口（脚本内容、输出解析、失败静默降级）
import { describe, expect, it, vi } from 'vitest';
import {
  encodePowerShell,
  foregroundScript,
  handleToDecimal,
  parseForegroundOutput,
  probeForegroundWindow,
  SOURCE_TITLE_MAX,
} from './foreground-window';

describe('读前台窗口', () => {
  it('不是 Windows 直接给 null，不起进程', async () => {
    const run = vi.fn();
    await expect(probeForegroundWindow(['1'], { platform: 'linux', run })).resolves.toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it('在 Windows 上起隐藏的 PowerShell，读到标题和程序名', async () => {
    const run = vi.fn(() =>
      Promise.resolve(
        '{"title":"周报.docx - Word","app":"Microsoft Word","process":"WINWORD"}\r\n',
      ),
    );
    const found = await probeForegroundWindow(['123', '456'], { platform: 'win32', run });
    expect(found).toEqual({ title: '周报.docx - Word', app: 'Microsoft Word' });
    const [file, args, timeout] = run.mock.calls[0] as unknown as [string, string[], number];
    expect(file).toBe('powershell');
    expect(args).toContain('-NoProfile');
    expect(args).toContain('-EncodedCommand');
    expect(timeout).toBeGreaterThan(0);
    const script = Buffer.from(args.at(-1)!, 'base64').toString('utf16le');
    expect(script).toContain('$skip = @(123,456)');
    expect(script).toContain('GetForegroundWindow');
  });

  it('超时、出错都静默给 null', async () => {
    const run = vi.fn(() => Promise.reject(new Error('timeout')));
    await expect(probeForegroundWindow([], { platform: 'win32', run })).resolves.toBeNull();
  });

  it('读到的是风自己就当没读到', () => {
    expect(
      parseForegroundOutput('{"title":"风","app":"风","process":"风"}', ['风.exe']),
    ).toBeNull();
  });

  it('不是那份 JSON、或两样都空，给 null', () => {
    expect(parseForegroundOutput('')).toBeNull();
    expect(parseForegroundOutput('{}')).toBeNull();
    expect(parseForegroundOutput('not json')).toBeNull();
    expect(parseForegroundOutput('[1,2]')).toBeNull();
  });

  it('超长标题截断、空白压成一个', () => {
    const long = 'a'.repeat(SOURCE_TITLE_MAX + 50);
    const found = parseForegroundOutput(JSON.stringify({ title: `  ${long}\n`, app: ' 某程序 ' }));
    expect(found?.title.length).toBe(SOURCE_TITLE_MAX);
    expect(found?.app).toBe('某程序');
  });

  it('句柄只认十进制数字，别的不拼进脚本', () => {
    expect(foregroundScript(['12', 'x; rm', '34'])).toContain('$skip = @(12,34)');
  });

  it('句柄按字节序读成十进制', () => {
    const wide = Buffer.alloc(8);
    wide.writeBigUInt64LE(987654321n);
    expect(handleToDecimal(wide)).toBe('987654321');
    const narrow = Buffer.alloc(4);
    narrow.writeUInt32LE(42);
    expect(handleToDecimal(narrow)).toBe('42');
    expect(handleToDecimal(Buffer.alloc(2))).toBeNull();
  });

  it('EncodedCommand 是 UTF-16LE 的 base64', () => {
    expect(Buffer.from(encodePowerShell('ab'), 'base64')).toEqual(Buffer.from('ab', 'utf16le'));
  });
});

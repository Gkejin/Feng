import { describe, expect, it } from 'vitest';
import { MEMORY_STATE_EVENT, isMemoryCommandOp, parseMemoryStateEvent } from './memory';
import {
  checkUserMcpEntries,
  isUserMcpEntry,
  isUserMcpFileName,
  parseUserMcpFile,
  withUserMcpServers,
} from './user-mcp';

const json = (value: unknown): string => JSON.stringify(value);

describe('「我的\\MCP」里一份服务器配置', () => {
  it('连网上的、在本机起程序的都认；不写 enabled 算打开，写 false 的读出来但标关着', () => {
    expect(
      parseUserMcpFile(
        '网页搜索.json',
        json({ name: 'web-search', 说明: '联网搜索', url: 'https://example.com/mcp' }),
      ),
    ).toEqual({
      file: '网页搜索.json',
      name: 'web-search',
      description: '联网搜索',
      enabled: true,
      server: { name: 'web-search', url: 'https://example.com/mcp' },
    });
    expect(
      parseUserMcpFile(
        '表格.json',
        json({ name: 'my-tool', command: 'npx', args: ['-y', 'some-mcp-server'], enabled: false }),
      ),
    ).toEqual({
      file: '表格.json',
      name: 'my-tool',
      enabled: false,
      server: { name: 'my-tool', command: 'npx', args: ['-y', 'some-mcp-server'] },
    });
    // 记事本存出来的文件开头常带 BOM。
    expect(
      parseUserMcpFile(
        'a.json',
        `${String.fromCharCode(0xfeff)}${json({ name: 'a', command: 'node' })}`,
      ).server,
    ).toEqual({ name: 'a', command: 'node', args: [] });
  });

  it('密钥一律不收：字段名带密钥字样、地址里带密钥参数或用户名、args 里带密钥开关，都说清哪一项', () => {
    const problem = (value: unknown): string | undefined =>
      parseUserMcpFile('x.json', json(value)).problem;
    expect(problem({ name: 'a', url: 'https://x.dev/mcp', apiKey: 'k' })).toMatch(
      /^不能写密钥（「apiKey」）/u,
    );
    expect(problem({ name: 'a', url: 'https://x.dev/mcp', headers: { Authorization: 'b' } })).toBe(
      '认不出「headers」：只认 name、说明、url、command、args、enabled',
    );
    expect(problem({ name: 'a', command: 'npx', env: { TOKEN: 't' } })).toMatch(/^认不出「env」/u);
    expect(problem({ name: 'a', url: 'https://x.dev/mcp?access_token=t' })).toMatch(
      /^地址里不能带密钥（「access_token」）/u,
    );
    expect(problem({ name: 'a', url: 'https://me:pw@x.dev/mcp' })).toMatch(
      /^地址里不能带用户名和密码/u,
    );
    expect(problem({ name: 'a', command: 'npx', args: ['--api-key', 'sk-1'] })).toMatch(
      /^args 里不能带密钥（「--api-key」）/u,
    );
  });

  it('写错的说清错在哪，能读出来的名字和说明照样带上，记忆页好列', () => {
    expect(parseUserMcpFile('坏.json', '{ name: 1 }')).toEqual({
      file: '坏.json',
      enabled: false,
      problem: '格式不对，不是合法的 JSON',
    });
    expect(parseUserMcpFile('数组.json', '[]').problem).toBe('要写成用 { } 包起来的一份');
    const problem = (value: unknown): string | undefined =>
      parseUserMcpFile('x.json', json(value)).problem;
    expect(problem({ url: 'https://x.dev/mcp' })).toMatch(/^name 要写/u);
    expect(problem({ name: '网页 搜索', url: 'https://x.dev/mcp' })).toMatch(/^name 要写/u);
    expect(problem({ name: 'a' })).toMatch(/^url 和 command 只写一个/u);
    expect(problem({ name: 'a', url: 'https://x.dev', command: 'npx' })).toMatch(
      /^url 和 command 只写一个/u,
    );
    expect(problem({ name: 'a', url: 'ftp://x.dev' })).toBe('url 要以 http:// 或 https:// 开头');
    expect(problem({ name: 'a', url: 'https://x.dev', args: [] })).toBe(
      '连网上的服务器不用写 args',
    );
    expect(problem({ name: 'a', command: ' ' })).toBe('command 不能是空的');
    expect(problem({ name: 'a', command: 'npx', args: '-y' })).toMatch(/^args 要写成一串文字/u);
    expect(problem({ name: 'a', command: 'npx', enabled: 'yes' })).toBe(
      'enabled 只能写 true 或 false',
    );
    expect(parseUserMcpFile('x.json', json({ name: 'a', 说明: '读表格', command: '' }))).toEqual({
      file: 'x.json',
      name: 'a',
      description: '读表格',
      enabled: true,
      problem: 'command 不能是空的',
    });
  });

  it('只认 .json，说明.md 这类不算服务器', () => {
    expect(isUserMcpFileName('网页搜索.json')).toBe(true);
    expect(isUserMcpFileName('A.JSON')).toBe(true);
    expect(isUserMcpFileName('说明.md')).toBe(false);
  });

  it('界面只认长得对的条目', () => {
    expect(isUserMcpEntry(parseUserMcpFile('a.json', json({ name: 'a', command: 'node' })))).toBe(
      true,
    );
    expect(isUserMcpEntry(parseUserMcpFile('坏.json', '{'))).toBe(true);
    expect(isUserMcpEntry({ file: 'a.json' })).toBe(false);
    expect(isUserMcpEntry({ file: 'a.json', enabled: true, server: { name: 'a' } })).toBe(false);
    expect(isUserMcpEntry({ file: 'a.json', enabled: true, problem: 1 })).toBe(false);
  });
});

describe('几份放到一起，交给风', () => {
  const entry = (file: string, value: unknown) => parseUserMcpFile(file, json(value));

  it('name 重了，排在后面的那份算写错', () => {
    const checked = checkUserMcpEntries([
      entry('a.json', { name: 'search', url: 'https://a.dev/mcp' }),
      entry('b.json', { name: 'search', command: 'npx' }),
    ]);
    expect(checked[0]?.server).toBeDefined();
    expect(checked[1]).toEqual({
      file: 'b.json',
      name: 'search',
      enabled: true,
      problem: 'name「search」和「a.json」重了，换一个',
    });
  });

  it('派活给的在前；用户打开着、写对了的接在后面；和派活给的重名就不接', () => {
    const dispatched = [{ name: 'feng-tasks', command: 'node', args: ['server.mjs'], env: [] }];
    const merged = withUserMcpServers(dispatched, [
      entry('a.json', { name: 'web-search', url: 'https://a.dev/mcp' }),
      entry('b.json', { name: 'sheet', command: 'npx', args: ['-y', 'x'] }),
      entry('c.json', { name: 'off', url: 'https://c.dev/mcp', enabled: false }),
      entry('d.json', { name: 'feng-tasks', url: 'https://d.dev/mcp' }),
      entry('e.json', { name: 'bad', url: 'ftp://e.dev' }),
    ]);
    expect(merged).toEqual([
      ...dispatched,
      { name: 'web-search', url: 'https://a.dev/mcp' },
      { name: 'sheet', command: 'npx', args: ['-y', 'x'], env: {} },
    ]);
    expect(withUserMcpServers([], [])).toEqual([]);
  });
});

describe('记忆插件交来的 MCP 列表', () => {
  const event = (mcp: unknown) => ({
    type: MEMORY_STATE_EVENT,
    pluginId: 'memory',
    state: { op: 'listMcp', blocks: [], changes: [], mcp },
  });

  it('长得对的照收，有一条不对整份不认；listMcp 是记忆命令', () => {
    const entry = parseUserMcpFile('a.json', json({ name: 'a', url: 'https://a.dev/mcp' }));
    expect(parseMemoryStateEvent(event([entry]))?.state.mcp).toEqual([entry]);
    expect(parseMemoryStateEvent(event([{ file: 'a.json' }]))).toBeNull();
    expect(parseMemoryStateEvent(event('a.json'))).toBeNull();
    expect(isMemoryCommandOp('listMcp')).toBe(true);
  });
});

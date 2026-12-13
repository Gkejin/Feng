import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

type CurrentAccount = (memberId: string, env: Record<string, string | undefined>) => string | null;

/** 仓库里的 .mjs 靠同名的 .d.mts 出类型；这份不另加声明文件，就地按 Api 用它。 */
interface Api {
  currentAccount: CurrentAccount;
  currentAccountDisplay: CurrentAccount;
}

// @ts-expect-error 模块是 .mjs、没有声明文件，按 Api 用它
const api = (await import('../../plugins/dispatch/quota-account.mjs')) as unknown as Api;
const { currentAccount, currentAccountDisplay } = api;

/** 一次用例一套假的家目录：各家登录文件都造在这里，用完整个临时根永久删掉。 */
const root = mkdtempSync(join(tmpdir(), 'feng-quota-account-'));

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

let seq = 0;

interface FakeHome {
  readonly profile: string;
  readonly appdata: string;
  readonly env: { USERPROFILE: string; APPDATA: string };
}

function freshHome(): FakeHome {
  const dir = join(root, `case-${++seq}`);
  const profile = join(dir, 'profile');
  const appdata = join(dir, 'appdata');
  return { profile, appdata, env: { USERPROFILE: profile, APPDATA: appdata } };
}

/** 照相对位置造一份文件（父目录自己建）。 */
function put(base: string, relative: string, value: unknown): void {
  const file = join(base, relative);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value), 'utf8');
}

/** 摘要该是多少：账号去空格、转小写，跟成员编号拼起来算 SHA-256 取前 12 位（用例自己算，不借被测代码）。 */
function expectedDigest(memberId: string, account: string): string {
  const normalized = account.replace(/\s+/gu, '').toLowerCase();
  return createHash('sha256').update(`${normalized}${memberId}`, 'utf8').digest('hex').slice(0, 12);
}

describe('按成员本机登录信息算账号摘要', () => {
  it('各家从各自那份登录文件里取账号，摘要都是 12 位十六进制', () => {
    const home = freshHome();
    put(home.profile, join('.claude', '.claude.json'), { userID: 'claude-user-3f9c21' });
    put(home.profile, join('.codex', 'auth.json'), { account_id: 'acct_9f1c4a7b0d' });
    put(home.appdata, join('antigravity', 'app_storage.json'), {
      agy: { onboarding: { lastLoginUsername: 'agy-user-42' } },
    });
    mkdirSync(join(home.appdata, 'Tencent', 'Marvis', 'User', 'wxid_ab12cd34ef'), {
      recursive: true,
    });

    const digests = {
      claude: currentAccount('claude', home.env),
      codex: currentAccount('codex', home.env),
      antigravity: currentAccount('antigravity', home.env),
      marvis: currentAccount('marvis', home.env),
    };

    expect(digests).toEqual({
      claude: expectedDigest('claude', 'claude-user-3f9c21'),
      codex: expectedDigest('codex', 'acct_9f1c4a7b0d'),
      antigravity: expectedDigest('antigravity', 'agy-user-42'),
      marvis: expectedDigest('marvis', 'wxid_ab12cd34ef'),
    });
    for (const digest of Object.values(digests)) {
      expect(digest).toMatch(/^[0-9a-f]{12}$/u);
    }
  });

  it('同一个账号反复算摘要不变，原值不出现在摘要里', () => {
    const home = freshHome();
    put(home.profile, join('.claude', '.claude.json'), { userID: 'claude-user-3f9c21' });

    const first = currentAccount('claude', home.env);
    const again = currentAccount('claude', home.env);

    expect(first).toBe(again);
    expect(first).toBe(expectedDigest('claude', 'claude-user-3f9c21'));
    expect(first).not.toContain('claude-user');
  });

  it('邮箱大小写和空格不影响摘要：同一个账号换个写法还是同一个', () => {
    const home = freshHome();
    put(home.profile, join('.codex', 'auth.json'), { email: 'User@Example.COM' });
    const upper = currentAccount('codex', home.env);

    put(home.profile, join('.codex', 'auth.json'), { email: '  user@example.com  ' });
    const lower = currentAccount('codex', home.env);

    expect(upper).toBe(expectedDigest('codex', 'user@example.com'));
    expect(lower).toBe(upper);
  });

  it('codex 有 account_id 就认它，auth.json 里别的字段不掺进来', () => {
    const home = freshHome();
    put(home.profile, join('.codex', 'auth.json'), {
      account_id: 'acct_9f1c4a7b0d',
      email: 'user@example.com',
      last_refresh: '2026-12-05T02:00:00Z',
    });
    expect(currentAccount('codex', home.env)).toBe(expectedDigest('codex', 'acct_9f1c4a7b0d'));

    put(home.profile, join('.codex', 'auth.json'), {
      account_id: 'acct_9f1c4a7b0d',
      email: 'user@example.com',
      last_refresh: '2026-12-06T09:30:00Z',
    });
    expect(currentAccount('codex', home.env)).toBe(expectedDigest('codex', 'acct_9f1c4a7b0d'));
  });

  it('带令牌的那几份文件不看：只在 .credentials.json 里写了账号也算读不到', () => {
    const home = freshHome();
    put(home.profile, join('.claude', '.credentials.json'), { userID: 'claude-user-3f9c21' });
    put(home.profile, join('.codex', 'oauth_creds.json'), { account_id: 'acct_9f1c4a7b0d' });

    expect(currentAccount('claude', home.env)).toBeNull();
    expect(currentAccount('codex', home.env)).toBeNull();
  });

  it('文件缺失、字段是空的、JSON 读坏了、env 里没根目录，都给 null', () => {
    const home = freshHome();

    expect(currentAccount('claude', home.env)).toBeNull();
    expect(currentAccount('codex', home.env)).toBeNull();
    expect(currentAccount('antigravity', home.env)).toBeNull();
    expect(currentAccount('marvis', home.env)).toBeNull();

    put(home.profile, join('.claude', '.claude.json'), { userID: '   ' });
    expect(currentAccount('claude', home.env)).toBeNull();

    const broken = join(home.profile, '.codex', 'auth.json');
    mkdirSync(dirname(broken), { recursive: true });
    writeFileSync(broken, '{ not json', 'utf8');
    expect(currentAccount('codex', home.env)).toBeNull();

    expect(currentAccount('claude', {})).toBeNull();
    expect(currentAccount('claude', { APPDATA: home.appdata })).toBeNull();
    expect(currentAccount('marvis', { USERPROFILE: home.profile })).toBeNull();
  });

  it('不认识的成员、空的成员编号都给 null', () => {
    const home = freshHome();
    put(home.profile, join('.claude', '.claude.json'), { userID: 'claude-user-3f9c21' });

    expect(currentAccount('feng', home.env)).toBeNull();
    expect(currentAccount('gemini', home.env)).toBeNull();
    expect(currentAccount('', home.env)).toBeNull();
    expect(currentAccount('   ', home.env)).toBeNull();
  });

  it('显示名：邮箱打码，@ 前只留前两个字符，@ 后照旧', () => {
    const home = freshHome();
    put(home.profile, join('.codex', 'auth.json'), { email: 'user@example.com' });
    expect(currentAccountDisplay('codex', home.env)).toBe('us***@example.com');
  });

  it('显示名：不是邮箱回 null，不把原值露出来', () => {
    const home = freshHome();
    put(home.profile, join('.codex', 'auth.json'), { account_id: 'acct_9f1c4a7b0d' });
    expect(currentAccountDisplay('codex', home.env)).toBeNull();
  });

  it('显示名：读不到账号回 null', () => {
    const home = freshHome();
    expect(currentAccountDisplay('codex', home.env)).toBeNull();
    expect(currentAccountDisplay('nobody', home.env)).toBeNull();
  });

  it('Marvis 装着一个账号才算得出，几个分不出就用不上', () => {
    const home = freshHome();
    const users = join(home.appdata, 'Tencent', 'Marvis', 'User');
    mkdirSync(join(users, 'wxid_ab12cd34ef'), { recursive: true });
    expect(currentAccount('marvis', home.env)).toBe(expectedDigest('marvis', 'wxid_ab12cd34ef'));

    mkdirSync(join(users, 'wxid_zz99'), { recursive: true });
    expect(currentAccount('marvis', home.env)).toBeNull();
  });
});

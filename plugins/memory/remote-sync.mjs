/**
 * 记忆远程 Git 同步：把记忆同步文件提交到用户自己的 Git 仓库并推送。
 * 这里只经受控 exec 调系统 git、经 ctx.fs 读写工作副本；不 import fs / child_process，
 * 也不读、不存、不转交任何令牌或密码——登录一律交给系统现有 Git 凭据机制。
 */
import { join } from 'node:path';

/** 远程工作副本里只放这一个文件；文件名与本机同步文件一致，便于用户自己看。 */
export const REMOTE_FILE_NAME = '风-记忆同步.md';
/** 工作副本放在插件私有数据目录下，不碰用户的同步目录和真实仓库。 */
export const REMOTE_WORKDIR_NAME = '远程记忆仓库';

/** 每条 git 命令都带上的跨平台配置：长路径、不自动转换换行，免得同一份记忆每台机器都显示改动。 */
const GIT_PREFIX = ['-c', 'core.longpaths=true', '-c', 'core.autocrlf=false'];

const STEP_ORDER = ['url', 'workspace', 'fetch', 'write', 'commit', 'push'];
const STEP_LABELS = Object.freeze({
  url: '仓库地址',
  workspace: '本地工作副本',
  fetch: '拉取远程',
  write: '写记忆文件',
  commit: '提交',
  push: '推送',
});

/** 网络步骤给足时间，但仍有时限：桌面应用不能因为等凭据无限挂着。 */
const NETWORK_TIMEOUT_MS = 60_000;
/** 自动提交用风自己的身份，不去读用户全局 Git 配置；也不弹签名框，免得卡住界面。 */
const COMMIT_IDENTITY = [
  '-c',
  'user.name=风',
  '-c',
  'user.email=feng@localhost',
  '-c',
  'commit.gpgsign=false',
];

const SUPPORTED_SCHEMES = new Set(['https', 'http', 'ssh', 'git', 'file']);

function str(value, fallback = '') {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback;
}

/** stderr 只留末几行，够定位问题又不把界面撑爆。 */
function tail(text, lines = 8, max = 600) {
  const kept = String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .slice(-lines)
    .join('\n');
  return kept.length > max ? kept.slice(-max) : kept;
}

/**
 * 地址校验：只收明确的 Git 地址写法，带用户名、口令或令牌的一律拒绝。
 * 返回 code 供体检和界面区分「没填」「带凭据」「写法不认识」。
 */
export function parseRemoteUrl(raw) {
  const url = typeof raw === 'string' ? raw.trim() : '';
  if (url === '') {
    return {
      ok: false,
      code: 'empty',
      url: '',
      error: '没填远程仓库地址',
      hint: '想推到自己的 Git 仓库就填地址；不填时只做本机同步',
    };
  }
  if (/\s/.test(url)) {
    return {
      ok: false,
      code: 'format',
      url: '',
      error: '地址里有空格或换行',
      hint: '到仓库网页复制完整地址，整段粘进来',
    };
  }
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(url);
  if (scheme !== null) {
    const name = (scheme[1] ?? '').toLowerCase();
    if (!SUPPORTED_SCHEMES.has(name)) {
      return {
        ok: false,
        code: 'scheme',
        url: '',
        error: `不认识的地址开头：${name}://`,
        hint: '支持 https、ssh、git、file 开头，或 git@主机:路径 这种写法',
      };
    }
    const rest = url.slice(scheme[0].length);
    const cut = rest.search(/[/?#]/);
    const host = cut < 0 ? rest : rest.slice(0, cut);
    const path = cut < 0 ? '' : rest.slice(cut);
    if (name === 'file') {
      // file:///C:/目录/仓库.git：主机名可以为空，但必须带仓库路径。
      if (path.trim() === '' || path.trim() === '/') {
        return {
          ok: false,
          code: 'format',
          url: '',
          error: '地址里缺仓库路径',
          hint: '本机仓库写成 file:///C:/目录/仓库.git 这样；网络仓库用 https 或 ssh 地址',
        };
      }
      return { ok: true, code: '', url, error: '', hint: '' };
    }
    if (host === '') {
      return {
        ok: false,
        code: 'format',
        url: '',
        error: '地址里缺主机名',
        hint: '照仓库网页上的克隆地址填，例如 https://example.com/用户名/仓库.git',
      };
    }
    if (host.includes('@')) {
      return {
        ok: false,
        code: 'credentials',
        url: '',
        error: '地址里带了用户名、口令或令牌',
        hint: '风不经手任何凭据：把 user:token@ 这段删掉，推送时由系统 Git 凭据管理器登录',
      };
    }
    return { ok: true, code: '', url, error: '', hint: '' };
  }
  if (/^[^/@\s]+@[^/:\s]+:\S+$/.test(url)) {
    // git@github.com:用户名/仓库.git：合法的 SSH 写法，@ 前面是固定用户名，不是口令。
    return { ok: true, code: '', url, error: '', hint: '' };
  }
  return {
    ok: false,
    code: 'format',
    url: '',
    error: '看不出这是哪种 Git 地址',
    hint: '用 https://… 或 git@主机:路径 的克隆地址；本机路径请写成 file:// 开头',
  };
}

/** 按 git 的报错分诊，界面直接用这句话告诉用户改哪里。 */
export function hintForGitFailure(text) {
  const value = String(text ?? '');
  if (/ENOENT|不是内部或外部命令|command not found/i.test(value)) {
    return '这台电脑没装 Git 或 Git 不在 PATH：装上 Git for Windows，重开风再试';
  }
  if (
    /Authentication failed|could not read Username|could not read Password|terminal prompts disabled|Permission denied|publickey|Host key verification failed/i.test(
      value,
    )
  ) {
    return '系统 Git 凭据里没有这个仓库的登录：先在命令行执行一次 git push 完成登录，再回来上传；不要在这里填令牌或密码';
  }
  if (/non-fast-forward|fetch first|\[rejected\]|failed to push some refs/i.test(value)) {
    return '远程已有别的电脑推上来的提交：先在本地 Git 里拉取合并，再回来上传';
  }
  if (/does not appear to be a git repository|repository .* not found|not found|404/i.test(value)) {
    return '仓库不存在或地址写错：到仓库网页复制完整克隆地址再填';
  }
  if (
    /Could not resolve host|unable to access|Connection refused|Could not connect|timed out/i.test(
      value,
    )
  ) {
    return '连不上仓库：检查网络、代理和地址，再点上传';
  }
  return '照上面的 Git 报错改：多半是地址、凭据或网络；改完再点上传';
}

/** 插件没拿到受控执行或数据目录时也回同一形状，界面不用分两套。 */
export function remoteProblem(message, hint, at = Date.now()) {
  return {
    status: 'error',
    remote: '',
    directory: '',
    steps: STEP_ORDER.map((id) =>
      id === 'workspace'
        ? {
            id,
            label: STEP_LABELS[id],
            status: 'failed',
            message,
            ...(hint === '' ? {} : { hint }),
          }
        : { id, label: STEP_LABELS[id], status: 'skipped', message: '' },
    ),
    error: `第 2 步「本地工作副本」没做成：${message}`,
    hint,
    at,
  };
}

/** 本地目录里已有不是本仓库的文件时先停下，别把用户的文件搅进提交。 */
async function hasForeignFiles(fs, directory) {
  try {
    const names = await fs.list(directory);
    return names.length > 0;
  } catch {
    return false;
  }
}

/**
 * 跑一次远程同步。所有预期失败都收进 steps 里回包，不抛异常；
 * 调用方负责串行调用，避免同一工作副本上并发抢 .git/index.lock。
 */
export async function syncMemoryToRemote(deps, options = {}) {
  const exec = deps?.exec;
  const fs = deps?.fs;
  const clean = typeof deps?.redact === 'function' ? deps.redact : (text) => text;
  const at = typeof options.now === 'number' ? options.now : Date.now();
  const directory = str(options.directory);
  const content = typeof options.content === 'string' ? options.content : '';
  const message = str(options.message, '记忆同步：更新记忆文件');
  const timeoutMs = typeof options.timeoutMs === 'number' ? options.timeoutMs : NETWORK_TIMEOUT_MS;

  const parsed = parseRemoteUrl(options.url);
  const steps = new Map();
  const record = (id, status, text, hint = '') => {
    steps.set(id, {
      id,
      label: STEP_LABELS[id],
      status,
      message: clean(String(text ?? '')),
      ...(hint === '' ? {} : { hint }),
    });
  };
  const finish = (status, extra = {}) => ({
    status,
    remote: parsed.ok ? parsed.url : '',
    directory,
    steps: STEP_ORDER.map(
      (id) => steps.get(id) ?? { id, label: STEP_LABELS[id], status: 'skipped', message: '' },
    ),
    at,
    ...extra,
  });
  const failed = (id, summary, hint) =>
    finish('error', {
      error: `第 ${STEP_ORDER.indexOf(id) + 1} 步「${STEP_LABELS[id]}」没做成：${summary}`,
      hint,
    });

  if (parsed.code === 'empty') {
    record('url', 'skipped', '没填仓库地址');
    return finish('disabled', { hint: parsed.hint });
  }
  if (!parsed.ok) {
    record('url', 'failed', parsed.error, parsed.hint);
    return finish('error', {
      error: `第 1 步「仓库地址」没过：${parsed.error}`,
      hint: parsed.hint,
    });
  }
  record('url', 'ok', '地址可用，登录交给系统 Git');

  if (typeof exec?.run !== 'function' || fs === undefined || directory === '') {
    return remoteProblem(
      '插件没拿到受控执行接口或自己的数据目录',
      '重启风或升级后再试；记忆本身已经保存，不受影响',
      at,
    );
  }

  async function git(args, cwd = directory) {
    return exec.run('git', [...GIT_PREFIX, ...args], {
      cwd,
      timeoutMs,
      // 桌面应用没有可交互的终端：拿不到凭据就立刻失败，改由系统凭据管理器处理登录。
      env: { GIT_TERMINAL_PROMPT: '0' },
    });
  }

  const describe = (result) => {
    const text = tail(`${result.stderr ?? ''}\n${result.stdout ?? ''}`);
    if (text === '') {
      return result.timedOut === true ? 'git 超时没返回' : `git 退出码 ${String(result.code)}`;
    }
    return text;
  };

  // 第二步：准备本地工作副本。已有 .git 就复用，只核对 origin 地址。
  const gitDir = join(directory, '.git');
  let hasRepo;
  try {
    await fs.mkdir(directory, { recursive: true });
    hasRepo = await fs.exists(gitDir);
  } catch (error) {
    record('workspace', 'failed', `建不了工作副本目录：${error?.message ?? String(error)}`);
    return failed('workspace', '建不了本地工作副本目录', '检查风的数据目录是否可写、磁盘是否满了');
  }
  if (!hasRepo) {
    if (await hasForeignFiles(fs, directory)) {
      record('workspace', 'failed', '工作副本目录里已有不是本仓库的文件');
      return failed(
        'workspace',
        '工作副本目录里已有别的文件',
        '手动清空数据目录下的「远程记忆仓库」，或把风的数据目录换到空目录再试',
      );
    }
    const cloned = await git(['clone', '--quiet', parsed.url, '.']);
    if (cloned.code !== 0) {
      const detail = describe(cloned);
      record('workspace', 'failed', `克隆没成功：${detail}`);
      return failed('workspace', '从仓库克隆到本地没成功', hintForGitFailure(detail));
    }
  } else {
    const current = await git(['config', '--get', 'remote.origin.url']);
    const currentUrl = String(current.stdout ?? '').trim();
    const fixed =
      current.code !== 0 || currentUrl === ''
        ? await git(['remote', 'add', 'origin', parsed.url])
        : currentUrl === parsed.url
          ? current
          : await git(['remote', 'set-url', 'origin', parsed.url]);
    if (fixed.code !== 0) {
      const detail = describe(fixed);
      record('workspace', 'failed', `改不了 origin 地址：${detail}`);
      return failed('workspace', '改不了工作副本的 origin 地址', hintForGitFailure(detail));
    }
  }
  record('workspace', 'ok', `工作副本就绪：${directory}`);

  // 第三步：先跟上远程。跟得上才写文件；分叉了就说清让用户先拉取，绝不悄悄覆盖。
  const branchResult = await git(['symbolic-ref', '--short', 'HEAD']);
  const branch = String(branchResult.stdout ?? '').trim();
  if (branchResult.code !== 0 || branch === '') {
    record('fetch', 'failed', '工作副本停在游离提交上，认不出分支');
    return failed(
      'fetch',
      '工作副本没停在分支上',
      '在数据目录的「远程记忆仓库」里切回主分支，再回来上传',
    );
  }
  const fetched = await git(['fetch', '--prune', 'origin']);
  if (fetched.code !== 0) {
    const detail = describe(fetched);
    record('fetch', 'failed', `拉取远程没成功：${detail}`);
    return failed('fetch', '拉取远程没成功', hintForGitFailure(detail));
  }
  const remoteRef = `refs/remotes/origin/${branch}`;
  const hasRemoteBranch = (await git(['rev-parse', '--verify', '--quiet', remoteRef])).code === 0;
  if (hasRemoteBranch) {
    const merged = await git(['merge', '--ff-only', `origin/${branch}`]);
    if (merged.code !== 0) {
      const detail = describe(merged);
      record('fetch', 'failed', `本地和远程分叉了：${detail}`);
      return failed(
        'fetch',
        '本地和远程都有新提交，不能快进',
        '在本地 Git 里拉取并合并「远程记忆仓库」的改动，再点上传',
      );
    }
  }
  record('fetch', 'ok', hasRemoteBranch ? '已跟上远程' : '远程还是空仓库');

  // 第四步：写记忆同步文件。
  try {
    await fs.writeTextAtomic(join(directory, REMOTE_FILE_NAME), content);
  } catch (error) {
    record('write', 'failed', `写记忆文件没成功：${error?.message ?? String(error)}`);
    return failed(
      'write',
      '写记忆文件没成功',
      '检查风的数据目录是否可写、文件和目录有没有被别的程序占用',
    );
  }
  record('write', 'ok', '记忆文件已写好');

  // 第五步：有改动就提交；没改动就不造空提交。
  const added = await git(['add', '--', REMOTE_FILE_NAME]);
  if (added.code !== 0) {
    const detail = describe(added);
    record('commit', 'failed', `暂存没成功：${detail}`);
    return failed('commit', '把记忆文件加进提交没成功', hintForGitFailure(detail));
  }
  const status = await git(['status', '--porcelain', '--', REMOTE_FILE_NAME]);
  if (status.code !== 0) {
    const detail = describe(status);
    record('commit', 'failed', `读不了改动状态：${detail}`);
    return failed('commit', '读不了工作副本的改动状态', hintForGitFailure(detail));
  }
  if (String(status.stdout ?? '').trim() !== '') {
    const committed = await git([
      ...COMMIT_IDENTITY,
      'commit',
      '--quiet',
      '-m',
      message,
      '--',
      REMOTE_FILE_NAME,
    ]);
    if (committed.code !== 0) {
      const detail = describe(committed);
      record('commit', 'failed', `提交没成功：${detail}`);
      return failed(
        'commit',
        '提交没成功',
        /gpg|signature/i.test(detail)
          ? '这个仓库要求签名而自动提交没有签名：关掉仓库的 commit.gpgsign，或手动提交一次'
          : hintForGitFailure(detail),
      );
    }
    record('commit', 'ok', '已提交');
  } else {
    record('commit', 'skipped', '记忆没有变化，不用新提交');
  }

  // 第六步：本地和远程不一样才推；上次推失败留下的提交这次会补推。
  const head = String((await git(['rev-parse', 'HEAD'])).stdout ?? '').trim();
  const remoteHead = hasRemoteBranch
    ? String((await git(['rev-parse', remoteRef])).stdout ?? '').trim()
    : '';
  const short = head.slice(0, 7);
  if (head !== '' && head === remoteHead) {
    record('push', 'skipped', '远程已是最新');
    return finish('up-to-date', { commit: short });
  }
  const pushed = await git(['push', '--quiet', '-u', 'origin', 'HEAD']);
  if (pushed.code !== 0) {
    const detail = describe(pushed);
    record('push', 'failed', `推送没成功：${detail}`);
    return failed('push', '推送到远程没成功', hintForGitFailure(detail));
  }
  record('push', 'ok', '已推送到远程');
  return finish('synced', { commit: short });
}

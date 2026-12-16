/**
 * 用户数据仓库的远程同步（走查 104）：Git 仓库的根在「数据」这一层，一个私有仓库同时装「我的」和「设置」，
 * 缓存、运行、密钥、数据库临时文件、旧备份不进历史（规矩在 @feng/contracts 的 data-repo）。
 * 每次上传：先把 settings.db 的日志并回库文件，再暂存、提交，最后核对远程能不能快进再推送；
 * 远程有这台电脑没有的提交就停下说明，绝不把远程改动并进正在用的数据。
 * 这里只经受控 exec 调系统 git、经 ctx.fs 读写数据文件夹；不 import fs / child_process，
 * 也不读、不存、不转交任何令牌或密码——登录一律交给系统现有 Git 凭据机制。
 */
import { join } from 'node:path';
import { setTimeout } from 'node:timers';
import { DATA_REPO_GITIGNORE, mergeDataRepoGitignore } from '@feng/contracts';

/** 数据仓库装的东西：根上的 .gitignore、「我的」「设置」，和放在根上的私人词表（属于设置）。 */
export const DATA_REPO_TRACKED_PATHS = Object.freeze(['.gitignore', '我的', '设置', '私人词.txt']);
/** 旧版把 Git 历史建在「我的」里：第一次上传时挪到数据这一层，历史跟着走。 */
const MEMORY_HOME_NAME = '我的';
/** 查密钥时只看这么大以内的文本文件；更大的多半是数据库或附件。 */
const SECRET_SCAN_MAX_BYTES = 512 * 1024;
/** 查出密钥时报给用户的文件最多列几个。 */
const SECRET_LIST_MAX = 5;

/** 每条 git 命令都带上的跨平台配置：长路径、不自动转换换行、中文路径不转义。 */
const GIT_PREFIX = [
  '-c',
  'core.longpaths=true',
  '-c',
  'core.autocrlf=false',
  '-c',
  'core.quotepath=false',
];

const STEP_ORDER = ['url', 'workspace', 'write', 'commit', 'fetch', 'push'];
const STEP_LABELS = Object.freeze({
  url: '仓库地址',
  workspace: '本地数据仓库',
  write: '收拢改动',
  commit: '提交',
  fetch: '核对远程',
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
    error: `卡在第 2 步「${STEP_LABELS.workspace}」：${message}`,
    hint,
    at,
  };
}

/** 根上收进仓库的几样：只认根上一层的名字，不收带斜杠、「..」的；.gitignore 总在。 */
function trackedPathsOf(raw) {
  if (!Array.isArray(raw)) return DATA_REPO_TRACKED_PATHS;
  const names = raw.filter(
    (name) =>
      typeof name === 'string' &&
      name !== '' &&
      name !== '.' &&
      name !== '..' &&
      !/[\\/:]/u.test(name),
  );
  return ['.gitignore', ...names.filter((name) => name !== '.gitignore')];
}

/**
 * 跑一次数据仓库的远程同步。所有预期失败都收进 steps 里回包，不抛异常；
 * 调用方负责串行调用，避免同一仓库上并发抢 .git/index.lock。
 *
 * deps：exec（受控执行）、fs（作用域含数据文件夹）、redact（报错打码）、
 *       findSecrets（查文本里的密钥）、checkpoint（把 settings.db 的日志并回库文件，可选）。
 * options：url、dataRoot（「数据」这一层）、trackedPaths（根上收进仓库的几样，默认「我的」「设置」和私人词表；
 *          测试布局把各层压在一个文件夹里时由插件改成 settings.db 和「我的」）、message（提交说明）、now、timeoutMs。
 */
export async function syncMemoryToRemote(deps, options = {}) {
  const exec = deps?.exec;
  const fs = deps?.fs;
  const clean = typeof deps?.redact === 'function' ? deps.redact : (text) => text;
  const findSecrets = typeof deps?.findSecrets === 'function' ? deps.findSecrets : () => [];
  const at = typeof options.now === 'number' ? options.now : Date.now();
  const dataRoot = str(options.dataRoot);
  const message = str(options.message, '风数据同步');
  const tracked = trackedPathsOf(options.trackedPaths);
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
    directory: dataRoot,
    steps: STEP_ORDER.map(
      (id) => steps.get(id) ?? { id, label: STEP_LABELS[id], status: 'skipped', message: '' },
    ),
    at,
    ...extra,
  });
  const failed = (id, summary, hint) => {
    if (!steps.has(id)) record(id, 'failed', summary, hint);
    return finish('error', {
      error: `卡在第 ${STEP_ORDER.indexOf(id) + 1} 步「${STEP_LABELS[id]}」：${summary}`,
      hint,
    });
  };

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

  if (typeof exec?.run !== 'function' || fs === undefined || dataRoot === '') {
    return remoteProblem(
      '插件没拿到受控执行接口或风的数据文件夹',
      '重启风或升级后再试；记忆本身已经保存，不受影响',
      at,
    );
  }

  async function git(args) {
    return exec.run('git', [...GIT_PREFIX, ...args], {
      cwd: dataRoot,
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
  const gitFailed = (id, summary, result) => {
    const detail = describe(result);
    record(id, 'failed', `${summary}：${detail}`, hintForGitFailure(detail));
    return failed(id, summary, hintForGitFailure(detail));
  };

  // 第二步：数据这一层的仓库。已有就用；旧版建在「我的」里的挪上来；都没有就新建。
  const rootGit = join(dataRoot, '.git');
  const homeGit = join(dataRoot, MEMORY_HOME_NAME, '.git');
  let note;
  try {
    const hasRoot = await fs.exists(rootGit);
    const hasHome = await fs.exists(homeGit);
    if (hasRoot && hasHome) {
      return failed(
        'workspace',
        '「我的」里还有一个单独的 Git 仓库',
        '数据仓库已经装着「我的」：把「我的」里的 .git 文件夹挪走（旧历史还在它里面），再点上传',
      );
    }
    if (hasRoot) {
      note = '数据仓库就绪';
    } else if (hasHome) {
      await fs.rename(homeGit, rootGit);
      note = '已把「我的」原来的 Git 历史挪到数据这一层，历史跟着走';
    } else {
      const init = await git(['init', '-q', '-b', 'main']);
      if (init.code !== 0) return gitFailed('workspace', '建不了数据仓库', init);
      note = '新建了数据仓库';
    }
    const ignorePath = join(dataRoot, '.gitignore');
    if (await fs.exists(ignorePath)) {
      const merged = mergeDataRepoGitignore(await fs.readText(ignorePath));
      if (merged !== null) {
        await fs.writeTextAtomic(ignorePath, merged);
        note += '；.gitignore 补上了缺的几行';
      }
    } else {
      await fs.writeTextAtomic(ignorePath, DATA_REPO_GITIGNORE);
    }
  } catch (error) {
    return failed(
      'workspace',
      `准备数据仓库没成功：${error?.message ?? String(error)}`,
      '检查风的数据文件夹是否可写、有没有被别的程序占用',
    );
  }
  const branchResult = await git(['symbolic-ref', '--short', 'HEAD']);
  const branch = String(branchResult.stdout ?? '').trim();
  if (branchResult.code !== 0 || branch === '') {
    return failed(
      'workspace',
      '数据仓库没停在分支上',
      '在数据文件夹里用 Git 切回主分支，再回来上传',
    );
  }
  record('workspace', 'ok', note);

  // 第三步：收拢改动。先把数据库日志并回库文件，再暂存；嵌着的别的仓库、带密钥的文件不进提交。
  const notes = [];
  if (typeof deps?.checkpoint === 'function') {
    let checked = await Promise.resolve()
      .then(() => deps.checkpoint())
      .catch((error) => ({ ok: false, busy: false, error: error?.message ?? String(error) }));
    if (checked?.busy === true) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 200);
        timer.unref?.();
      });
      checked = await Promise.resolve()
        .then(() => deps.checkpoint())
        .catch((error) => ({ ok: false, busy: false, error: error?.message ?? String(error) }));
    }
    notes.push(
      checked?.ok === true
        ? '数据库日志已并回'
        : checked?.busy === true
          ? '数据库正忙，提交的是上一次完整的样子'
          : '数据库没能并回日志，提交的是上一次完整的样子',
    );
  }
  const present = [];
  for (const path of tracked) {
    if (await fs.exists(join(dataRoot, path)).catch(() => false)) present.push(path);
  }
  const added = await git(['add', '-A', '--', ...present]);
  if (added.code !== 0) return gitFailed('write', '暂存没成功', added);
  // 已经在历史里的文件挪走、删掉也要记下：旧版「我的」仓库挪上来后，原来在根上的路径都换成了「我的/…」。
  const updated = await git(['add', '-u', '--', '.']);
  if (updated.code !== 0) return gitFailed('write', '暂存没成功', updated);
  const staged = await git(['ls-files', '--stage']);
  if (staged.code !== 0) return gitFailed('write', '读不了暂存区', staged);
  const gitlinks = String(staged.stdout ?? '')
    .split(/\r?\n/)
    .filter((line) => line.startsWith('160000 '))
    .map((line) => line.slice(line.indexOf('\t') + 1))
    .filter((path) => path !== '');
  if (gitlinks.length > 0) {
    const removed = await git(['rm', '--cached', '-r', '-q', '--', ...gitlinks]);
    if (removed.code !== 0) return gitFailed('write', '去不掉嵌着的仓库', removed);
    notes.push(`跳过了 ${gitlinks.length} 个嵌在里面的仓库`);
  }
  const changed = await git(['diff', '--cached', '--name-only', '--diff-filter=AM', '-z']);
  if (changed.code !== 0) return gitFailed('write', '读不了改动清单', changed);
  const hits = [];
  for (const relative of String(changed.stdout ?? '').split('\0')) {
    if (relative === '') continue;
    const absolute = join(dataRoot, ...relative.split('/'));
    try {
      if ((await fs.size(absolute)) > SECRET_SCAN_MAX_BYTES) continue;
      const text = await fs.readText(absolute);
      if (text.includes('\0')) continue;
      if (findSecrets(text).length > 0) hits.push(relative);
    } catch {
      // 读不了的（刚被删、被占用）不拦：它也进不了这次的内容检查，下次再看。
    }
  }
  if (hits.length > 0) {
    await git(['reset', '-q', '--', ...hits]);
    const listed = hits.slice(0, SECRET_LIST_MAX).join('、');
    const more = hits.length > SECRET_LIST_MAX ? ` 等 ${hits.length} 份` : '';
    return failed(
      'write',
      `这几份文件里像有密钥或令牌，这次没上传：${listed}${more}`,
      '把密钥挪进「设置」里的「密钥」文件夹（那里不进仓库），或删掉文件里的密钥，再点上传',
    );
  }
  record('write', 'ok', notes.length === 0 ? '改动已收拢' : `改动已收拢；${notes.join('；')}`);

  // 第四步：有改动就提交；没改动就不造空提交。
  const quiet = await git(['diff', '--cached', '--quiet']);
  if (quiet.code !== 0 && quiet.code !== 1) return gitFailed('commit', '读不了改动状态', quiet);
  if (quiet.code === 1) {
    const committed = await git([...COMMIT_IDENTITY, 'commit', '--quiet', '-m', message]);
    if (committed.code !== 0) {
      const detail = describe(committed);
      const hint = /gpg|signature/i.test(detail)
        ? '这个仓库要求签名而自动提交没有签名：关掉仓库的 commit.gpgsign，或手动提交一次'
        : hintForGitFailure(detail);
      record('commit', 'failed', `提交没成功：${detail}`, hint);
      return failed('commit', '提交没成功', hint);
    }
    record('commit', 'ok', '已提交');
  } else {
    record('commit', 'skipped', '数据没有变化，不用新提交');
  }
  const headResult = await git(['rev-parse', '--verify', '--quiet', 'HEAD']);
  const head = String(headResult.stdout ?? '').trim();
  if (headResult.code !== 0 || head === '') {
    record('fetch', 'skipped', '数据仓库里还没有提交');
    record('push', 'skipped', '没有可推的提交');
    return finish('up-to-date');
  }
  const short = head.slice(0, 7);

  // 第五步：核对远程。只取远程这一支看看，能快进才推；远程有这台电脑没有的提交就停下。
  const fetched = await git(['fetch', '--quiet', '--no-tags', parsed.url, `refs/heads/${branch}`]);
  let remoteHead = '';
  if (fetched.code !== 0) {
    const detail = describe(fetched);
    if (!/couldn't find remote ref|could not find remote ref/i.test(detail)) {
      return gitFailed('fetch', '读远程没成功', fetched);
    }
    record('fetch', 'ok', '远程还没有这一支，直接推');
  } else {
    remoteHead = String((await git(['rev-parse', 'FETCH_HEAD'])).stdout ?? '').trim();
    if (remoteHead !== '' && remoteHead !== head) {
      const ancestor = await git(['merge-base', '--is-ancestor', remoteHead, 'HEAD']);
      if (ancestor.code !== 0) {
        return failed(
          'fetch',
          '远程有这台电脑没有的提交',
          '风不会把远程的改动并进正在用的数据：别的电脑推过的，先在数据文件夹里用 Git 合并好再上传；远程如果是旧版风推的「风-记忆同步.md」，换一个新建的空私有仓库',
        );
      }
    }
    record('fetch', 'ok', remoteHead === head ? '远程已是最新' : '远程能直接快进');
  }

  // 第六步：本地和远程不一样才推；上次推失败留下的提交这次会补推。
  if (remoteHead === head) {
    record('push', 'skipped', '远程已是最新');
    return finish('up-to-date', { commit: short });
  }
  const pushed = await git(['push', '--quiet', parsed.url, `HEAD:refs/heads/${branch}`]);
  if (pushed.code !== 0) return gitFailed('push', '推送到远程没成功', pushed);
  record('push', 'ok', '已推送到远程');
  return finish('synced', { commit: short });
}

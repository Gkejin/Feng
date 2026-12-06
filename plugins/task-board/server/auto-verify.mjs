/** M9 任务清单插件：在工作副本里重跑卡上的验收命令，只认白名单里的只读检查，一次一件，10 分钟到点停。 */
/** 服务端插件不许静态引 child_process：按需动态取，起进程一律带 windowsHide。 */
const { spawn } = await import('node:child_process');

/** 一条验收命令最多跑这么久：到点杀进程树，按没验过算。 */
export const VERIFY_TIMEOUT_MS = 10 * 60 * 1000;

/** 只读检查的白名单：按命令加前几个参数认，后面接的文件和参数由卡上写。 */
export const VERIFY_ALLOWED = Object.freeze([
  Object.freeze(['npx', 'vitest', 'run']),
  Object.freeze(['npx', 'pnpm', 'run', 'typecheck']),
  Object.freeze(['node', '--check']),
  Object.freeze(['npx', 'tsc', '--noEmit']),
]);

/** 白名单的说明：一条命令都没抽到时写进原因里。 */
const ALLOWED_HINT = VERIFY_ALLOWED.map((prefix) => prefix.join(' ')).join('、');

/** 验收文本里最多跑几条：卡上写一大串也只跑这么多，超出的按没验算。 */
const COMMAND_LIMIT = 8;
/** 一条命令的输出只留末尾这么多字：报错都在最后。 */
const OUTPUT_LIMIT = 8_000;
/** 命令里还认的字符：路径、参数、数字字母；到别处就断。 */
const TOKEN_CHAR = /[\w./:=+@,-]/u;
/** 这几个是 shell 组合符号：见了整条都不认，免得把后面半截当成命令跑。 */
const DANGER_CHAR = /[&|<>$`^%!]/u;
/** 经 shell 起时参数里不许带的字符：会改命令行含义或触发展开。 */
const SHELL_UNSAFE = /["'$%!^&|<>;\r\n`]/u;
/** Windows 上 npx、pnpm 是 .cmd 外壳，不经 shell 起不来；node 这类 .exe 直接起。 */
const SHELL_COMMANDS = new Set(['npx', 'pnpm', 'npm', 'yarn']);

/** 一次只跑一件：后来的挂在前一件后面，同一时刻只跑一个验收进程。 */
let queue = Promise.resolve();

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 把一段文字切成命令参数：引号里的算一个参数，空白分开参数；
 * 碰上 shell 组合符号（&&、|、>、$ 这类）整条不认，碰上说明文字就到命令末尾为止。
 */
function tokensOf(text) {
  if (typeof text !== 'string') return [];
  const tokens = [];
  let current = '';
  let quote = '';
  for (const ch of text) {
    if (quote !== '') {
      if (ch === quote) {
        quote = '';
        continue;
      }
      if (ch === '\n' || ch === '\r') return [];
      current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/u.test(ch)) {
      if (current !== '') {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    if (TOKEN_CHAR.test(ch)) {
      current += ch;
      continue;
    }
    if (DANGER_CHAR.test(ch)) return [];
    break;
  }
  if (quote !== '') return [];
  if (current !== '') tokens.push(current);
  return tokens;
}

/** 一行开头去掉列表符号、序号和「验收：」这种小标题。 */
function segmentStart(piece) {
  return piece
    .trim()
    .replace(/^[-*+]\s+/u, '')
    .replace(/^\d+[.)、]\s*/u, '')
    .replace(/^[\u4e00-\u9fa5（）()]{1,10}[：:]\s*/u, '')
    .trim();
}

/**
 * 从验收文本里抽能重跑的命令：反引号里的整段、以及行首（去掉列表符号和小标题后）就以白名单前缀开头的，按文中出现顺序排。
 * 抽不到返回空，调用方按不跑处理。
 */
export function commandsIn(verify, allowed = VERIFY_ALLOWED) {
  if (typeof verify !== 'string' || verify.trim() === '') return [];
  const prefixes = Array.isArray(allowed) && allowed.length > 0 ? allowed : VERIFY_ALLOWED;
  const found = [];
  const seen = new Set();
  const add = (position, text) => {
    const tokens = tokensOf(text);
    if (tokens.length === 0) return;
    const hit = prefixes.some(
      (prefix) =>
        Array.isArray(prefix) &&
        prefix.length > 0 &&
        prefix.every((token, index) => tokens[index] === token),
    );
    if (!hit) return;
    const key = tokens.join(' ');
    if (seen.has(key)) return;
    seen.add(key);
    found.push({ position, tokens });
  };
  for (const span of verify.matchAll(/`([^`\n]*)`/gu)) add(span.index, span[1]);
  let offset = 0;
  for (const piece of verify.split(/[\n；;]+/u)) {
    if (piece === '') continue;
    const index = verify.indexOf(piece, offset);
    if (index < 0) continue;
    offset = index + piece.length;
    add(index, segmentStart(piece));
  }
  // 按文中出现顺序排，不看是反引号里还是行首
  found.sort((left, right) => left.position - right.position);
  return found.slice(0, COMMAND_LIMIT).map((item) => item.tokens);
}

/** 到点停时写的时长：一分钟以上写分钟，短的写毫秒。 */
function durationText(timeoutMs) {
  return timeoutMs >= 60_000
    ? String(Math.round(timeoutMs / 60_000)) + ' 分钟'
    : String(timeoutMs) + ' 毫秒';
}

/** 超时的进程树整棵杀掉：Windows 用 taskkill /t，别的系统杀进程组。 */
function killTree(child) {
  const pid = typeof child.pid === 'number' ? child.pid : 0;
  if (pid <= 0) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      // 已经退了，不用再杀
    }
  }
}

/** 跑一条命令：Windows 上不弹黑框，到点连进程树一起收掉。 */
function runOne(command, cwd, timeoutMs) {
  const file = command[0];
  const args = command.slice(1);
  if (typeof file !== 'string' || file === '') {
    return Promise.resolve({ ok: false, output: '命令为空，不跑。' });
  }
  const useShell = process.platform === 'win32' && SHELL_COMMANDS.has(file.toLowerCase());
  if (useShell && args.some((arg) => SHELL_UNSAFE.test(arg))) {
    return Promise.resolve({ ok: false, output: '命令里有 shell 符号，不跑。' });
  }
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(file, args, {
        cwd,
        windowsHide: true,
        shell: useShell,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      resolve({ ok: false, output: '起不来：' + messageOf(error) });
      return;
    }
    let output = '';
    let timedOut = false;
    const collect = (chunk) => {
      output = (output + String(chunk)).slice(-OUTPUT_LIMIT);
    };
    child.stdout?.on('data', collect);
    child.stderr?.on('data', collect);
    const timer = globalThis.setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);
    child.once('error', (error) => {
      globalThis.clearTimeout(timer);
      resolve({ ok: false, output: '起不来：' + messageOf(error) });
    });
    child.once('close', (code) => {
      globalThis.clearTimeout(timer);
      if (timedOut) {
        const tail = output.trim();
        resolve({
          ok: false,
          output:
            durationText(timeoutMs) + '到点停，进程树已杀掉。' + (tail === '' ? '' : '\n' + tail),
        });
        return;
      }
      resolve({ ok: code === 0, output: output.trim() });
    });
  });
}

/** 按卡上的顺序一条条跑：一条不过就停，后面的不跑。 */
async function runInOrder(commands, cwd, timeoutMs) {
  const lines = [];
  for (const command of commands) {
    const text = command.join(' ');
    const result = await runOne(command, cwd, timeoutMs);
    if (!result.ok) {
      lines.push('不通过：' + text);
      if (result.output !== '') lines.push(result.output);
      return { pass: false, output: lines.join('\n') };
    }
    lines.push('通过：' + text);
  }
  return {
    pass: true,
    output:
      '在副本里重跑了 ' + String(commands.length) + ' 条只读检查，全过。\n' + lines.join('\n'),
  };
}

/**
 * 在工作副本里重跑卡上的验收命令：只认白名单里的只读检查，一次一件，10 分钟到点停。
 * 没有工作副本、或从验收里抽不到能跑的命令，都返回不跑（pass 为 false，output 写原因），绝不在主仓跑。
 * options 只给测试和以后调时限用：timeoutMs 换时限，allowed 换白名单。
 */
export function runVerify(task, options = {}) {
  const dir = typeof task?.workspace?.path === 'string' ? task.workspace.path.trim() : '';
  if (dir === '') {
    return Promise.resolve({
      pass: false,
      output: '没有工作副本：验收只在副本里跑，不在主仓跑。',
    });
  }
  const allowed =
    Array.isArray(options.allowed) && options.allowed.length > 0 ? options.allowed : VERIFY_ALLOWED;
  const commands = commandsIn(task?.verify, allowed);
  if (commands.length === 0) {
    return Promise.resolve({
      pass: false,
      output:
        '验收里没抽到能重跑的命令：只认反引号里或以白名单前缀开头的只读检查（' +
        ALLOWED_HINT +
        '）。',
    });
  }
  const timeoutMs =
    typeof options.timeoutMs === 'number' &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? options.timeoutMs
      : VERIFY_TIMEOUT_MS;
  const job = queue.then(
    () => runInOrder(commands, dir, timeoutMs),
    () => runInOrder(commands, dir, timeoutMs),
  );
  queue = job.then(
    () => undefined,
    () => undefined,
  );
  return job;
}

/* global process, setTimeout */
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';

const DEFAULT_PIPE_NAME = 'feng-e2e-global-lock-v1';
const DEFAULT_POLL_MS = 1_000;
const DEFAULT_LOG_MS = 30_000;
const DEFAULT_TIMEOUT_MS = 20 * 60_000;

let activeRelease = null;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pipePath(name) {
  return name.startsWith('\\\\.\\pipe\\') ? name : `\\\\.\\pipe\\${name}`;
}

function readPipeOwner(path) {
  return new Promise((resolve) => {
    const socket = net.createConnection(path);
    let text = '';
    const finish = (value) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(1_000);
    socket.on('connect', () => socket.write('owner'));
    socket.on('data', (chunk) => {
      text += chunk.toString();
    });
    socket.on('end', () => {
      const pid = Number(text.trim());
      finish(Number.isInteger(pid) && pid > 0 ? pid : null);
    });
    socket.on('timeout', () => finish(null));
    socket.on('error', () => finish(null));
  });
}

function tryListen(path) {
  return new Promise((resolve, reject) => {
    const server = net.createServer((socket) => socket.end(`${process.pid}\n`));
    server.once('error', (error) => {
      if (error?.code === 'EADDRINUSE') {
        resolve(null);
      } else {
        reject(error);
      }
    });
    server.listen(path, () => resolve(server));
  });
}

function closeServer(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    server.closeAllConnections?.();
  });
}

function filePath(name) {
  return join(tmpdir(), `${name}.lock`);
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function readFileOwner(path) {
  try {
    const pid = Number(readFileSync(path, 'utf8').trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function tryFileLock(path) {
  let fd;
  try {
    fd = openSync(path, 'wx');
    writeFileSync(fd, String(process.pid));
    return true;
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
    const owner = readFileOwner(path);
    if (owner === null || !processAlive(owner)) {
      try {
        unlinkSync(path);
      } catch (unlinkError) {
        if (unlinkError?.code !== 'ENOENT') throw unlinkError;
      }
      return tryFileLock(path);
    }
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function releaseFileLock(path) {
  try {
    if (readFileOwner(path) === process.pid) unlinkSync(path);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}

/**
 * 排队记录放在系统临时目录，一把锁一个目录；文件名前面的时间戳就是排队先后，
 * 同毫秒再按进程号和随机串排，保证同一台机器上的申请者顺序一致。
 */
function queueDir(name) {
  const safe = name.replace(/[^a-zA-Z0-9._-]/g, '_');
  return join(tmpdir(), `feng-e2e-queue-${safe}`);
}

function unlinkIfExists(path) {
  try {
    unlinkSync(path);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}

// 进程启动时刻允许的误差：本进程用「现在减运行时长」估，别的进程用系统查到的，差几秒属正常。
const START_TIME_TOLERANCE_MS = 10_000;
const START_TIME_CACHE_MS = 10_000;
const startTimeCache = new Map();

/** 本进程的启动时刻（毫秒时间戳），写进排队记录当进程身份标记。 */
function ownStartTime() {
  return Math.round(Date.now() - process.uptime() * 1000);
}

/** 向系统查别的进程的启动时刻；查不到（非 Windows、命令失败）返回 null，按只认进程号处理。 */
function queryStartTime(pid) {
  if (process.platform !== 'win32') return null;
  const cached = startTimeCache.get(pid);
  if (cached !== undefined && Date.now() - cached.at < START_TIME_CACHE_MS) return cached.value;
  let value = null;
  try {
    const out = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($p) { [DateTimeOffset]::new($p.StartTime).ToUnixTimeMilliseconds() }`,
      ],
      { encoding: 'utf8', timeout: 5_000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const parsed = Number(out.trim());
    if (Number.isFinite(parsed) && parsed > 0) value = parsed;
  } catch {
    value = null;
  }
  startTimeCache.set(pid, { at: Date.now(), value });
  return value;
}

function registerQueue(dir, options = {}) {
  const stamp = Date.now().toString().padStart(16, '0');
  const path = join(dir, `${stamp}-${String(process.pid).padStart(10, '0')}-${randomUUID()}.json`);
  const enqueuedAt = Date.now();
  const body = JSON.stringify({ pid: process.pid, enqueuedAt, startedAt: ownStartTime() });
  // 别的进程的 unregisterQueue 可能在 mkdir 和写文件之间把空目录删掉，遇 ENOENT 重建再写，最多 3 次。
  for (let attempt = 1; ; attempt += 1) {
    mkdirSync(dir, { recursive: true });
    options.beforeWrite?.(attempt);
    try {
      writeFileSync(path, body, { flag: 'wx' });
      break;
    } catch (error) {
      if (error?.code !== 'ENOENT' || attempt >= 3) throw error;
    }
  }
  return { dir, path, pid: process.pid, enqueuedAt };
}

function unregisterQueue(record) {
  unlinkIfExists(record.path);
  try {
    rmdirSync(record.dir);
  } catch {
    // 还有别人的排队记录，或者刚好有人在高这个目录里写；留着不碍事。
  }
}

/** 列出还活着的排队者；死掉和损坏的记录当场清掉。 */
function listQueue(dir, options = {}) {
  const startTimeOf = options.startTimeOf ?? queryStartTime;
  let names;
  try {
    names = readdirSync(dir);
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
  const waiting = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const path = join(dir, name);
    let record;
    try {
      record = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      unlinkIfExists(path);
      continue;
    }
    if (
      !Number.isInteger(record?.pid) ||
      record.pid <= 0 ||
      typeof record?.enqueuedAt !== 'number'
    ) {
      unlinkIfExists(path);
      continue;
    }
    if (!processAlive(record.pid)) {
      unlinkIfExists(path);
      continue;
    }
    // 新格式记录带启动时刻：进程号活着但启动时刻对不上，是进程号被别的进程复用了，当死记录清掉。
    // 旧格式没有标记，照旧只按进程号判；查不到启动时刻时也不冒险清。
    if (record.pid !== process.pid && typeof record.startedAt === 'number') {
      const actual = startTimeOf(record.pid);
      if (
        typeof actual === 'number' &&
        Math.abs(actual - record.startedAt) > START_TIME_TOLERANCE_MS
      ) {
        unlinkIfExists(path);
        continue;
      }
    }
    waiting.push({ path, pid: record.pid, enqueuedAt: record.enqueuedAt, name });
  }
  waiting.sort((a, b) => a.name.localeCompare(b.name) || a.enqueuedAt - b.enqueuedAt);
  return waiting;
}

async function waitForLock({
  tryAcquire,
  readOwner,
  pollMs,
  logMs,
  timeoutMs,
  label,
  startedAt,
  queue,
}) {
  let record = registerQueue(queue);
  let nextLogAt = startedAt + logMs;
  try {
    while (true) {
      let waiting = listQueue(queue);
      let index = waiting.findIndex((item) => item.path === record.path);
      if (index < 0) {
        // 记录莫名丢了就重新排到队尾，不自作主张插队。
        unregisterQueue(record);
        record = registerQueue(queue);
        waiting = listQueue(queue);
        index = waiting.findIndex((item) => item.path === record.path);
      }
      const ahead = Math.max(0, index);
      // 只有排在最前、进程还活着的那个可以尝试拿锁；后面的连试都不试。
      if (ahead === 0) {
        const acquired = await tryAcquire();
        if (acquired) return acquired;
      }
      const now = Date.now();
      if (now >= nextLogAt) {
        const owner = await readOwner();
        process.stdout.write(
          `等 ${label}：前面还有 ${ahead} 个，持锁的是进程 ${owner ?? '未知'}，已等 ${((now - startedAt) / 60_000).toFixed(1)} 分钟\n`,
        );
        nextLogAt = now + logMs;
      }
      const elapsed = now - startedAt;
      if (elapsed >= timeoutMs) {
        const owner = await readOwner();
        throw new Error(
          `等 ${label}超时（${timeoutMs / 60_000} 分钟）：前面还有 ${ahead} 个，持锁的是进程 ${owner ?? '未知'}`,
        );
      }
      await delay(Math.max(1, Math.min(pollMs, timeoutMs - elapsed)));
    }
  } finally {
    // 拿到或放弃都删自己那条，后面的才轮得到。
    unregisterQueue(record);
  }
}

/** 仅供单测：直接驱动排队记录的写入和清理。 */
export const __queueForTest = { registerQueue, unregisterQueue, listQueue, queueDir };

export async function acquireMachineE2ELock(options = {}) {
  // 同一进程释放后立刻重新申请也要重新排队，不能靠着上一次的位置插队。
  if (activeRelease !== null) {
    throw new Error('当前进程已经持有 e2e 全机锁');
  }
  const name = options.name ?? DEFAULT_PIPE_NAME;
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  const logMs = options.logMs ?? DEFAULT_LOG_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const platform = options.platform ?? process.platform;
  const label = options.label ?? 'e2e 名额';
  const startedAt = Date.now();
  const queue = queueDir(name);

  if (platform === 'win32') {
    const path = pipePath(name);
    const server = await waitForLock({
      tryAcquire: () => tryListen(path),
      readOwner: () => readPipeOwner(path),
      pollMs,
      logMs,
      timeoutMs,
      label,
      startedAt,
      queue,
    });
    let released = false;
    const release = async () => {
      if (released) return;
      released = true;
      await closeServer(server);
    };
    activeRelease = release;
    return { pid: process.pid, waitedMs: Date.now() - startedAt, release };
  }

  const path = filePath(name);
  await waitForLock({
    tryAcquire: async () => tryFileLock(path),
    readOwner: async () => readFileOwner(path),
    pollMs,
    logMs,
    timeoutMs,
    label,
    startedAt,
    queue,
  });
  let released = false;
  const release = async () => {
    if (released) return;
    released = true;
    releaseFileLock(path);
  };
  activeRelease = release;
  return { pid: process.pid, waitedMs: Date.now() - startedAt, release };
}

export async function releaseMachineE2ELock() {
  const release = activeRelease;
  activeRelease = null;
  if (release !== null) await release();
}

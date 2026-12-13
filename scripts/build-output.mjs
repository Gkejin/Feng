import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import net from 'node:net';
import { basename, dirname, join, resolve } from 'node:path';

/**
 * 出包的位置和打包锁。electron-builder 出到仓库里的 dist/win-unpacked（不进 Git），
 * 出发布脚本再从这里拼出「发布」；打包从不往用户的使用目录写。
 */
export function unpackedDirOf(root) {
  return join(resolve(root), 'dist', 'win-unpacked');
}

/** 把路径中已存在的祖先还原成真实路径，防止目录联接把两条路径算成两把锁。 */
function canonicalPath(path) {
  const absolute = resolve(path);
  const missing = [];
  let existing = absolute;
  while (!existsSync(existing)) {
    missing.unshift(basename(existing));
    const parent = dirname(existing);
    if (parent === existing) break;
    existing = parent;
  }
  return resolve(realpathSync(existing), ...missing);
}

/** PID 文件只负责诊断和清理陈旧锁；真正的排他权由命名管道（Windows）持有。 */
function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function lockMarkerOwner(path) {
  try {
    const owner = JSON.parse(readFileSync(path, 'utf8'));
    return Number.isInteger(owner.pid) && owner.pid > 0 ? owner : null;
  } catch {
    return null;
  }
}

function tryListen(path) {
  return new Promise((resolveListen, reject) => {
    const server = net.createServer();
    server.once('error', (error) => {
      if (error?.code === 'EADDRINUSE') resolveListen(null);
      else reject(error);
    });
    server.listen(path, () => resolveListen(server));
  });
}

function closeServer(server) {
  return new Promise((resolveClose, reject) => {
    server.close((error) => (error ? reject(error) : resolveClose()));
    server.closeAllConnections?.();
  });
}

function lockPaths(root) {
  const repo = canonicalPath(root);
  const comparable = process.platform === 'win32' ? repo.toLowerCase() : repo;
  const key = createHash('sha256').update(comparable).digest('hex').slice(0, 32);
  return {
    marker: join(repo, '.cache', 'portable-build.lock.json'),
    pipe: `\\\\.\\pipe\\feng-portable-build-${key}`,
  };
}

function writeLockMarker(path, owner) {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(owner)}\n`, { flag: 'wx' });
    renameSync(temporary, path);
  } catch (error) {
    try {
      unlinkSync(temporary);
    } catch (cleanupError) {
      if (cleanupError?.code !== 'ENOENT') throw cleanupError;
    }
    throw error;
  }
}

function removeOwnLockMarker(path, token) {
  try {
    const owner = lockMarkerOwner(path);
    if (owner?.token === token) unlinkSync(path);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}

async function acquireFileLock(path) {
  const owner = { pid: process.pid, token: randomUUID(), createdAt: new Date().toISOString() };
  for (;;) {
    let fd;
    try {
      fd = openSync(path, 'wx');
      writeFileSync(fd, `${JSON.stringify(owner)}\n`);
      return { ...owner, release: async () => removeOwnLockMarker(path, owner.token) };
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      const previous = lockMarkerOwner(path);
      if (previous !== null && processAlive(previous.pid)) {
        throw new Error(`另一个打包进程正在运行（PID ${previous.pid}），等它结束后再打包`, {
          cause: error,
        });
      }
      // 只在确认进程已死后删；删失败就重读，避免把刚写好的新锁当陈旧锁删掉。
      if (previous === null) {
        try {
          unlinkSync(path);
        } catch (unlinkError) {
          if (unlinkError?.code !== 'ENOENT') throw unlinkError;
        }
      } else {
        removeOwnLockMarker(path, previous.token);
      }
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
}

/**
 * 打包全程排他：两个出发布同时跑会互相清掉 dist、抢着改「发布」。
 * Windows 的命名管道随进程退出自动消失，不会留下「进程死了但锁永远占着」；非 Windows 用原子 PID 文件兜底。
 */
export async function acquireBuildLock(root) {
  const paths = lockPaths(root);
  mkdirSync(dirname(paths.marker), { recursive: true });
  if (process.platform !== 'win32') return acquireFileLock(paths.marker);
  const server = await tryListen(paths.pipe);
  if (server === null) {
    const owner = lockMarkerOwner(paths.marker);
    throw new Error(
      `另一个打包进程正在运行${owner === null ? '' : `（PID ${owner.pid}）`}，等它结束后再打包`,
    );
  }
  const owner = { pid: process.pid, token: randomUUID(), createdAt: new Date().toISOString() };
  try {
    writeLockMarker(paths.marker, owner);
  } catch (error) {
    await closeServer(server);
    throw error;
  }
  let released = false;
  return {
    ...owner,
    release: async () => {
      if (released) return;
      released = true;
      const errors = [];
      try {
        removeOwnLockMarker(paths.marker, owner.token);
      } catch (error) {
        errors.push(error);
      }
      try {
        await closeServer(server);
      } catch (error) {
        errors.push(error);
      }
      if (errors.length > 0) throw new AggregateError(errors, '释放打包锁失败');
    },
  };
}

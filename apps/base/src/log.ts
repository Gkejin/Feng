/**
 * 基座唯一写日志出口。业务代码不许直接 console.*；所有文本先脱敏再写出。
 * 默认写两份：stderr 保留纯文本调试日志（不带口令，口令只走 parentPort），
 * 另一份追加到 数据/缓存/日志/基座-<日期>.log，单文件 20 MB 写满就轮转，最多留 3 份旧文件。
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import { redact } from '@feng/redact';
import { resolveDataDirs } from './data-dir';

export type LogWriter = (line: string) => void;

export interface Log {
  info(scope: string, message: unknown): void;
  warn(scope: string, message: unknown): void;
  error(scope: string, message: unknown): void;
}

/**
 * 私钥块：@feng/redact 的规则要求块内至少 64 字符，短块、被截断的块由这条整块替换。
 * 兜底规则都先跑，redact 最后统一收尾，免得它的过滤结果又被这里的规则改写。
 */
const PRIVATE_KEY_BLOCK =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
/** 短口令：redact 只认 12 字符以上且过熵阈值或含数字字母的值，更短的口令值由这条整段打码。 */
const PASSWORD_PATTERN = /(password\s*=\s*)([^\s"';,&]+)/gi;
/** 带 Bearer 的请求头：redact 的规则表里没有这一条。 */
const BEARER_PATTERN = /(Authorization\s*:\s*Bearer\s+)([A-Za-z0-9._~+/=-]+)/gi;
/**
 * Google API 密钥（AIza 加 35 位字母数字）：redact 现有的规则不认这个前缀，
 * 插件经 plugin:log 打出来的这类密钥在这里兜底；等 redact 补上 google-api-key 规则后删掉这条。
 */
const GOOGLE_API_KEY_PATTERN = /\bAIza[0-9A-Za-z_-]{35}\b/g;

function maskValue(value: string): string {
  if (value.length <= 4) {
    return '*'.repeat(Math.max(3, value.length));
  }
  const starCount = Math.max(3, value.length - 4);
  return `${value.slice(0, 2)}${'*'.repeat(starCount)}${value.slice(-2)}`;
}

function messageText(message: unknown): string {
  if (typeof message === 'string') {
    return message;
  }
  if (message instanceof Error) {
    return `${message.name}: ${message.message}`;
  }
  try {
    return JSON.stringify(message) ?? String(message);
  } catch {
    return String(message);
  }
}

/**
 * 脱敏走 @feng/redact 的整套规则（和记忆库同一个包、同一套 gitleaks 规则），
 * 它按长度和熵值过滤，短口令、截断的私钥块、Bearer 头、Google 密钥这几种它放过的由上面几条兜底。
 * 兜底先跑、redact 最后收尾：命中的整段换成 «redacted N chars»，兜底命中的保留前后各 2 位、不留连续 4 位原文。
 */
export function redactSecrets(text: string): string {
  return redact(
    text
      .replace(PRIVATE_KEY_BLOCK, '[PRIVATE_KEY_REDACTED]')
      .replace(GOOGLE_API_KEY_PATTERN, (key) => maskValue(key))
      .replace(
        PASSWORD_PATTERN,
        (_whole, prefix: string, value: string) => `${prefix}${maskValue(value)}`,
      )
      .replace(
        BEARER_PATTERN,
        (_whole, prefix: string, value: string) => `${prefix}${maskValue(value)}`,
      ),
  );
}

/** 日志目录名：数据文件夹「缓存」下面的「日志」，和外壳 DataDirs.logs 指同一层，名字只在这里定一次。 */
const LOG_DIR_NAME = '日志';
/** 基座自己的日志文件名前缀，实际写成 基座-<日期>.log。 */
const BASE_LOG_PREFIX = '基座';
/** 单个日志文件写到这么大就轮转。 */
const LOG_FILE_MAX_BYTES = 20 * 1024 * 1024;
/** 轮转后最多留几份旧文件（.1.log 到 .3.log），当前文件另算。 */
const LOG_FILE_KEEP = 3;
/** 旧日期日志保留天数：文件名日期早于今天减去这个天数的，启动时和换日时删掉。 */
const LOG_RETENTION_DAYS = 14;

export interface LogFileOptions {
  /** 日志目录，不存在就自动建。 */
  readonly dir: string;
  /** 文件名前缀，实际写成 <前缀>-<日期>.log。 */
  readonly prefix: string;
  /** 单文件上限（字节），默认 20 MB。 */
  readonly maxBytes?: number;
  /** 旧文件保留份数，默认 3 份。 */
  readonly keep?: number;
  /** 取当前时间，跨天换文件和轮转靠它，测试里替换成固定时刻。 */
  readonly now?: () => Date;
}

/** 本地日期：日志文件名用它，用户对得上自己那一天。 */
function dateStamp(now: Date): string {
  const month = `${now.getMonth() + 1}`.padStart(2, '0');
  const day = `${now.getDate()}`.padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

function sizeOf(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

/** 当前文件挪成 .1.log，旧的往后挪一格，超出保留份数的直接删。 */
function rotate(path: string, keep: number): void {
  rmSync(`${path}.${keep}`, { force: true });
  for (let index = keep - 1; index >= 1; index -= 1) {
    const from = `${path}.${index}`;
    if (existsSync(from)) {
      renameSync(from, `${path}.${index + 1}`);
    }
  }
  renameSync(path, `${path}.1`);
}

/** 每个日志目标上次清理时看到的日期戳；首次写入和换日时各清一次，同一天不重复扫盘。 */
const lastCleanupByTarget = new Map<string, string>();

/** 文件名若是本程序按日期写的日志（含 .1~.3 轮转件）就取出日期，否则返回 null。 */
function matchLogDate(name: string, prefix: string): Date | null {
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(
    '^' + escaped + '-([0-9]{4})-([0-9]{2})-([0-9]{2})[.]log([.][1-3])?$',
  ).exec(name);
  if (!match) {
    return null;
  }
  const [, year, month, day] = match;
  const date = new Date(Number(year), Number(month) - 1, Number(day));
  // 非法日期（比如 2026-99-99）不是本程序写出来的，当没看见。
  if (
    date.getFullYear() !== Number(year) ||
    date.getMonth() !== Number(month) - 1 ||
    date.getDate() !== Number(day)
  ) {
    return null;
  }
  return date;
}

/** 删掉文件名日期早于今天减 LOG_RETENTION_DAYS 的旧日志；只碰本程序写的这类文件。 */
function cleanupOldLogs(dir: string, prefix: string, now: Date): void {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return; // 目录还没建，没有可清理的。
  }
  const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate() - LOG_RETENTION_DAYS);
  for (const name of names) {
    const date = matchLogDate(name, prefix);
    if (date !== null && date < cutoff) {
      try {
        rmSync(join(dir, name), { force: true });
      } catch {
        // 被占用或只读就留着，清理失败不能把写日志带崩。
      }
    }
  }
}

/** 追加一行到按日期分的日志文件；目录不存在自动建，写满上限就把当前文件轮转掉。 */
export function writeLogLine(options: LogFileOptions, line: string): void {
  const now = (options.now ?? (() => new Date()))();
  const stamp = dateStamp(now);
  const maxBytes = options.maxBytes ?? LOG_FILE_MAX_BYTES;
  const keep = options.keep ?? LOG_FILE_KEEP;
  const file = join(options.dir, `${options.prefix}-${stamp}.log`);
  // 启动时（首次写）和换日时清一次旧日期日志；同一天同一目录不重复扫盘。
  const target = `${options.dir}|${options.prefix}`;
  if (lastCleanupByTarget.get(target) !== stamp) {
    cleanupOldLogs(options.dir, options.prefix, now);
    lastCleanupByTarget.set(target, stamp);
  }
  // 单行本身超上限就截断，末尾注明原长，免得空文件也被这一行顶破上限。
  let text = `${line}\n`;
  let bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > maxBytes) {
    const suffix = `（超长，已截断，原长 ${Buffer.byteLength(line, 'utf8')} 字节）\n`;
    const budget = maxBytes - Buffer.byteLength(suffix, 'utf8');
    let kept = '';
    let used = 0;
    for (const char of line) {
      const charBytes = Buffer.byteLength(char, 'utf8');
      if (used + charBytes > budget) {
        break;
      }
      kept += char;
      used += charBytes;
    }
    text = `${kept}${suffix}`;
    bytes = Buffer.byteLength(text, 'utf8');
  }
  mkdirSync(options.dir, { recursive: true });
  const size = sizeOf(file);
  if (size > 0 && size + bytes > maxBytes) {
    rotate(file, keep);
  }
  appendFileSync(file, text, 'utf8');
}

/**
 * 默认日志目录：基座收到的 --data-dir 就是数据文件夹下的「缓存」，日志落在它下面的「日志」。
 * 没带这个参数（单测、插件宿主自己跑）就不落文件、只走 stderr；每次写入时按启动参数算，不缓存。
 */
function defaultLogDir(): string | null {
  try {
    return join(resolveDataDirs(process.argv).root, LOG_DIR_NAME);
  } catch {
    return null;
  }
}

const defaultWriter: LogWriter = (line) => {
  process.stderr.write(`${line}\n`);
  const dir = defaultLogDir();
  if (dir === null) {
    return;
  }
  try {
    writeLogLine({ dir, prefix: BASE_LOG_PREFIX }, line);
  } catch {
    // 盘满、只读、没权限时只丢文件这一份：stderr 已经写过了，不能让写日志把基座带崩。
  }
};

export function createLog(writer: LogWriter = defaultWriter): Log {
  const write = (level: string, scope: string, message: unknown): void => {
    writer(
      `${new Date().toISOString()} ${level} [${scope}] ${redactSecrets(messageText(message))}`,
    );
  };
  return {
    info: (scope, message) => write('INFO', scope, message),
    warn: (scope, message) => write('WARN', scope, message),
    error: (scope, message) => write('ERROR', scope, message),
  };
}

export const log = createLog();

/**
 * 基座唯一写日志出口。业务代码不许直接 console.*；所有文本先脱敏再写出。
 * 默认写到 stderr，既保留纯文本调试日志，又不带口令（口令只走 parentPort）。
 */

export type LogWriter = (line: string) => void;

export interface Log {
  info(scope: string, message: unknown): void;
  warn(scope: string, message: unknown): void;
  error(scope: string, message: unknown): void;
}

const PRIVATE_KEY_BLOCK =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const TOKEN_PATTERN = /\b(?:sk-|ghp_|AKIA)[A-Za-z0-9_-]{4,}\b/g;
const PASSWORD_PATTERN = /(password\s*=\s*)([^\s"';,&]+)/gi;
const BEARER_PATTERN = /(Authorization\s*:\s*Bearer\s+)([A-Za-z0-9._~+/=-]+)/gi;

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

/** 保留前后各 2 位，其余打码；不留连续 4 位原文，私钥块整块替换。 */
export function redactSecrets(text: string): string {
  return text
    .replace(PRIVATE_KEY_BLOCK, '[PRIVATE_KEY_REDACTED]')
    .replace(TOKEN_PATTERN, (token) => maskValue(token))
    .replace(
      PASSWORD_PATTERN,
      (_whole, prefix: string, value: string) => `${prefix}${maskValue(value)}`,
    )
    .replace(
      BEARER_PATTERN,
      (_whole, prefix: string, value: string) => `${prefix}${maskValue(value)}`,
    );
}

const defaultWriter: LogWriter = (line) => {
  process.stderr.write(`${line}\n`);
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

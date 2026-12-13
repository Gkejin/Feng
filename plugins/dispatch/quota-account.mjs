/**
 * 额度按账号记：从成员自己的本机登录信息里挑出「此刻登录的是谁」，算成一串 12 位摘要交给派活，
 * 记进 members[id].windows.*.account；换了账号以后新的额度重置时刻不会串到旧账号上。
 *
 * 各家只挑账号字段：claude 取 .claude.json 的 userID；codex 取 auth.json 的 account_id，没有才取 email；
 * antigravity 取 app_storage.json 的 agy.onboarding.lastLoginUsername；marvis 取 User 目录下的账号目录名。
 * 带令牌和密钥的文件（.credentials.json、oauth_creds.json、
 * credential-user-scope、mobile_address.json 之类）一概不开。挑出来的原值不返回、不写日志，
 * 只回「成员编号 + 账号」一起算出的摘要。
 *
 * 路径从传进来的 env 拼（USERPROFILE、APPDATA），测试灌自己的临时目录；没有这一家、读不到、读坏了都给 null。
 */

import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';

/** 摘要的长度：SHA-256 十六进制取前 12 位，够区分账号又不至于把原值漏出去。 */
const DIGEST_LENGTH = 12;

/** 成员编号 = 登录信息放哪，用哪个环境变量拼根目录，文件往下怎么走，字段怎么套。 */
const ACCOUNT_FILES = {
  claude: {
    base: 'USERPROFILE',
    path: ['.claude', '.claude.json'],
    fields: [['userID']],
  },
  codex: {
    base: 'USERPROFILE',
    path: ['.codex', 'auth.json'],
    // 有 account_id 就认它，没有才退到 email；auth.json 里别的一概不取。
    fields: [['account_id'], ['email']],
  },
  antigravity: {
    base: 'APPDATA',
    path: ['antigravity', 'app_storage.json'],
    fields: [['agy', 'onboarding', 'lastLoginUsername']],
  },
};

/** 只认字符串，两头空格去掉；其余一律当没读到。 */
function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** env 里这个根目录写着什么；没写就空串，后面一律给 null。 */
function baseDir(env, name) {
  return text(env[name]);
}

/** 读一份 JSON；没有这份文件、读不动、不是合法 JSON 都给 null。 */
function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** 按 keys 一路往下取字段，取不到或不是字符串给空串。 */
function fieldOf(value, keys) {
  let current = value;
  for (const key of keys) {
    if (current === null || typeof current !== 'object' || Array.isArray(current)) return '';
    current = current[key];
  }
  return text(current);
}

/** 按编号找那份文件、按几个候选字段依次取，第一个非空的算账号；都没有给空串。 */
function accountInFile(env, source) {
  const base = baseDir(env, source.base);
  if (base === '') return '';
  const json = readJson(join(base, ...source.path));
  if (json === null) return '';
  for (const keys of source.fields) {
    const account = fieldOf(json, keys);
    if (account !== '') return account;
  }
  return '';
}

/**
 * Marvis 的账号就是 User 下的账号目录名；只装着一个账号才算得出，
 * 装着几个时分不出此刻用的是哪个，给空串当读不到。
 */
function marvisAccount(env) {
  const base = baseDir(env, 'APPDATA');
  if (base === '') return '';
  let entries;
  try {
    entries = readdirSync(join(base, 'Tencent', 'Marvis', 'User'), { withFileTypes: true });
  } catch {
    return '';
  }
  const names = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name.trim())
    .filter((name) => name !== '')
    .sort();
  return names.length === 1 ? names[0] : '';
}

/** 摘要：账号去掉所有空格、转小写，跟成员编号拼起来算 SHA-256，取前 12 位十六进制。 */
function digestOf(memberId, account) {
  const normalized = account.replace(/\s+/gu, '').toLowerCase();
  return createHash('sha256')
    .update(`${normalized}${memberId}`, 'utf8')
    .digest('hex')
    .slice(0, DIGEST_LENGTH);
}

/** 按编号把原始账号读出来；不认识这一家就给空串，原始值绝不到调用方。 */
function rawAccount(memberId, env) {
  const id = text(memberId);
  if (id === '') return '';
  const vars = env === null || typeof env !== 'object' ? {} : env;
  if (id === 'marvis') return marvisAccount(vars);
  const source = ACCOUNT_FILES[id];
  return source === undefined ? '' : accountInFile(vars, source);
}

/**
 * 这个成员此刻登录的账号摘要；不认识这一家、文件不在、字段是空的都给 null。
 * env 传 { USERPROFILE, APPDATA }；不传就用本进程的。
 */
export function currentAccount(memberId, env = process.env) {
  const id = text(memberId);
  if (id === '') return null;
  const account = rawAccount(id, env);
  return account === '' ? null : digestOf(id, account);
}

/**
 * 给界面看的账号：邮箱留 @ 前两个字符加三个星号，@ 后照留；不是邮箱、读不到都给 null。
 * 原始账号只在这一个函数里过手，不返回、不写日志。
 */
export function currentAccountDisplay(memberId, env = process.env) {
  const account = rawAccount(memberId, env);
  const at = account.indexOf('@');
  if (at <= 0) return null;
  return `${account.slice(0, Math.min(2, at))}***${account.slice(at)}`;
}

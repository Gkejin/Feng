#!/usr/bin/env node
/* global process, __dirname, Buffer, console */
'use strict';
// 清理辅助蜂群会话：把派活用过、已经不用的辅助蜂群会话删掉。
// 只认登记过的派活会话；风的家 sessions 下没登记的群聊会话不碰，用户自己开的会话一律不碰。
// h- 开头的是编号不安全时哈希过的群聊会话（plugins/member-feng/agent/acp-agent.mjs:110），一律不收。
// Marvis 对话走它自己的界面删除；侧栏在跑、交接回执还指着、界面读不到都不删。
// Marvis 对话的最后时间取侧栏里带的时间或它 workspace 目录里最新文件的修改时间，按这个时间判断；拿不到时间证据的留着。
// 台账只认固定位置：<台账根目录>\<项目名>\交接\<批次名>\台账.md，不递归别处。
// 回执还写着「等回答」且不满 24 小时的会话留着；风的编号取简报.txt 里的 session_id，Marvis 取运行信息.json 里的对话编号，交回时间取简报.txt 的修改时间。
// 待派卡 --resume 指着的会话不删（给的是回执目录时从它的简报.txt 读 session_id）；其余不在用的会话照删。
// 用法：
//   node 清理辅助蜂群会话.cjs --list
//   node 清理辅助蜂群会话.cjs --clean [--dry-run] [--json]
//   node 清理辅助蜂群会话.cjs <会话编号> [更多会话编号] [--force] [--dry-run] [--json]
//   node 清理辅助蜂群会话.cjs --register '{"sessionId":"号","cli":"feng","cwd":"","at":0,"task":"","groupSessionId":""}'
//   node 清理辅助蜂群会话.cjs --selftest

const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const { createHash } = require('crypto');

const FRESH_MS = 15 * 60 * 1000;
// 回执还写着「等回答」的会话不删（没被回答也没被停掉，删了就无法 --answer 接手）；超过 24 小时照删并在计划里写明。
const ASK_HANDBACK_KEEP_MS = 24 * 60 * 60 * 1000;
const HOME_DIRS = {
  codebuddy: '.codebuddy',
  qoderclicn: '.qoder-cn',
  // Claude 命令行会话同样在用户目录下的 .claude 里（2026-11-22 加的 Haiku 并发位）
  claude: '.claude',
};

// 临时目录清理配置：按名字前缀认我们留下的临时项，名单集中在这里，不散落在判断里。
// 前六项来自任务卡；后面是各脚本自测在 %TEMP% 建的临时目录前缀（从仓库脚本 --selftest 归纳）。
const TEMP_CLEAN_CONFIG = {
  前缀: [
    '派子代理-',
    '派Marvis信号-',
    '收尾清理锁-',
    '迭代信号-',
    'chat-hooks-',
    'feng-',
    // 以下都是单测建的临时目录前缀
    '派子代理信号-',
    '派子代理-收尾锁-',
    '派Marvis自检-',
    '派Marvis自测-',
    '派Marvis资产-',
    '派Marvis资产跳过-',
    '派Marvis规矩-',
    '派Marvis退出-',
    '派Marvis拒派-',
    '派Marvis-收尾锁-',
    '续接-',
    '仓库改动对照-',
    '调用方-',
    '清理辅助蜂群会话-',
    '资产对照-',
    'git提交-自测-',
    '参考源码新旧-',
    '巡检自测-',
    'chat-hooks-dispatch-',
    'chat-hooks-narration-',
    'chat-hooks-signal-',
    'chat-hooks-ledger-',
  ],
  // 不动：30 分钟内改动过的
  新鲜期毫秒: 30 * 60 * 1000,
  // 不动：%TEMP%\claude\
  受保护目录: 'claude',
  // 不动：程序运行时文件
  运行时文件: [/_MEI\d/i, /\.dll$/i, /\.node$/i, /\.exe$/i, /\.so$/i, /\.dylib$/i],
  // 调研抓取的网页副本和截图：不在前缀名单里，先不动，列出来。
  // 网页副本认 .html/.htm/.mhtml；截图认 ScreenShot_* 和 magpie* 开头的图片，避免把程序临时图片也算进来。
  调研网页副本: [/\.(html|htm|mhtml)$/i],
  调研截图: [/^(ScreenShot_|magpie).*\.(png|jpe?g|webp|gif|bmp)$/i],
};

function cfgFromEnv() {
  return {
    home: process.env.PAI_CLEAN_HOME || os.homedir(),
    // 风的会话是 sessions 目录下的「会话编号.jsonl」；只有登记过、或回执/台账/待派队列里对得上的才收
    fengDir:
      process.env.PAI_CLEAN_FENG ||
      path.join(
        process.env.FENG_HOME || path.join(__dirname, '..', '..', '..', 'apps', '风'),
        'sessions',
      ),
    ledgerRoot: process.env.PAI_CLEAN_LEDGER_ROOT || process.cwd(),
    registry: process.env.PAI_CLEAN_REGISTRY || path.join(os.tmpdir(), '派子代理会话目录.json'),
    // 清理自己的运行锁只放系统临时目录；单测和自测用注入的假目录，绝不占用用户目录。
    lockFile: process.env.PAI_CLEAN_LOCK || path.join(os.tmpdir(), '清理辅助蜂群会话.lock'),
    trash: process.env.PAI_CLEAN_TRASH || '',
    // 临时目录：默认系统临时目录；自测时注入假的。
    tempDir: process.env.PAI_CLEAN_TEMP || '',
    // Marvis 只走它自己的界面删除；--list-convs 只读侧栏，不拉起界面，删的时候也不拉起。
    marvisScript: process.env.PAI_CLEAN_MARVIS || path.join(__dirname, '派Marvis.cjs'),
    // 派活常驻的待派队列：还要 --resume / --continue 接着用的会话不清
    queueFile:
      process.env.PAI_CLEAN_QUEUE ||
      path.resolve(__dirname, '..', '..', '..', '交接', '派活队列', '待派.json'),
    // 派活队列回执：等回答且不满 24 小时的会话留着
    receiptRoot:
      process.env.PAI_CLEAN_RECEIPTS ||
      path.resolve(__dirname, '..', '..', '..', '交接', '派活队列', '回执'),
    // Marvis 每个对话在账号目录的 workspace 下有个同名文件夹；侧栏只画最近一页，没画出来的靠它判还在不在
    marvisUserRoot:
      process.env.PAI_CLEAN_MARVIS_USER ||
      path.join(
        process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
        'Tencent',
        'Marvis',
        'User',
      ),
  };
}

function parseArgs(argv) {
  const o = {
    ids: [],
    register: '',
    list: false,
    clean: false,
    listResearch: false,
    dryRun: false,
    json: false,
    force: false,
    selftest: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--register') o.register = String(argv[++i] ?? '');
    else if (a === '--list') o.list = true;
    else if (a === '--clean') o.clean = true;
    else if (a === '--list-research') o.listResearch = true;
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--json') o.json = true;
    else if (a === '--force') o.force = true;
    else if (a === '--selftest') o.selftest = true;
    else if (a.startsWith('--')) throw new Error(`不认识的选项：${a}`);
    else o.ids.push(a);
  }
  if (!o.register && !o.list && !o.clean && !o.listResearch && !o.ids.length && !o.selftest)
    o.list = true;
  return o;
}

function usage() {
  return [
    '用法：node 清理辅助蜂群会话.cjs [--list | --clean | <会话编号>... | --register <一条 JSON>] [--force] [--dry-run] [--json]',
    '  --register   把一条派活会话记进清理清单（JSON 带 sessionId、cli、cwd、at、task、groupSessionId）',
    '  --list       列出所有会话及临时目录命中项及状态',
    '  --clean      删掉所有不在用的会话，顺带清 %TEMP% 里按前缀认出来的东西',
    '  --list-research  列出临时目录里调研抓取的网页副本和截图（不动，只列）',
    '  <会话编号>   只删指定会话；在跑的不删，在用的要加 --force',
    '  --force      允许删「在用」的会话（不影响「在跑」）',
    '  --dry-run    只列出会删的路径，不真删',
    '  --json       每个结果输出一行 JSON',
    '  --selftest   在临时目录造假设施自测',
  ].join('\n');
}

// 只按名字找，不打开任何会话记录读内容。
function entriesUnder(dir, id, match, out) {
  let list;
  try {
    list = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of list) if (match(e.name, id)) out(path.join(dir, e.name));
}

function entriesInChildren(dir, id, match, out) {
  let list;
  try {
    list = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of list) if (e.isDirectory()) entriesUnder(path.join(dir, e.name), id, match, out);
}

function findPaths(s, cfg) {
  const out = [];
  const seen = new Set();
  const add = (p) => {
    if (!seen.has(p)) {
      seen.add(p);
      out.push(p);
    }
  };
  const starts = (name, id) => name.startsWith(id);
  if (s.cli === '风') {
    const p = path.join(cfg.fengDir, `${s.id}.jsonl`);
    if (fs.existsSync(p)) add(p);
  } else {
    const root = path.join(cfg.home, HOME_DIRS[s.cli] || '');
    if (!HOME_DIRS[s.cli]) return out;
    for (const rel of ['file-history', 'tasks', 'todos'])
      entriesUnder(path.join(root, rel), s.id, starts, add);
    entriesInChildren(path.join(root, 'projects'), s.id, starts, add);
    entriesInChildren(path.join(root, 'logs', 'sessions'), s.id, starts, add);
  }
  return out;
}

// 清单自带路径只认绝对路径；相对路径和空串都当没带，去重后照写好的路径找。
function declaredPaths(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const p of value) {
    if (typeof p !== 'string' || !p.trim() || !path.isAbsolute(p)) continue;
    const full = path.resolve(p);
    if (seen.has(full)) continue;
    seen.add(full);
    out.push(full);
  }
  return out;
}

function isAntigravity(cli) {
  return String(cli).toLowerCase() === 'antigravity';
}

// Antigravity 命令行按会话号把对话写在用户目录的 .gemini/antigravity-cli 下。
function antigravityPaths(cfg, id) {
  const root = path.join(cfg.home, '.gemini', 'antigravity-cli');
  return [path.join(root, 'conversations', `${id}.db`), path.join(root, 'brain', id)];
}

function sizeOf(p) {
  let st;
  try {
    st = fs.statSync(p);
  } catch {
    return 0;
  }
  if (!st.isDirectory()) return st.size;
  let total = 0;
  let names;
  try {
    names = fs.readdirSync(p);
  } catch {
    return 0;
  }
  for (const n of names) total += sizeOf(path.join(p, n));
  return total;
}

// 一个路径的时间：文件取自己的修改时间；目录取里面所有文件（含子目录里的）最新的修改时间，
// 空目录退回目录自己的时间。读不到的路径记进 unreadable，交给上层决定留着。
function pathStat(p) {
  const out = { bytes: 0, lastMs: 0, ok: true };
  let st;
  try {
    st = fs.statSync(p);
  } catch {
    out.ok = false;
    return out;
  }
  if (!st.isDirectory()) {
    out.bytes = st.size;
    out.lastMs = st.mtimeMs;
    return out;
  }
  let newest = 0;
  const walk = (dir) => {
    let names;
    try {
      names = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      out.ok = false;
      return;
    }
    for (const e of names) {
      const full = path.join(dir, e.name);
      let inner;
      try {
        inner = fs.statSync(full);
      } catch {
        out.ok = false;
        continue;
      }
      if (inner.isDirectory()) walk(full);
      else {
        out.bytes += inner.size;
        if (inner.mtimeMs > newest) newest = inner.mtimeMs;
      }
    }
  };
  walk(p);
  out.lastMs = newest || st.mtimeMs;
  return out;
}

function statPaths(paths) {
  let bytes = 0;
  let lastMs = 0;
  const unreadable = [];
  for (const p of paths) {
    const s = pathStat(p);
    if (!s.ok) {
      unreadable.push(p);
      continue;
    }
    bytes += s.bytes;
    if (s.lastMs > lastMs) lastMs = s.lastMs;
  }
  return { bytes, lastMs, unreadable };
}

// 和 plugins/member-feng/agent/acp-agent.mjs 的 fengSessionIdOf / server/index.mjs 的 fengSessionFile 同一口径。
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;

function fengSessionIdOf(id) {
  return SAFE_ID.test(id)
    ? id
    : 'h-' + createHash('sha256').update(id, 'utf8').digest('hex').slice(0, 40);
}

function readRegistry(file) {
  try {
    const o = JSON.parse(fs.readFileSync(file, 'utf8'));
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch {
    return {};
  }
}

function writeRegistry(cfg, registry) {
  // 先写同目录临时文件再改名：中途出问题也不会留下半截 JSON 给下一轮读到。
  const tmp = path.join(
    path.dirname(cfg.registry),
    '.' + path.basename(cfg.registry) + '.' + process.pid + '.' + Date.now() + '.tmp',
  );
  try {
    fs.writeFileSync(tmp, JSON.stringify(registry, null, 1) + '\n');
    fs.renameSync(tmp, cfg.registry);
  } catch (e) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* 临时文件本来就不在 */
    }
    throw e;
  }
}

// 把派活开会话事件记进清单：键是会话号，值只收约定字段；风补上会话文件路径，别的成员不写 paths。
// 同号再来只补空缺字段，已经记下的值不覆盖。
function register(cfg, payload) {
  const record = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const id = String(record.sessionId ?? record['会话号'] ?? '').trim();
  if (id === '') throw new Error('--register 缺会话号');
  const cli = String(record.cli ?? '').trim();
  const fields = {
    cli,
    cwd: String(record.cwd ?? ''),
    at: Number(record.at) || 0,
    task: String(record.task ?? ''),
    groupSessionId: String(record.groupSessionId ?? ''),
  };
  if (cli.toLowerCase() === 'feng' || cli === '风') {
    fields.paths = [path.join(cfg.fengDir, fengSessionIdOf(id) + '.jsonl')];
  }
  const registry = readRegistry(cfg.registry);
  const old =
    registry[id] && typeof registry[id] === 'object' && !Array.isArray(registry[id])
      ? registry[id]
      : {};
  const next = { ...old };
  for (const [key, value] of Object.entries(fields)) {
    const current = next[key];
    const empty =
      current === undefined ||
      current === null ||
      current === '' ||
      (Array.isArray(current) && current.length === 0);
    if (empty) next[key] = value;
  }
  registry[id] = next;
  writeRegistry(cfg, registry);
  return next;
}

// 回执目录指着的对话：运行信息.json 优先，没写就倒着翻日志里的「已发出」那一步。
// 和 派Marvis.cjs --continue 认对话用的是同一份数据，交接目录送进回收站后就不再指着。
function convKeyIn(dir) {
  try {
    const k = JSON.parse(fs.readFileSync(path.join(dir, '运行信息.json'), 'utf8')).对话编号;
    if (k) return String(k);
  } catch {
    /* 往下找 */
  }
  try {
    for (const line of fs
      .readFileSync(path.join(dir, '日志.jsonl'), 'utf8')
      .split('\n')
      .reverse()) {
      if (!line.trim()) continue;
      try {
        const o = JSON.parse(line);
        if (o.对话编号) return String(o.对话编号);
      } catch {
        /* 坏行跳过 */
      }
    }
  } catch {
    /* 没有日志 */
  }
  return '';
}

// 交回时间取简报.txt 的修改时间；简报还没写出来时，退回运行信息.json 的结束时间，免得交回后到写简报之间这段没保护。
// 风的编号取自简报里的 session_id，Marvis 取自运行信息.json 的对话编号。
function sessionIdFromBrief(text) {
  const m = /(?:^|\r?\n)[ \t]*session_id[ \t]*[:：][ \t]*([^\s\r\n]+)/.exec(String(text || ''));
  return m ? m[1] : '';
}

function convKeyFromInfo(dir) {
  try {
    const k = JSON.parse(fs.readFileSync(path.join(dir, '运行信息.json'), 'utf8')).对话编号;
    return k ? String(k) : '';
  } catch {
    return '';
  }
}

// 所有回执的会话保护信息：等回答不满 24 小时这条要靠它。
// 等回答只看简报首行还写不写着「状态：等回答」：被 --answer 回答或被 --stop 停掉后首行会改写，就不再算等回答。
function allHandbackInfo(cfg) {
  const out = new Map();
  if (!cfg.receiptRoot) return out;
  let dirs;
  try {
    dirs = fs.readdirSync(cfg.receiptRoot, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const dir = path.join(cfg.receiptRoot, d.name);
    const brief = path.join(dir, '简报.txt');
    let text = '',
      atMs = 0;
    try {
      text = fs.readFileSync(brief, 'utf8');
      atMs = fs.statSync(brief).mtimeMs;
    } catch {
      /* 简报还没写，往下找运行信息 */
    }
    if (!atMs) {
      try {
        const ended = Date.parse(
          JSON.parse(fs.readFileSync(path.join(dir, '运行信息.json'), 'utf8')).结束,
        );
        if (Number.isFinite(ended)) atMs = ended;
      } catch {
        /* 运行信息也没有，不保护 */
      }
    }
    if (!atMs) continue;
    const 等回答 = /(?:^|\r?\n)[ \t]*状态[ \t]*[:：][ \t]*等回答/.test(text);
    const sid = text ? sessionIdFromBrief(text) : '';
    const conv = convKeyFromInfo(dir);
    if (sid) out.set(sid, { atMs, 等回答, 来源: '风', 回执: dir });
    if (conv) out.set(conv, { atMs, 等回答, 来源: 'Marvis', 回执: dir });
  }
  return out;
}

function handoffRoots(cfg) {
  if (cfg.handoffRoots) return cfg.handoffRoots;
  const roots = [];
  const add = (p) => {
    if (fs.existsSync(p)) roots.push(p);
  };
  add(path.join(cfg.ledgerRoot, '交接'));
  let projects;
  try {
    projects = fs.readdirSync(cfg.ledgerRoot, { withFileTypes: true });
  } catch {
    return roots;
  }
  for (const proj of projects)
    if (proj.isDirectory()) add(path.join(cfg.ledgerRoot, proj.name, '交接'));
  return roots;
}

function referencedConvIds(cfg) {
  const out = new Set();
  for (const root of handoffRoots(cfg)) {
    let batches;
    try {
      batches = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const batch of batches) {
      if (!batch.isDirectory()) continue;
      const batchDir = path.join(root, batch.name);
      const direct = convKeyIn(batchDir);
      if (direct) out.add(direct);
      let receipts;
      try {
        receipts = fs.readdirSync(batchDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const r of receipts) {
        if (!r.isDirectory()) continue;
        const k = convKeyIn(path.join(batchDir, r.name));
        if (k) out.add(k);
      }
    }
  }
  return out;
}

// --resume 的值是回执目录时，从它的简报.txt 读 session_id；是会话编号就原样返回。
// 和风 cli 的 resolveResumeDir 认法一致：待派卡要续哪个会话，就按会话编号保护哪个会话。
function resumeSessionId(value) {
  const v = String(value == null ? '' : value).trim();
  if (!v) return '';
  // 待派卡里 --resume 大多给回执目录（D:/.../回执-W69b），直接当会话编号会永远匹配不上。
  const looksDir =
    path.isAbsolute(v) || v.includes('/') || v.includes('\\') || /^\.{1,2}[\\/]/.test(v);
  if (!looksDir) return v;
  try {
    const sid = sessionIdFromBrief(fs.readFileSync(path.join(path.resolve(v), '简报.txt'), 'utf8'));
    if (sid) return sid;
  } catch {
    /* 回执还没写简报，接不上也没法按编号保护 */
  }
  return '';
}

// 待派队列里还要接着用的会话：风的 --resume（编号或回执目录）、Marvis 的 --continue 回执目录指着的对话。
function queuedRefs(cfg) {
  const out = new Set();
  if (!cfg.queueFile) return out;
  let q;
  try {
    q = JSON.parse(fs.readFileSync(cfg.queueFile, 'utf8'));
  } catch {
    return out;
  }
  const items = Array.isArray(q) ? q : q && Array.isArray(q.items) ? q.items : [];
  for (const it of items) {
    const args = Array.isArray(it && it.参数) ? it.参数.map(String) : [];
    for (let i = 0; i + 1 < args.length; i++) {
      if (args[i] === '--resume') {
        const sid = resumeSessionId(args[i + 1]);
        if (sid) out.add(sid);
      } else if (args[i] === '--continue') {
        const k = convKeyIn(args[i + 1]);
        if (k) out.add(k);
      }
    }
  }
  return out;
}

// Marvis 对话在账号目录 workspace 下的同名文件夹；找不到返回空串。
function marvisWorkspaceDir(cfg, id) {
  if (!cfg.marvisUserRoot) return '';
  let users;
  try {
    users = fs.readdirSync(cfg.marvisUserRoot, { withFileTypes: true });
  } catch {
    return '';
  }
  for (const u of users) {
    if (!u.isDirectory()) continue;
    const p = path.join(cfg.marvisUserRoot, u.name, 'workspace', id);
    if (fs.existsSync(p)) return p;
  }
  return '';
}

function marvisStatusOf(u) {
  if (!u) return '';
  if (u.status) return String(u.status);
  const m = /(?:^|&)status=([^&]*)/.exec(String(u.params || ''));
  return m ? decodeURIComponent(m[1]) : '';
}

// 侧栏对话对象里带的时间：认毫秒/秒时间戳，也认 Date.parse 读得懂的日期串；读不到返回 0。
// 侧栏字段名各家版本不完全一样，按常见叫法逐个试，取到第一个有效值。
function uiTimeMs(u) {
  if (!u) return 0;
  for (const k of [
    'lastMs',
    'lastTimeMs',
    'updateMs',
    'updateTime',
    'updatedAt',
    'lastTime',
    'time',
    'timestamp',
    'at',
    'mtimeMs',
  ]) {
    const v = u[k];
    if (v === undefined || v === null || v === '') continue;
    let ms;
    if (typeof v === 'number' && Number.isFinite(v)) ms = v > 0 ? (v < 1e12 ? v * 1000 : v) : 0;
    else {
      const s = String(v).trim();
      if (/^\d+$/.test(s)) {
        const n = Number(s);
        ms = n < 1e12 ? n * 1000 : n;
      } else ms = Date.parse(s);
    }
    if (Number.isFinite(ms) && ms > 0) return ms;
  }
  return 0;
}

function defaultReadMarvis(cfg) {
  let r;
  try {
    r = cp.spawnSync(process.execPath, [cfg.marvisScript, '--list-convs'], {
      encoding: 'utf8',
      timeout: 30000,
      windowsHide: true,
      env: { ...process.env, PAI_MARVIS_NO_LAUNCH: '1' },
    });
  } catch {
    return { ok: false, convs: [] };
  }
  if (r.error || r.status !== 0) return { ok: false, convs: [] };
  const line =
    String(r.stdout || '')
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .pop() || '';
  try {
    const o = JSON.parse(line);
    return { ok: o.ok !== false, convs: Array.isArray(o.convs) ? o.convs : [] };
  } catch {
    return { ok: false, convs: [] };
  }
}

function readMarvisState(cfg, deps) {
  const v = typeof deps.readMarvis === 'function' ? deps.readMarvis() : defaultReadMarvis(cfg);
  if (Array.isArray(v)) return { ok: true, convs: v };
  if (v && Array.isArray(v.convs)) return { ok: v.ok !== false, convs: v.convs };
  return { ok: false, convs: [] };
}

function deleteMarvisConv(cfg, id, deps) {
  if (typeof deps.deleteMarvis === 'function') return deps.deleteMarvis(id);
  const r = cp.spawnSync(process.execPath, [cfg.marvisScript, '--delete', id], {
    encoding: 'utf8',
    timeout: 120000,
    windowsHide: true,
    env: { ...process.env, PAI_MARVIS_NO_LAUNCH: '1' },
  });
  if (r.error || r.status !== 0) {
    throw new Error(
      `Marvis 界面删除失败：${String(r.stderr || r.stdout || r.error || '').slice(0, 300)}`,
    );
  }
  return true;
}

function ledgerSections(root) {
  const found = [];
  let projects;
  try {
    projects = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const proj of projects) {
    if (!proj.isDirectory()) continue;
    const handoff = path.join(root, proj.name, '交接');
    let batches;
    try {
      batches = fs.readdirSync(handoff, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const batch of batches) {
      if (!batch.isDirectory()) continue;
      const p = path.join(handoff, batch.name, '台账.md');
      try {
        const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/);
        const body = [];
        let inside = false;
        for (const line of lines) {
          if (!inside && line.includes('在用的辅助蜂群会话')) {
            inside = true;
            continue;
          }
          if (inside && /^##\s/.test(line)) break;
          if (inside) body.push(line);
        }
        if (inside) found.push(body.join('\n'));
      } catch {
        /* 读不到就当没写 */
      }
    }
  }
  return found;
}

function collect(cfg, deps = {}) {
  const registry = readRegistry(cfg.registry);
  const sections = ledgerSections(cfg.ledgerRoot);
  const queued = queuedRefs(cfg);
  const handbacks = allHandbackInfo(cfg);
  const all = new Map();
  for (const [id, v] of Object.entries(registry)) {
    // h- 是群聊会话的哈希编号，不当派活会话收
    if (id.startsWith('h-')) continue;
    const rec = v && typeof v === 'object' ? v : {};
    all.set(id, {
      id,
      cli: String(rec.cli || ''),
      cwd: String(rec.cwd || ''),
      at: String(rec.at || ''),
      // 清单条目可以多带 paths（绝对路径数组）和 task；相对路径当没带，照老办法按名字找。
      declaredPaths: declaredPaths(rec.paths),
      task: String(rec.task || ''),
      registered: true,
    });
  }
  let fengFiles = [];
  try {
    fengFiles = fs.readdirSync(cfg.fengDir).filter((n) => n.endsWith('.jsonl'));
  } catch {
    /* 还没有会话 */
  }
  for (const n of fengFiles) {
    const id = n.slice(0, -'.jsonl'.length);
    if (id.startsWith('h-') || all.has(id)) continue;
    // 没登记的风会话只有在回执、台账或待派队列里对得上编号，才证明是派活起的
    const info = handbacks.get(id);
    const dispatched =
      (info && info.来源 === '风') || sections.some((text) => text.includes(id)) || queued.has(id);
    if (!dispatched) continue;
    all.set(id, { id, cli: '风', cwd: '', at: '', registered: false });
  }
  // 登记表里没有 Marvis 对话时，连侧栏都不去读；避免为了清风会话去碰用户正在用的 Marvis。
  const hasMarvis = [...all.values()].some((s) => String(s.cli).toLowerCase() === 'marvis');
  const marvis = hasMarvis ? readMarvisState(cfg, deps) : { ok: true, convs: [] };
  const marvisById = new Map(marvis.convs.map((u) => [String(u.key || u.id || ''), u]));
  const referenced = hasMarvis ? referencedConvIds(cfg) : new Set();
  const now = Date.now();
  const out = [];
  for (const s of all.values()) {
    s.queued = queued.has(s.id); // 待派队列里还要 --resume / --continue 接着用的，--force 也不删
    if (String(s.cli).toLowerCase() === 'marvis') {
      const ui = marvisById.get(s.id);
      s.uiStatus = marvisStatusOf(ui);
      // 最后时间先取侧栏里带的时间，没有就取它 workspace 目录里最新文件的修改时间；
      // 都拿不到就留 0，交给 plan 留着（Marvis 对话删了不能还原）。
      const dir = marvisWorkspaceDir(cfg, s.id);
      s.paths = dir ? [dir] : [];
      const st = dir ? statPaths(s.paths) : { bytes: 0, lastMs: 0, unreadable: [] };
      s.lastMs = uiTimeMs(ui) || st.lastMs;
      s.bytes = st.bytes;
      s.unreadable = st.unreadable;
      s.marvis = true;
      if (!marvis.ok) s.status = '读不到界面';
      else if (ui && /in_progress|running|requires_action/i.test(s.uiStatus)) s.status = '在跑';
      else if (referenced.has(s.id) || queued.has(s.id)) s.status = '在用';
      else if (ui) s.status = s.lastMs ? '可清理' : '时间读不到';
      // 侧栏只画最近一页：没画出来但 workspace 文件夹还在，对话就还在，删的时候往下滚着找
      else if (dir) s.status = s.lastMs ? '侧栏下面' : '时间读不到';
      else s.status = '已不在';
      out.push(s);
      continue;
    }
    // 带了绝对路径就照它找（不在风的家下面也照找），没带才按名字找；
    // Antigravity 没带路径时按命令行自己的目录规则补两条默认路径。
    s.paths =
      s.declaredPaths && s.declaredPaths.length
        ? s.declaredPaths
        : isAntigravity(s.cli)
          ? antigravityPaths(cfg, s.id)
          : findPaths(s, cfg);
    const stat = statPaths(s.paths);
    s.bytes = stat.bytes;
    s.lastMs = stat.lastMs;
    s.unreadable = stat.unreadable;
    // Claude 的会话由用户自己删（用户 2026-11-23：「claude的会话我自己删」），只列不删
    if (String(s.cli).toLowerCase() === 'claude') s.status = '用户自己删';
    else if (stat.lastMs && now - stat.lastMs < FRESH_MS) s.status = '在跑';
    else if (queued.has(s.id) || sections.some((text) => text.includes(s.id))) s.status = '在用';
    else if (!s.paths.length) s.status = '已不在';
    else if (!stat.lastMs) s.status = '时间读不到';
    else s.status = '可清理';
    out.push(s);
  }
  out.sort((a, b) => (a.cli + a.id).localeCompare(b.cli + b.id));
  return out;
}

// 明确指定的会话：在跑一律不删；在用只有 --force 才放行；找不到文件的没东西可删。
// 留下的只有：最近 15 分钟有改动（在跑）、待派队列还要接着用、回执写着等回答且不满 24 小时、Claude 用户自己删、Marvis 在跑或界面读不到。
// 等回答超过 24 小时照删，并在原因里写明。
function plan(sessions, o, allHandbacks = new Map(), now = Date.now()) {
  // 保留原因：只有等回答不满 24 小时这条；读不到时间由各分支单独挡住。
  const holdReason = (s) => {
    const info = allHandbacks.get(s.id);
    if (!info) return '';
    const age = now - info.atMs;
    return info.等回答 && age < ASK_HANDBACK_KEEP_MS
      ? '回执还写着等回答，没被回答或停掉，不删'
      : '';
  };
  // 等回答超过 24 小时照删，把原因写进计划（emitPlan 会输出，就是日志）。
  const deleteLog = (s) => {
    const info = allHandbacks.get(s.id);
    return info && info.等回答 && now - info.atMs >= ASK_HANDBACK_KEEP_MS
      ? '等回答已超 24 小时，照删'
      : '';
  };
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const picked = [];
  if (o.ids.length) {
    for (const id of o.ids) {
      const s = byId.get(id);
      if (!s)
        picked.push({
          cli: '',
          id,
          at: '',
          lastMs: 0,
          bytes: 0,
          paths: [],
          status: '已不在',
          action: 'skip',
          reason: '登记的会话表里没有这个编号',
        });
      else if (s.marvis) {
        if (s.status === '在跑')
          picked.push({ ...s, action: 'skip', reason: '侧栏显示还在跑或等确认，不删' });
        else if (s.status === '读不到界面')
          picked.push({ ...s, action: 'skip', reason: 'Marvis 界面读不到，不猜它跑没跑' });
        else if (s.status === '已不在')
          picked.push({ ...s, action: 'skip', reason: 'Marvis 侧栏里已经没有这个对话' });
        else if (s.queued)
          picked.push({ ...s, action: 'skip', reason: '待派队列里还要接着用，不删' });
        else if (s.status === '在用' && !o.force)
          picked.push({
            ...s,
            action: 'skip',
            reason: '交接回执或待派队列还指着这个对话，要删就加 --force',
          });
        else if (holdReason(s)) picked.push({ ...s, action: 'skip', reason: holdReason(s) });
        else if (!s.lastMs)
          picked.push({ ...s, action: 'skip', reason: '拿不到这个 Marvis 对话的最后时间，留着' });
        else picked.push({ ...s, action: 'delete', reason: deleteLog(s) });
      } else if (s.status === '用户自己删')
        picked.push({ ...s, action: 'skip', reason: 'Claude 的会话由用户自己删' });
      else if (s.status === '在跑')
        picked.push({ ...s, action: 'skip', reason: '最近 15 分钟有改动，还在跑' });
      else if (s.queued)
        picked.push({ ...s, action: 'skip', reason: '待派队列里还要接着用，不删' });
      else if (s.status === '在用' && !o.force)
        picked.push({ ...s, action: 'skip', reason: '台账或待派队列标着在用，要删就加 --force' });
      else if (!s.paths.length)
        picked.push({ ...s, action: 'skip', reason: '按名字找不到会话文件' });
      else if (!s.lastMs) picked.push({ ...s, action: 'skip', reason: '时间读不到，留着' });
      else if (holdReason(s)) picked.push({ ...s, action: 'skip', reason: holdReason(s) });
      else picked.push({ ...s, action: 'delete', reason: deleteLog(s) });
    }
  } else {
    for (const s of sessions) {
      const noTime = !s.lastMs && s.paths && s.paths.length;
      const cleanable = s.status === '可清理' || s.status === '侧栏下面' || !!noTime;
      if (noTime) picked.push({ ...s, action: 'skip', reason: '时间读不到，留着' });
      // 队列要接着用的先写具体原因；Marvis 没有时间证据的排在「等回答」后面。
      else if (s.queued)
        picked.push({ ...s, action: 'skip', reason: '待派队列里还要接着用，不删' });
      else if (!cleanable && !(s.marvis && !s.lastMs)) {
        const reason =
          s.status === '在跑'
            ? s.marvis
              ? '侧栏显示还在跑或等确认，不删'
              : '最近 15 分钟有改动，还在跑'
            : s.status === '读不到界面'
              ? 'Marvis 界面读不到，不猜它跑没跑'
              : s.status === '用户自己删'
                ? 'Claude 的会话由用户自己删'
                : `状态是${s.status}`;
        picked.push({ ...s, action: 'skip', reason });
      } else if (holdReason(s)) picked.push({ ...s, action: 'skip', reason: holdReason(s) });
      else if (s.marvis && !s.lastMs)
        picked.push({ ...s, action: 'skip', reason: '拿不到这个 Marvis 对话的最后时间，留着' });
      else picked.push({ ...s, action: 'delete', reason: deleteLog(s) });
    }
  }
  return picked;
}

function humanSize(n) {
  if (!n) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${i === 0 ? v : v.toFixed(1)} ${units[i]}`;
}

function timeText(ms) {
  return ms ? new Date(ms).toISOString() : '（无文件）';
}

function emitList(sessions, out, json) {
  for (const s of sessions) {
    if (json)
      out(
        JSON.stringify({
          家名: s.cli,
          会话编号: s.id,
          登记时间: s.at || '（未登记）',
          最后改动时间: timeText(s.lastMs),
          占用大小: humanSize(s.bytes),
          字节: s.bytes,
          状态: s.status,
          路径: s.paths,
        }),
      );
    else
      out(
        [s.cli, s.id, s.at || '（未登记）', timeText(s.lastMs), humanSize(s.bytes), s.status].join(
          '\t',
        ),
      );
  }
}

function emitPlan(items, out, json) {
  for (const it of items) {
    const row = {
      家名: it.cli,
      会话编号: it.id,
      状态: it.status,
      动作: it.action,
      原因: it.reason,
      路径: it.paths,
    };
    if (json) out(JSON.stringify(row));
    else
      out(
        `${it.action === 'delete' ? '删' : '留'}\t${it.cli}\t${it.id}\t${it.status}${it.reason ? `\t${it.reason}` : ''}\n  ${it.paths.join('\n  ')}`,
      );
  }
}

function emptyApplyResult() {
  return { deleted: [], absent: [], failed: [] };
}

function applyItem(path, outcome, reason = '') {
  return { path: String(path), outcome, reason: String(reason || '') };
}

function outcomeOf(value, fallback = 'failed') {
  const s = String(value ?? '').toLowerCase();
  if (s === 'deleted' || s.includes('已删') || s.includes('删除成功')) return 'deleted';
  if (s === 'absent' || s === 'missing' || s.includes('本来就不在') || s.includes('已不在'))
    return 'absent';
  if (s === 'failed' || s === 'error' || s.includes('失败')) return 'failed';
  return fallback;
}

function mergeApplyResult(target, items) {
  for (const it of items || []) {
    if (!it || !it.path) continue;
    target[it.outcome].push(applyItem(it.path, it.outcome, it.reason));
  }
  return target;
}

// 一批的回执可能来自 PowerShell，也可能来自单测注入的假回收站；没回执的路径按整批成败兜底。
function batchResults(raw, batch) {
  let list = [];
  if (Array.isArray(raw)) list = raw;
  else if (raw && typeof raw === 'object' && Array.isArray(raw.结果)) list = raw.结果;
  else if (raw && typeof raw === 'object' && Array.isArray(raw.results)) list = raw.results;
  else if (raw && typeof raw === 'object' && Array.isArray(raw.deleted)) {
    list = [
      ...raw.deleted.map((p) => applyItem(p, 'deleted')),
      ...(raw.absent || []).map((p) => applyItem(p, 'absent')),
      ...(raw.failed || []).map((p) => (typeof p === 'string' ? applyItem(p, 'failed') : p)),
    ];
  } else if (raw && typeof raw === 'object') {
    return batch.map((p) =>
      applyItem(p, outcomeOf(raw.outcome ?? raw.结果, 'deleted'), raw.reason ?? raw.原因 ?? ''),
    );
  }
  const byPath = new Map();
  for (const item of list) {
    const o = item && typeof item === 'object' ? item : {};
    const p = String(o.path ?? o.路径 ?? '');
    if (!p) continue;
    byPath.set(p, applyItem(p, outcomeOf(o.outcome ?? o.结果, 'failed'), o.reason ?? o.原因 ?? ''));
  }
  return batch.map(
    (p) =>
      byPath.get(p) ||
      applyItem(
        p,
        raw === undefined ? 'deleted' : 'failed',
        raw === undefined ? '' : '分批没有回执',
      ),
  );
}

function recycleBatch(paths, progress) {
  if (progress) process.stderr.write(`送回收站 ${paths.length} 项...\n`);
  const quoted = paths.map((p) => `  '${p.replace(/'/g, "''")}'`).join(',\n');
  const script = [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$ErrorActionPreference = "Continue"',
    'Add-Type -AssemblyName Microsoft.VisualBasic',
    '$paths = @(',
    quoted,
    ')',
    'foreach ($p in $paths) {',
    '  $outcome = "failed"',
    '  $reason = ""',
    '  if (Test-Path -LiteralPath $p -PathType Leaf) {',
    '    try {',
    '      [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin)',
    '      if (Test-Path -LiteralPath $p) { $outcome = "failed"; $reason = "删完还在" } else { $outcome = "deleted" }',
    '    } catch { $outcome = "failed"; $reason = $_.Exception.Message }',
    '  } elseif (Test-Path -LiteralPath $p -PathType Container) {',
    '    try {',
    '      [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin)',
    '      if (Test-Path -LiteralPath $p) { $outcome = "failed"; $reason = "删完还在" } else { $outcome = "deleted" }',
    '    } catch { $outcome = "failed"; $reason = $_.Exception.Message }',
    '  } else {',
    '    $outcome = "absent"',
    '  }',
    '  [pscustomobject]@{ path = $p; outcome = $outcome; reason = $reason } | ConvertTo-Json -Compress',
    '}',
  ].join('\n');
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const r = cp.spawnSync(
    'powershell',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    { encoding: 'utf8', timeout: 120000, windowsHide: true },
  );
  const failedBatch =
    r.error || r.status !== 0
      ? `删进回收站失败：${(r.stderr || r.error || r.stdout || '').toString().slice(0, 500)}`
      : '';
  const reported = [];
  const seen = new Set();
  for (const line of String(r.stdout || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (!row || !row.path) continue;
    seen.add(String(row.path));
    reported.push(
      applyItem(
        row.path,
        outcomeOf(row.outcome, failedBatch ? 'failed' : 'deleted'),
        row.reason || failedBatch,
      ),
    );
  }
  for (const p of paths) {
    if (!seen.has(String(p)))
      reported.push(applyItem(p, failedBatch ? 'failed' : 'deleted', failedBatch));
  }
  return reported;
}

// 分批：一批最多 200 项，路径总字数不过 maxChars。-EncodedCommand 是脚本转 UTF-16 再 base64，
// 字数约乘 2.7，Windows 一条命令行上限 32767 字，按 10000 字切才不报 ENAMETOOLONG（2026-11-23 临时目录 209 项实测超过）。
function splitBatches(paths, maxChars = 10000, maxCount = 200) {
  const out = [];
  let batch = [];
  let size = 0;
  for (const p of paths) {
    const len = String(p).length + 6;
    if (batch.length && (batch.length >= maxCount || size + len > maxChars)) {
      out.push(batch);
      batch = [];
      size = 0;
    }
    batch.push(p);
    size += len;
  }
  if (batch.length) out.push(batch);
  return out;
}

// 量大时分批送，不弹确认；一批失败只影响这一批，别的批照样记成败。
function recycle(paths, progress, deps = {}) {
  const result = emptyApplyResult();
  const batchFn = typeof deps.recycleBatch === 'function' ? deps.recycleBatch : recycleBatch;
  for (const batch of splitBatches(paths)) {
    let raw;
    try {
      raw = batchFn(batch, progress);
    } catch (e) {
      raw = batch.map((p) => applyItem(p, 'failed', e instanceof Error ? e.message : String(e)));
    }
    mergeApplyResult(result, batchResults(raw, batch));
  }
  return result;
}

// === 临时目录清理：按前缀认我们留下的东西，豁免规则集中在这里 ===

// .lock 文件里记的进程还活着就不动。lock 内容是 JSON（pid / until / token 之类）。
function lockOwnerAlive(p) {
  let o;
  try {
    o = JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return false;
  }
  const pid = Number(o.pid || o.进程号 || 0);
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === 'EPERM';
  }
}

// 一个顶层临时项是不是程序运行时文件：_MEI*、.dll、.node 这类。
function isRuntimeFile(name) {
  return TEMP_CLEAN_CONFIG.运行时文件.some((re) => re.test(name));
}

// 判断某个临时项为什么要留下；返回空串表示可清。
function tempKeepReason(e, full, cfg, sec) {
  const name = e.name;
  const tmp = path.resolve(cfg.tempDir || os.tmpdir());
  // 受保护：%TEMP%\claude\ 整个目录
  if (path.resolve(full) === path.join(tmp, TEMP_CLEAN_CONFIG.受保护目录))
    return '受保护目录（临时目录里的 claude）';
  // 程序运行时文件
  if (isRuntimeFile(name)) return '程序运行时文件（_MEI*/.dll/.node 这类）';
  // 30 分钟内改动过
  if (sec.now - sec.mtimeMs < TEMP_CLEAN_CONFIG.新鲜期毫秒) return '30 分钟内改动过';
  // lock 文件里记的进程还活着
  if (name.endsWith('.lock') && lockOwnerAlive(full)) return 'lock 文件里记的进程还活着';
  // 目录里带活进程 lock（例如 收尾清理锁-* 里有 pai-marvis-*.lock）
  if (e.isDirectory()) {
    let alive = false;
    try {
      for (const sub of fs.readdirSync(full))
        if (sub.endsWith('.lock') && lockOwnerAlive(path.join(full, sub))) {
          alive = true;
          break;
        }
    } catch {
      /* 读不到就不据此豁免 */
    }
    if (alive) return '目录里有 lock 记的进程还活着';
  }
  return '';
}

// 扫描临时目录顶层，分出「按前缀命中的」和「调研抓取的网页副本/截图」。
function scanTemp(cfg) {
  const tmp = path.resolve(cfg.tempDir || os.tmpdir());
  const now = Date.now();
  const hits = [];
  const research = [];
  let entries;
  try {
    entries = fs.readdirSync(tmp, { withFileTypes: true });
  } catch {
    return { hits, research, tmp };
  }
  for (const e of entries) {
    const full = path.join(tmp, e.name);
    // 受保护目录 %TEMP%\claude\ 单独列出来（即便不命中前缀），让人看见它被保护。
    if (path.resolve(full) === path.join(tmp, TEMP_CLEAN_CONFIG.受保护目录)) {
      hits.push({
        name: e.name,
        path: full,
        prefix: '',
        bytes: sizeOf(full),
        mtimeMs: 0,
        action: 'skip',
        reason: '受保护目录（临时目录里的 claude）',
      });
      continue;
    }
    const prefix = TEMP_CLEAN_CONFIG.前缀.find((p) => e.name.startsWith(p));
    if (prefix) {
      let st,
        mtimeMs = 0;
      try {
        st = fs.statSync(full);
        mtimeMs = st.mtimeMs;
      } catch {
        /* 刚被别人删掉 */
      }
      const keepReason = tempKeepReason(e, full, cfg, { now, mtimeMs });
      hits.push({
        name: e.name,
        path: full,
        prefix,
        bytes: sizeOf(full),
        mtimeMs,
        action: keepReason ? 'skip' : 'delete',
        reason: keepReason,
      });
      continue;
    }
    // 调研抓取的网页副本和截图：不在前缀名单里，先不动，列出来。
    if (
      TEMP_CLEAN_CONFIG.调研网页副本.some((re) => re.test(e.name)) ||
      TEMP_CLEAN_CONFIG.调研截图.some((re) => re.test(e.name))
    ) {
      let bytes = 0,
        mtimeMs = 0;
      try {
        const st = fs.statSync(full);
        bytes = sizeOf(full);
        mtimeMs = st.mtimeMs;
      } catch {
        /* 跳过 */
      }
      research.push({ name: e.name, path: full, bytes, mtimeMs });
    }
  }
  hits.sort((a, b) => a.prefix.localeCompare(b.prefix, 'zh') || a.name.localeCompare(b.name, 'zh'));
  research.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  return { hits, research, tmp };
}

function emitTemp(items, out, json) {
  for (const it of items) {
    if (json)
      out(
        JSON.stringify({
          类别: '临时目录',
          前缀: it.prefix,
          名称: it.name,
          动作: it.action,
          原因: it.reason,
          字节: it.bytes,
          路径: it.path,
        }),
      );
    else
      out(
        `${it.action === 'delete' ? '删' : '留'}\t临时\t${it.prefix}\t${it.name}\t${humanSize(it.bytes)}${it.reason ? `\t${it.reason}` : ''}`,
      );
  }
}

function tempSummary(items) {
  const del = items.filter((i) => i.action === 'delete');
  const keep = items.filter((i) => i.action === 'skip');
  const byPrefix = {};
  for (const it of del) {
    const k = it.prefix;
    if (!byPrefix[k]) byPrefix[k] = { count: 0, bytes: 0 };
    byPrefix[k].count++;
    byPrefix[k].bytes += it.bytes;
  }
  const byReason = {};
  for (const it of keep) byReason[it.reason] = (byReason[it.reason] || 0) + 1;
  return {
    deleted: del.length,
    deletedBytes: del.reduce((a, b) => a + b.bytes, 0),
    kept: keep.length,
    keptBytes: keep.reduce((a, b) => a + b.bytes, 0),
    byPrefix,
    byReason,
  };
}

function apply(paths, cfg, deps = {}) {
  const result = emptyApplyResult();
  if (!paths.length) return result;
  if (typeof deps.recycle === 'function') {
    return mergeApplyResult(result, batchResults(deps.recycle(paths, cfg), paths));
  }
  if (typeof deps.recycleBatch === 'function' || !cfg.trash) {
    // recycle 已经是按批合并好的 {deleted, absent, failed}，直接当结果用。
    return recycle(paths, !!process.env.PAI_CLEAN_PROGRESS, deps);
  }
  fs.mkdirSync(cfg.trash, { recursive: true });
  for (const p of paths) {
    if (!fs.existsSync(p)) {
      result.absent.push(applyItem(p, 'absent'));
      continue;
    }
    const name = `${path.basename(p)}-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
    try {
      fs.renameSync(p, path.join(cfg.trash, name));
      result.deleted.push(applyItem(p, 'deleted'));
    } catch (e) {
      result.failed.push(applyItem(p, 'failed', e instanceof Error ? e.message : String(e)));
    }
  }
  return result;
}

// Antigravity 自己的对话清理命令：先找环境变量给的 agy，再找 %LOCALAPPDATA%\agy\bin\agy.exe。
function agyExecutable() {
  const fromEnv = String(process.env.PAI_CLEAN_AGY || '').trim();
  if (fromEnv) return fromEnv;
  const local = process.env.LOCALAPPDATA || '';
  if (!local) return '';
  const exe = path.join(local, 'agy', 'bin', 'agy.exe');
  return fs.existsSync(exe) ? exe : '';
}

function runAgyClean(ids) {
  const agy = agyExecutable();
  if (!agy) return { ok: false, missing: true, reason: '没装 Antigravity 命令行' };
  // 正式跑的是 agy.exe；自测/单测指过来的是 .js 小脚本，用当前 Node 起。
  const isScript = /\.(?:c|m)?js$/i.test(agy);
  const program = isScript ? process.execPath : agy;
  const args = isScript
    ? [agy, 'conversations', 'clean', '--yes', ...ids]
    : ['conversations', 'clean', '--yes', ...ids];
  let r;
  try {
    r = cp.spawnSync(program, args, { encoding: 'utf8', timeout: 120000, windowsHide: true });
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
  if (r.error || r.status !== 0)
    return {
      ok: false,
      reason: `Antigravity 命令行清理失败：${String(r.stderr || r.stdout || r.error || '').slice(0, 300)}`,
    };
  return { ok: true };
}

// apply 的 Antigravity 分支：一批会话一起交给 agy 删，命令行没删掉的（比如 brain 目录还在）再送回收站。
function applyAntigravity(items, cfg, deps = {}) {
  const result = emptyApplyResult();
  if (!items.length) return result;
  const clean = typeof deps.agyClean === 'function' ? deps.agyClean : runAgyClean;
  let outcome;
  try {
    outcome = clean(items.map((it) => it.id)) || {};
  } catch (e) {
    outcome = { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
  if (outcome.ok !== true) {
    // 没装/没删成：路径都记失败，登记留着，别把还能续用的会话从表里划掉。
    const reason = String(outcome.reason || 'Antigravity 命令行清理失败');
    for (const it of items)
      for (const p of it.paths.length ? it.paths : [it.id])
        result.failed.push(applyItem(p, 'failed', reason));
    return result;
  }
  const left = [];
  for (const it of items)
    for (const p of it.paths) {
      if (fs.existsSync(p)) left.push(p);
      else result.absent.push(applyItem(p, 'absent'));
    }
  const recycled = recycle(left, !!process.env.PAI_CLEAN_PROGRESS, deps);
  result.deleted.push(...recycled.deleted);
  result.absent.push(...recycled.absent);
  result.failed.push(...recycled.failed);
  return result;
}

function lockFilePath(cfg) {
  return cfg.lockFile || path.join(os.tmpdir(), '清理辅助蜂群会话.lock');
}

function readLockPid(file) {
  try {
    const o = JSON.parse(fs.readFileSync(file, 'utf8'));
    const pid = Number(o.pid || o.进程号 || 0);
    return Number.isInteger(pid) && pid > 0 ? pid : 0;
  } catch {
    return 0;
  }
}

function acquireRunLock(cfg) {
  const file = lockFilePath(cfg);
  let lastError;
  for (let i = 0; i < 2; i++) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const fd = fs.openSync(file, 'wx');
      try {
        fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }) + '\n');
      } finally {
        fs.closeSync(fd);
      }
      return { file, acquired: true };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const owner = readLockPid(file);
      if (owner && lockOwnerAlive(file)) return { file, acquired: false, pid: owner };
      try {
        fs.unlinkSync(file);
      } catch {
        /* 残留锁刚被别人清掉 */
      }
      lastError = e;
    }
  }
  throw lastError || new Error('清理锁一直被占用');
}

function releaseRunLock(lock) {
  if (!lock || !lock.acquired) return;
  if (readLockPid(lock.file) !== process.pid) return;
  try {
    fs.unlinkSync(lock.file);
  } catch {
    /* 已经不在就算了 */
  }
}

function busyRunResult(out, o, lock) {
  const message = `正在清理（进程 ${lock.pid}）`;
  const emit = typeof out === 'function' ? out : () => {};
  if (o && o.json) emit(JSON.stringify({ 状态: '失败', 原因: message, 锁文件: lock.file }));
  else emit(`失败\t${message}`);
  return { ok: false, busy: true, message, deletedIds: [], failedPaths: [] };
}

// 同一时刻只跑一份：锁放系统临时目录，进程还活着就直接回失败，残留锁清掉接着跑。
function run(cfg, o, out, deps = {}) {
  const lock = acquireRunLock(cfg);
  if (!lock.acquired) return busyRunResult(out, o, lock);
  try {
    return runUnlocked(cfg, o, out, deps);
  } finally {
    releaseRunLock(lock);
  }
}

// 逐项回执按路径归好：deleted/absent 都算文件不在了，failed 留在登记表里。
function applyOutcomeMap(result) {
  const map = new Map();
  for (const it of result.deleted) map.set(it.path, { outcome: 'deleted', reason: it.reason });
  for (const it of result.absent) map.set(it.path, { outcome: 'absent', reason: it.reason });
  for (const it of result.failed) map.set(it.path, { outcome: 'failed', reason: it.reason });
  return map;
}

function runUnlocked(cfg, o, out, deps = {}) {
  const sessions = collect(cfg, deps);
  const now = Date.now();
  const allHandbacks = allHandbackInfo(cfg, now);
  // 临时目录扫描：--clean / --list 都认一遍（--list 只列不删）
  const scanned = scanTemp(cfg);
  const temp = scanned.hits;
  const tempStat = tempSummary(temp);
  if (o.list) {
    emitList(sessions, out, o.json);
    emitTemp(temp, out, o.json);
    return {
      sessions,
      items: [],
      temp,
      tempStat,
      research: scanned.research,
      deletedIds: [],
      failedPaths: [],
      partial: false,
    };
  }
  const items = plan(sessions, o, allHandbacks, now);
  emitPlan(items, out, o.json);
  emitTemp(temp, out, o.json);
  if (o.dryRun)
    return {
      sessions,
      items,
      temp,
      tempStat,
      research: scanned.research,
      deletedIds: [],
      failedPaths: [],
      partial: false,
    };
  const deletable = [];
  const paths = [];
  const marvisIds = [];
  const hiddenIds = [];
  const antigravityItems = [];
  for (const it of items) {
    if (it.action !== 'delete') continue;
    const cli = String(it.cli).toLowerCase();
    if (cli === 'marvis') (it.status === '侧栏下面' ? hiddenIds : marvisIds).push(it.id);
    else if (cli === 'antigravity') antigravityItems.push(it);
    else {
      deletable.push(it);
      paths.push(...it.paths);
    }
  }
  // Antigravity 走自己的命令行删，余下路径在下面单独回收。
  deletable.push(...antigravityItems);
  // 侧栏上看得见的先删，删完更早的那页才会露出来
  marvisIds.push(...hiddenIds);
  const failLine = (p, reason) => {
    if (o.json) out(JSON.stringify({ 状态: '失败', 路径: String(p), 原因: String(reason || '') }));
    else out('失败\t' + p + '\t' + (reason || ''));
  };
  let sessionResult;
  try {
    sessionResult = apply(paths, cfg, deps);
  } catch (e) {
    // 整批自己抛错（比如回收站建不出来）：已经不在的算删掉，其余按失败留着，
    // 别把已删的编号漏在登记表里。
    sessionResult = emptyApplyResult();
    const reason = e instanceof Error ? e.message : String(e);
    for (const it of deletable) {
      for (const p of it.paths) {
        if (fs.existsSync(p)) sessionResult.failed.push(applyItem(p, 'failed', reason));
        else sessionResult.deleted.push(applyItem(p, 'deleted'));
      }
    }
  }
  // Antigravity 的会话一批只调一次 agy，删完还在的路径照 applyItem 记逐项成败。
  let agyResult = emptyApplyResult();
  if (antigravityItems.length) {
    try {
      agyResult = applyAntigravity(antigravityItems, cfg, deps);
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      for (const it of antigravityItems)
        for (const p of it.paths) agyResult.failed.push(applyItem(p, 'failed', reason));
    }
  }
  const outcomeByPath = applyOutcomeMap(sessionResult);
  for (const it of [...agyResult.deleted, ...agyResult.absent, ...agyResult.failed])
    outcomeByPath.set(it.path, { outcome: it.outcome, reason: it.reason });
  const deletedIds = [];
  const failedPaths = [];
  let doneCount = 0;
  for (const it of deletable) {
    let done = true;
    for (const p of it.paths) {
      const hit = outcomeByPath.get(p);
      // 没回执的路径按失败算，不能因为分批漏了一条回执就把它从登记表划掉。
      if (!hit || hit.outcome === 'failed') {
        done = false;
        failedPaths.push(p);
        failLine(p, hit ? hit.reason : '分批没有回执');
      }
    }
    if (done) {
      deletedIds.push(it.id);
      doneCount += 1;
    }
  }
  // 顺带清 %TEMP% 里按前缀认出来的东西：一律送回收站，分批循环送，不弹确认；失败路径也列出来。
  let tempResult = emptyApplyResult();
  try {
    tempResult = apply(
      temp.filter((t) => t.action === 'delete').map((t) => t.path),
      cfg,
      deps,
    );
  } catch {
    // 临时目录这一批自己失败就当没删，不影响会话登记表的更新。
  }
  for (const it of tempResult.failed) {
    failedPaths.push(it.path);
    failLine(it.path, it.reason);
  }
  // Marvis 对话走它界面里的删除，不留副本（用户 2026-11-23：「不要弄副本，直接进回收站。用完即删」）
  for (const id of marvisIds) {
    try {
      deleteMarvisConv(cfg, id, deps);
      deletedIds.push(id);
    } catch (e) {
      out(`留\tMarvis\t${id}\t删除失败\t${e.message}`);
    }
  }
  // 文件已经没了的登记也一并划掉，免得登记表越积越长；Marvis 读不到界面时不算已不在。
  const gone = sessions.filter((s) => s.status === '已不在').map((s) => s.id);
  if (deletedIds.length || gone.length) {
    const registry = readRegistry(cfg.registry);
    for (const id of [...deletedIds, ...gone]) delete registry[id];
    writeRegistry(cfg, registry);
  }
  const partial = failedPaths.length > 0;
  if (partial) {
    if (o.json)
      out(
        JSON.stringify({ 状态: '部分完成', 已删会话: doneCount, 失败路径数: failedPaths.length }),
      );
    else
      out(
        '只做完一部分：删掉 ' +
          doneCount +
          ' 个会话，' +
          failedPaths.length +
          ' 条路径没删成；登记表只划掉删掉的，其余留着',
      );
  }
  return {
    sessions,
    items,
    temp,
    tempStat,
    research: scanned.research,
    deletedIds,
    failedPaths,
    partial,
  };
}

let selftestPrefixRank = [];
function selftest() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '清理辅助蜂群会话-'));
  const fails = [];
  const ok = (name, cond) => {
    if (!cond) fails.push(name);
  };
  const mk = (rel) => fs.mkdirSync(path.join(root, rel), { recursive: true });
  const file = (rel) => {
    const p = path.join(root, rel);
    fs.writeFileSync(p, '假内容，不看内容');
    return p;
  };
  const old = (t) => {
    fs.utimesSync(t, new Date(Date.now() - 10 * 86400000), new Date(Date.now() - 10 * 86400000));
  };
  const ageMs = (t, ms) => {
    fs.utimesSync(t, new Date(Date.now() - ms), new Date(Date.now() - ms));
  };
  const snapshot = () => {
    const out = [];
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else out.push(path.relative(root, p));
      }
    };
    walk(root);
    return out.sort().join('\n');
  };
  try {
    const cfg = {
      home: path.join(root, 'home'),
      fengDir: path.join(root, '风', 'sessions'),
      ledgerRoot: path.join(root, '项目'),
      registry: path.join(root, '登记表.json'),
      trash: path.join(root, '回收站'),
      // 自测：运行锁也放假的目录，绝不占真实的系统临时目录
      lockFile: path.join(root, '清理锁.lock'),
      // 自测：临时目录也造假，绝不扫真实的 %TEMP%
      tempDir: path.join(root, '临时目录'),
      handoffRoots: [path.join(root, '项目/projX/交接')],
      queueFile: path.join(root, '待派.json'),
      receiptRoot: path.join(root, '回执'),
      marvisUserRoot: path.join(root, 'MarvisUser'),
    };
    for (const rel of [
      'home/.codebuddy/projects/projA',
      'home/.codebuddy/file-history',
      'home/.codebuddy/tasks',
      'home/.codebuddy/todos',
      'home/.codebuddy/logs/sessions/projA',
      'home/.qoder-cn/projects/projB',
      'home/.qoder-cn/file-history',
      'home/.qoder-cn/tasks',
      'home/.qoder-cn/todos',
      'home/.qoder-cn/logs/sessions/projB',
      'home/.claude/projects/projC',
      'home/.claude/file-history',
      'home/.claude/tasks',
      'home/.claude/todos',
      'home/.claude/logs/sessions/projC',
      '风/sessions',
      '项目/projX/交接/批次A',
      '项目/projY/交接/批次B/更深',
      'MarvisUser/u1/workspace/marvis-clean',
      'MarvisUser/u1/workspace/marvis-hidden',
      'MarvisUser/u1/workspace/marvis-ask-old',
      'MarvisUser/u1/workspace/marvis-pending-old',
      'MarvisUser/u1/workspace/marvis-live',
      '队列回执/回执-续',
      '回执/回执-新',
      '回执/回执-新马',
      '回执/回执-旧',
      '回执/回执-未写简报',
      '回执/回执-未写简报旧',
      '回执/回执-等回答',
      '回执/回执-等回答旧',
      '回执/回执-风新',
      '回执/回执-风旧',
      '回执/回执-续风',
      '回执/回执-风周',
      '回执/回执-三天',
    ])
      mk(rel);
    const runPath = file('home/.codebuddy/projects/projA/sess-run.jsonl');
    const usedPath = file('home/.qoder-cn/file-history/sess-used.json');
    const cleanPath = file('home/.codebuddy/tasks/sess-clean.json');
    const deepPath = file('home/.codebuddy/tasks/sess-deep.json');
    const piPath = file('风/sessions/sess-pi.jsonl');
    const claudePath = file('home/.claude/projects/projC/sess-claude-clean.jsonl');
    const configPath = file('home/.codebuddy/projects/projA/config.json');
    const queuedPath = file('风/sessions/sess-queued.jsonl');
    const freshPath = file('风/sessions/sess-fresh.jsonl');
    const oldHandPath = file('风/sessions/sess-oldhand.jsonl');
    const windNewPath = file('风/sessions/sess-wind-new.jsonl');
    const windOldPath = file('风/sessions/sess-wind-old.jsonl');
    const windWeekPath = file('风/sessions/sess-wind-week.jsonl');
    const queuedDirPath = file('风/sessions/sess-queued-dir.jsonl');
    const threeDayPath = file('风/sessions/sess-three-days.jsonl');
    const chatOnlyPath = file('风/sessions/chat-user.jsonl');
    const hashedPath = file('风/sessions/h-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jsonl');
    old(windNewPath);
    old(windOldPath);
    old(windWeekPath);
    old(queuedDirPath);
    old(chatOnlyPath);
    old(hashedPath);
    ageMs(threeDayPath, 3 * 86400000);
    old(file('MarvisUser/u1/workspace/marvis-clean/产物.txt'));
    old(file('MarvisUser/u1/workspace/marvis-hidden/产物.txt'));
    old(file('MarvisUser/u1/workspace/marvis-ask-old/产物.txt'));
    old(file('MarvisUser/u1/workspace/marvis-pending-old/产物.txt'));
    // 刚做完的对话：侧栏里有、工作目录里文件是新的，现在也照删
    file('MarvisUser/u1/workspace/marvis-live/产物.txt');
    for (const p of [
      usedPath,
      cleanPath,
      deepPath,
      piPath,
      claudePath,
      configPath,
      queuedPath,
      freshPath,
      oldHandPath,
    ])
      old(p);
    fs.writeFileSync(
      cfg.registry,
      JSON.stringify(
        {
          'sess-run': { cli: 'codebuddy', cwd: '/a', at: '2026-11-19T10:00:00.000Z' },
          'sess-used': { cli: 'qoderclicn', cwd: '/b', at: '2026-11-19T11:00:00.000Z' },
          'sess-clean': { cli: 'codebuddy', cwd: '/c', at: '2026-11-19T12:00:00.000Z' },
          'sess-pi': { cli: '风', cwd: '/d', at: '2026-11-19T13:00:00.000Z' },
          'sess-claude-clean': { cli: 'claude', cwd: '/dc', at: '2026-11-22T13:00:00.000Z' },
          'sess-deep': { cli: 'codebuddy', cwd: '/f', at: '2026-11-19T14:30:00.000Z' },
          'sess-missing': { cli: 'codebuddy', cwd: '/e', at: '2026-11-19T14:00:00.000Z' },
          'sess-fresh': { cli: '风', cwd: '/hf', at: '2026-11-19T15:00:00.000Z' },
          'sess-oldhand': { cli: '风', cwd: '/ho', at: '2026-11-19T15:30:00.000Z' },
          'marvis-run': { cli: 'Marvis', cwd: '/m1', at: '2026-11-20T10:00:00.000Z' },
          'marvis-used': { cli: 'Marvis', cwd: '/m2', at: '2026-11-20T11:00:00.000Z' },
          'marvis-clean': { cli: 'Marvis', cwd: '/m3', at: '2026-11-20T12:00:00.000Z' },
          'marvis-gone': { cli: 'Marvis', cwd: '/m4', at: '2026-11-20T13:00:00.000Z' },
          'marvis-hidden': { cli: 'Marvis', cwd: '/m5', at: '2026-11-20T14:00:00.000Z' },
          'marvis-queued': { cli: 'Marvis', cwd: '/m6', at: '2026-11-20T15:00:00.000Z' },
          'marvis-fresh': { cli: 'Marvis', cwd: '/m7', at: '2026-11-20T15:30:00.000Z' },
          'marvis-pending': { cli: 'Marvis', cwd: '/m8', at: '2026-11-20T15:40:00.000Z' },
          'marvis-pending-old': { cli: 'Marvis', cwd: '/m9', at: '2026-11-20T15:45:00.000Z' },
          'marvis-ask': { cli: 'Marvis', cwd: '/ma', at: '2026-11-20T16:00:00.000Z' },
          'marvis-ask-old': { cli: 'Marvis', cwd: '/mb', at: '2026-11-20T16:05:00.000Z' },
          'marvis-live': { cli: 'Marvis', cwd: '/mc', at: '2026-11-20T16:10:00.000Z' },
          'marvis-no-time': { cli: 'Marvis', cwd: '/md', at: '2026-11-20T16:15:00.000Z' },
        },
        null,
        1,
      ),
    );
    // 待派队列：风要 --resume sess-queued，Marvis 要 --continue 一个指着 marvis-queued 的回执目录
    fs.writeFileSync(
      path.join(root, '队列回执/回执-续/运行信息.json'),
      JSON.stringify({ 对话编号: 'marvis-queued' }),
    );
    fs.writeFileSync(
      cfg.queueFile,
      JSON.stringify([
        { 辅助蜂群: '风', 参数: ['--cli', '风', '--resume', 'sess-queued', '--out', 'x'] },
        {
          辅助蜂群: '风',
          参数: ['--cli', '风', '--resume', path.join(root, '回执/回执-续风'), '--out', 'z'],
        },
        {
          辅助蜂群: 'Marvis',
          参数: ['--out', 'y', '--continue', path.join(root, '队列回执/回执-续')],
        },
      ]),
    );
    fs.writeFileSync(
      path.join(root, '项目/projX/交接/批次A/台账.md'),
      '# 台账\n\n## 在用的辅助蜂群会话\n- sess-used\n\n## 别的\nsess-clean\n',
    );
    fs.writeFileSync(
      path.join(root, '项目/projY/交接/批次B/更深/台账.md'),
      '# 台账\n\n## 在用的辅助蜂群会话\n- sess-deep\n',
    );
    mk('项目/projX/交接/批次M/回执-用');
    fs.writeFileSync(
      path.join(root, '项目/projX/交接/批次M/回执-用/运行信息.json'),
      JSON.stringify({ 对话编号: 'marvis-used' }),
    );
    fs.writeFileSync(
      path.join(root, '回执/回执-新/简报.txt'),
      '状态：做完\nsession_id：sess-fresh\n',
    );
    fs.writeFileSync(path.join(root, '回执/回执-新马/简报.txt'), '状态：做完\n');
    fs.writeFileSync(
      path.join(root, '回执/回执-新马/运行信息.json'),
      JSON.stringify({ 对话编号: 'marvis-fresh' }),
    );
    fs.writeFileSync(
      path.join(root, '回执/回执-旧/简报.txt'),
      '状态：做完\nsession_id：sess-oldhand\n',
    );
    old(path.join(root, '回执/回执-旧/简报.txt'));
    fs.writeFileSync(
      path.join(root, '回执/回执-未写简报/运行信息.json'),
      JSON.stringify({ 对话编号: 'marvis-pending', 结束: new Date().toISOString() }),
    );
    fs.writeFileSync(
      path.join(root, '回执/回执-未写简报旧/运行信息.json'),
      JSON.stringify({
        对话编号: 'marvis-pending-old',
        结束: new Date(Date.now() - 2 * 3600000).toISOString(),
      }),
    );
    // 等回答回执：没被回答也没被停掉不删；超过 24 小时照删并写明原因
    fs.writeFileSync(
      path.join(root, '回执/回执-等回答/简报.txt'),
      '状态：等回答；耗时 3 分；回执目录：等回答\n',
    );
    fs.writeFileSync(
      path.join(root, '回执/回执-等回答/运行信息.json'),
      JSON.stringify({ 对话编号: 'marvis-ask', 结束: new Date().toISOString() }),
    );
    fs.writeFileSync(
      path.join(root, '回执/回执-等回答旧/简报.txt'),
      '状态：等回答；耗时 3 分；回执目录：等回答旧\n',
    );
    fs.writeFileSync(
      path.join(root, '回执/回执-等回答旧/运行信息.json'),
      JSON.stringify({ 对话编号: 'marvis-ask-old', 结束: new Date().toISOString() }),
    );
    ageMs(path.join(root, '回执/回执-等回答旧/简报.txt'), 25 * 3600000);
    // 风会话交回：不到 6 小时留着续用，超过 6 小时照删
    fs.writeFileSync(
      path.join(root, '回执/回执-风新/简报.txt'),
      '状态：做完\nsession_id：sess-wind-new\n',
    );
    fs.writeFileSync(
      path.join(root, '回执/回执-风旧/简报.txt'),
      '状态：做完\nsession_id：sess-wind-old\n',
    );
    ageMs(path.join(root, '回执/回执-风旧/简报.txt'), 7 * 3600000);
    // 待派卡 --resume 给回执目录：会话编号在简报里，不在 --resume 的值里（W56c 事故）
    fs.writeFileSync(
      path.join(root, '回执/回执-续风/简报.txt'),
      '状态：做完\nsession_id：sess-queued-dir\n',
    );
    fs.writeFileSync(
      path.join(root, '回执/回执-风周/简报.txt'),
      '状态：做完\nsession_id：sess-wind-week\n',
    );
    ageMs(path.join(root, '回执/回执-风周/简报.txt'), 8 * 86400000);
    // 没登记的会话只有在回执/台账/待派队列里对得上编号才收；三天那条靠这份回执进清理集合
    fs.writeFileSync(
      path.join(root, '回执/回执-三天/简报.txt'),
      '状态：做完\nsession_id：sess-three-days\n',
    );
    ageMs(path.join(root, '回执/回执-三天/简报.txt'), 8 * 86400000);

    // === 临时目录造假：造各前缀的旧项、四类豁免项、调研项，统计各前缀留下多少 ===
    const fakeTmp = cfg.tempDir;
    mk('临时目录');
    const tfile = (name, ageDays = 10) => {
      const p = path.join(fakeTmp, name);
      fs.writeFileSync(p, '假临时内容');
      if (ageDays) old(p);
      return p;
    };
    const tdir = (name, ageDays = 10) => {
      const p = path.join(fakeTmp, name);
      fs.mkdirSync(p, { recursive: true });
      fs.writeFileSync(path.join(p, '内容.txt'), '假');
      if (ageDays) old(p);
      return p;
    };
    // 各前缀都造旧项（应清）
    tfile('派子代理-旧.json');
    tdir('派子代理-旧目录');
    tfile('派Marvis信号-旧.json');
    tdir('收尾清理锁-旧');
    tfile('迭代信号-旧.json');
    tdir('chat-hooks-旧');
    tfile('feng-旧.log');
    tfile('清理辅助蜂群会话-旧.json'); // 单测临时目录
    tfile('git提交-自测-旧.json'); // 单测临时目录
    tfile('资产对照-旧.json'); // 单测临时目录
    // 豁免：30 分钟内改动过
    tfile('派子代理-新鲜.json', 0);
    // 豁免：lock 文件里进程还活着（当前进程一定活）
    const liveLock = path.join(fakeTmp, '派子代理-活锁.lock');
    fs.writeFileSync(liveLock, JSON.stringify({ pid: process.pid, until: Date.now() + 60000 }));
    old(liveLock);
    // 豁免：目录里有活进程的 lock
    const liveDir = path.join(fakeTmp, '收尾清理锁-活');
    fs.mkdirSync(liveDir, { recursive: true });
    fs.writeFileSync(
      path.join(liveDir, 'pai-marvis-1.lock'),
      JSON.stringify({ pid: process.pid, until: Date.now() + 60000 }),
    );
    old(liveDir);
    // 豁免：%TEMP%\claude\（受保护目录，即便名字带前缀也不动）
    tdir('claude');
    // 豁免：程序运行时文件（_MEI*/.dll/.node），即便名字带前缀也不动
    tfile('feng-_MEI1234');
    tfile('feng-运行.dll');
    tfile('feng-运行.node');
    // 调研抓取的网页副本和截图：不在前缀名单，只列不删
    tfile('调研页.html');
    tfile('ScreenShot_2026-11-22_测试.png');
    // 完全无关的项
    tfile('别人家的东西.txt');

    // === 临时目录清理自测（造完假项立刻扫，run 真删后文件就没了）===
    const scanned = scanTemp(cfg);
    const hitByName = Object.fromEntries(scanned.hits.map((h) => [h.name, h]));
    ok(
      '临时目录按前缀认，不认无关项',
      !!hitByName['派子代理-旧.json'] &&
        !!hitByName['派Marvis信号-旧.json'] &&
        !!hitByName['收尾清理锁-旧'] &&
        !!hitByName['迭代信号-旧.json'] &&
        !!hitByName['chat-hooks-旧'] &&
        !!hitByName['feng-旧.log'] &&
        !!hitByName['清理辅助蜂群会话-旧.json'] &&
        !!hitByName['git提交-自测-旧.json'] &&
        !('别人家的东西.txt' in hitByName) &&
        !('调研页.html' in hitByName),
    );
    ok(
      '30 分钟内改动过的不动',
      hitByName['派子代理-新鲜.json'] &&
        hitByName['派子代理-新鲜.json'].action === 'skip' &&
        hitByName['派子代理-新鲜.json'].reason.includes('30 分钟'),
    );
    ok(
      'lock 里进程还活着的不动（文件）',
      hitByName['派子代理-活锁.lock'] && hitByName['派子代理-活锁.lock'].action === 'skip',
    );
    ok(
      'lock 里进程还活着的不动（目录）',
      hitByName['收尾清理锁-活'] && hitByName['收尾清理锁-活'].action === 'skip',
    );
    ok('claude 目录不动', hitByName['claude'] && hitByName['claude'].action === 'skip');
    ok(
      '运行时文件不动',
      hitByName['feng-_MEI1234'].action === 'skip' &&
        hitByName['feng-运行.dll'].action === 'skip' &&
        hitByName['feng-运行.node'].action === 'skip',
    );
    ok(
      '调研网页截图单列、不进清理命中',
      scanned.research.length === 2 &&
        scanned.research.some((r) => r.name === '调研页.html') &&
        scanned.research.some((r) => r.name === 'ScreenShot_2026-11-22_测试.png'),
    );
    const ts = tempSummary(scanned.hits);
    ok(
      '临时汇总数得对',
      ts.deleted === 10 &&
        ts.kept === 7 &&
        ts.byPrefix['派子代理-'].count === 2 &&
        ts.byReason['30 分钟内改动过'] === 1,
    );
    // 交回用：按前缀数一数自测造的项，看哪几个前缀留得最多
    const byPrefix = {};
    for (const h of scanned.hits) if (h.prefix) byPrefix[h.prefix] = (byPrefix[h.prefix] || 0) + 1;
    selftestPrefixRank = Object.entries(byPrefix)
      .sort((a, b) => b[1] - a[1])
      .map(([p, n]) => `${p}:${n}`);

    const sections = ledgerSections(cfg.ledgerRoot);
    const sectionText = sections.join('\n');
    ok(
      '台账只认固定三层',
      sections.length === 1 &&
        sectionText.includes('sess-used') &&
        !sectionText.includes('sess-deep'),
    );

    // 假界面只读侧栏；用户自己开的 conv_user 不在登记表里，清理连列都不列它
    const marvisUI = {
      ok: true,
      convs: [
        { key: 'marvis-run', status: 'in_progress' },
        { key: 'marvis-used', status: 'completed' },
        { key: 'marvis-clean', status: 'completed' },
        { key: 'marvis-queued', status: 'completed' },
        { key: 'marvis-fresh', status: 'completed' },
        { key: 'marvis-pending', status: 'completed' },
        { key: 'marvis-pending-old', status: 'completed' },
        { key: 'marvis-ask', status: 'completed' },
        { key: 'marvis-ask-old', status: 'completed' },
        { key: 'marvis-live', status: 'completed', time: Date.now() },
        { key: 'marvis-no-time', status: 'completed' },
        { key: 'conv_user', status: 'completed' },
      ],
    };
    const marvisDeleted = [];
    const deps = {
      readMarvis: () => marvisUI,
      deleteMarvis: (id) => {
        marvisDeleted.push(id);
        return true;
      },
    };

    const sessions = collect(cfg, deps);
    const status = Object.fromEntries(sessions.map((s) => [s.id, s.status]));
    const held = (items, id) => items.find((i) => i.id === id);
    const allInfo = allHandbackInfo(cfg);
    ok(
      '回执按简报编号和对话编号认，时间取简报修改时间',
      allInfo.get('sess-fresh')?.来源 === '风' &&
        allInfo.get('marvis-fresh')?.来源 === 'Marvis' &&
        allInfo.get('sess-oldhand')?.来源 === '风' &&
        allInfo.get('sess-oldhand')?.等回答 === false,
    );
    ok(
      '简报还没写出来时用运行信息的结束时间兜底',
      allInfo.has('marvis-pending') &&
        !!allInfo.get('marvis-pending')?.atMs &&
        !!allInfo.get('marvis-pending-old')?.atMs,
    );
    const askPlan = plan(sessions, { ids: [], clean: true, force: false }, allInfo);
    const openPlan = plan(sessions, { ids: [], clean: true, force: false }, new Map());
    ok(
      '等回答状态从简报首行认出，风和 Marvis 分开记',
      allInfo.get('marvis-ask').等回答 === true &&
        allInfo.get('marvis-ask').来源 === 'Marvis' &&
        allInfo.get('sess-wind-new').来源 === '风' &&
        allInfo.get('sess-wind-new').等回答 === false,
    );
    ok(
      '等回答没被回答或停掉不删，超 24 小时照删并写明原因',
      held(askPlan, 'marvis-ask').action === 'skip' &&
        held(askPlan, 'marvis-ask').reason.includes('等回答') &&
        held(askPlan, 'marvis-ask-old').action === 'delete' &&
        held(askPlan, 'marvis-ask-old').reason.includes('24 小时'),
    );
    ok(
      '风会话交回不到 6 小时也照删，不再按交回时间留',
      held(askPlan, 'sess-wind-new').action === 'delete' &&
        held(askPlan, 'sess-wind-old').action === 'delete',
    );
    const forceQueued = plan(
      sessions,
      { ids: ['sess-queued', 'marvis-queued'], clean: false, force: true },
      allInfo,
    );
    ok(
      '待派队列还要接着用的会话加 --force 也不删',
      forceQueued.every((i) => i.action === 'skip' && i.reason.includes('接着用')),
    );
    const dirQueued = plan(
      sessions,
      { ids: ['sess-queued-dir'], clean: false, force: true },
      allInfo,
    );
    ok(
      '待派卡 --resume 给回执目录时按简报 session_id 保护那个会话，加 --force 也不删',
      dirQueued[0].action === 'skip' && dirQueued[0].reason.includes('接着用'),
    );
    ok(
      '7 天以内但不在用的会话也照删',
      held(askPlan, 'sess-three-days').action === 'delete' &&
        held(askPlan, 'sess-wind-week').action === 'delete',
    );
    ok(
      '刚交回但没在等回答的风会话照删，拿不到时间的 Marvis 仍留着',
      held(askPlan, 'sess-fresh').action === 'delete' &&
        held(askPlan, 'sess-oldhand').action === 'delete' &&
        held(askPlan, 'marvis-fresh').action === 'skip' &&
        held(askPlan, 'marvis-fresh').reason.includes('拿不到') &&
        held(askPlan, 'marvis-pending').action === 'skip' &&
        held(askPlan, 'marvis-pending-old').action === 'delete' &&
        held(openPlan, 'sess-fresh').action === 'delete',
    );
    const heldById = plan(sessions, { ids: ['sess-fresh', 'marvis-fresh'], force: true }, allInfo);
    ok(
      '指定编号加 --force 也照删刚交回但没等回答的风会话',
      heldById.find((i) => i.id === 'sess-fresh').action === 'delete' &&
        heldById.find((i) => i.id === 'marvis-fresh').reason.includes('拿不到'),
    );
    ok(
      '状态判得对',
      status['sess-run'] === '在跑' &&
        status['sess-used'] === '在用' &&
        status['sess-clean'] === '可清理' &&
        status['sess-pi'] === '可清理' &&
        status['sess-claude-clean'] === '用户自己删' &&
        status['sess-deep'] === '可清理' &&
        status['sess-missing'] === '已不在' &&
        status['sess-queued'] === '在用',
    );
    ok(
      '没登记的风群聊和 h- 哈希编号都不进清理集合',
      !('chat-user' in status) && !('h-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' in status),
    );
    ok(
      'Marvis 状态判得对，用户自己开的对话不进表',
      status['marvis-run'] === '在跑' &&
        status['marvis-used'] === '在用' &&
        status['marvis-clean'] === '可清理' &&
        status['marvis-gone'] === '已不在' &&
        !('conv_user' in status),
    );
    ok(
      '侧栏没画出来但文件夹还在的算侧栏下面，待派队列要续的算在用',
      status['marvis-hidden'] === '侧栏下面' && status['marvis-queued'] === '在用',
    );
    ok(
      'Marvis 刚做完的也照删，拿不到时间证据的留着写明原因',
      held(askPlan, 'marvis-live').action === 'delete' &&
        held(askPlan, 'marvis-clean').action === 'delete' &&
        held(askPlan, 'marvis-no-time').action === 'skip' &&
        held(askPlan, 'marvis-no-time').reason.includes('拿不到') &&
        status['marvis-no-time'] === '时间读不到',
    );
    const longPaths = Array.from(
      { length: 500 },
      (_, i) => `C:\\Users\\某人\\AppData\\Local\\Temp\\feng-stats-${i}-${'甲'.repeat(60)}`,
    );
    const batches = splitBatches(longPaths);
    ok(
      '送回收站按命令行长度分批，一项不漏',
      batches.length > 1 &&
        batches.reduce((n, b) => n + b.length, 0) === 500 &&
        batches.every((b) => b.length <= 200 && b.reduce((n, p) => n + p.length + 6, 0) <= 10000),
    );

    const blind = collect(cfg, { readMarvis: () => ({ ok: false, convs: [] }) });
    const blindClean = blind.find((s) => s.id === 'marvis-clean');
    const blindPlan = plan(blind, { ids: [], force: false });
    ok(
      'Marvis 界面读不到时一个都不删',
      blindClean.status === '读不到界面' &&
        blindPlan.find((i) => i.id === 'marvis-clean').action === 'skip',
    );

    const marvisRefused = plan(sessions, { ids: ['marvis-run', 'marvis-used'], force: false });
    ok(
      'Marvis 在跑和回执在用的都拒删',
      marvisRefused.every((i) => i.action === 'skip'),
    );

    const before = snapshot();
    const heldDry = run(
      cfg,
      {
        ids: [],
        list: false,
        clean: true,
        dryRun: true,
        json: false,
        force: false,
      },
      () => {},
      deps,
    );
    ok(
      '--dry-run 后一个文件都没少，Marvis 界面也没动',
      snapshot() === before && marvisDeleted.length === 0,
    );
    ok(
      '--dry-run 也把不在用的会话列成删',
      heldDry.items.find((i) => i.id === 'sess-fresh').action === 'delete',
    );

    const removed = run(
      cfg,
      {
        ids: [],
        list: false,
        clean: true,
        dryRun: false,
        json: false,
        force: false,
      },
      () => {},
      deps,
    );
    ok(
      '删除只动带会话编号的路径，假配置文件还在',
      removed.deletedIds.includes('sess-clean') &&
        removed.deletedIds.includes('sess-pi') &&
        !removed.deletedIds.includes('sess-claude-clean') &&
        removed.deletedIds.includes('sess-fresh') &&
        removed.deletedIds.includes('sess-oldhand') &&
        removed.deletedIds.includes('sess-wind-new') &&
        removed.deletedIds.includes('sess-three-days') &&
        !fs.existsSync(cleanPath) &&
        !fs.existsSync(piPath) &&
        fs.existsSync(claudePath) &&
        !fs.existsSync(freshPath) &&
        !fs.existsSync(oldHandPath) &&
        !fs.existsSync(windNewPath) &&
        !fs.existsSync(windOldPath) &&
        !fs.existsSync(threeDayPath) &&
        fs.existsSync(configPath) &&
        fs.existsSync(runPath) &&
        fs.existsSync(usedPath) &&
        fs.existsSync(queuedPath) &&
        fs.existsSync(queuedDirPath) &&
        fs.existsSync(chatOnlyPath) &&
        fs.existsSync(hashedPath),
    );
    ok(
      'Marvis 只删登记且可清理的，等回答没超时的不删、超时的照删',
      JSON.stringify(marvisDeleted) ===
        JSON.stringify([
          'marvis-ask-old',
          'marvis-clean',
          'marvis-live',
          'marvis-pending-old',
          'marvis-hidden',
        ]),
    );
    ok('删 Marvis 对话不留副本', !fs.readdirSync(cfg.trash).some((n) => n.includes('副本')));

    const refused = run(
      cfg,
      {
        ids: ['sess-run', 'sess-used'],
        list: false,
        clean: false,
        dryRun: true,
        json: false,
        force: false,
      },
      () => {},
      deps,
    );
    const forced = run(
      cfg,
      {
        ids: ['sess-run', 'sess-used'],
        list: false,
        clean: false,
        dryRun: true,
        json: false,
        force: true,
      },
      () => {},
      deps,
    );
    const pick = (items, id) => items.find((i) => i.id === id);
    ok(
      '在跑的拒删，在用的要 --force 才放行',
      pick(refused.items, 'sess-run').action === 'skip' &&
        pick(refused.items, 'sess-used').action === 'skip' &&
        pick(forced.items, 'sess-run').action === 'skip' &&
        pick(forced.items, 'sess-used').action === 'delete',
    );

    const registry = JSON.parse(fs.readFileSync(cfg.registry, 'utf8'));
    ok(
      '删掉的和文件已不在的会话从登记表里没了',
      !registry['sess-clean'] &&
        !registry['sess-pi'] &&
        registry['sess-claude-clean'] &&
        !registry['sess-deep'] &&
        !registry['sess-missing'] &&
        registry['sess-run'] &&
        registry['sess-used'] &&
        !registry['sess-fresh'] &&
        !registry['sess-oldhand'] &&
        !registry['sess-wind-new'] &&
        !registry['sess-three-days'],
    );
    ok(
      'Marvis 删掉和已不在的从登记表里没了，在用在跑的还在',
      !registry['marvis-clean'] &&
        !registry['marvis-gone'] &&
        !registry['marvis-hidden'] &&
        registry['marvis-run'] &&
        registry['marvis-used'] &&
        registry['marvis-queued'] &&
        registry['marvis-fresh'] &&
        registry['marvis-pending'] &&
        !registry['marvis-live'] &&
        !registry['marvis-pending-old'] &&
        registry['marvis-ask'] &&
        !registry['marvis-ask-old'],
    );

    // 真删那次 run 已把可清的临时项送进假回收站；验证原位置没了、回收站在、豁免项还在。
    const inTrash = (name) => fs.readdirSync(cfg.trash).some((n) => n.startsWith(name));
    ok(
      '前缀命中的临时项送进回收站，豁免项原样留着',
      !fs.existsSync(path.join(fakeTmp, '派子代理-旧.json')) &&
        !fs.existsSync(path.join(fakeTmp, 'feng-旧.log')) &&
        inTrash('派子代理-旧.json') &&
        inTrash('feng-旧.log') &&
        fs.existsSync(path.join(fakeTmp, '派子代理-新鲜.json')) &&
        fs.existsSync(path.join(fakeTmp, '派子代理-活锁.lock')) &&
        fs.existsSync(path.join(fakeTmp, 'claude')) &&
        fs.existsSync(path.join(fakeTmp, 'feng-运行.dll')) &&
        fs.existsSync(path.join(fakeTmp, '调研页.html')) &&
        fs.existsSync(path.join(fakeTmp, 'ScreenShot_2026-11-22_测试.png')) &&
        fs.existsSync(path.join(fakeTmp, '别人家的东西.txt')),
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  if (fails.length) {
    console.error(`自测不过：${fails.join('；')}`);
    return 1;
  }
  console.log(
    '自测通过：36 项（状态、台账、Marvis 假界面、dry-run、删除与登记，临时目录的前缀/豁免/分批/回收站，回执简报编号与对话编号、简报未写时按运行信息兜底，等回答不满 24 小时才留、超时照删，6 小时内交回和 7 天内的会话照删、队列续用加 --force 也不删、待派 --resume 回执目录按简报编号保护、无时间证据留着、没登记的群聊不收）',
  );
  console.log('自测按前缀造项排名（留得最多在前）：' + selftestPrefixRank.join('，'));
  return 0;
}

module.exports = {
  run,
  register,
  collect,
  plan,
  selftest,
  scanTemp,
  tempSummary,
  allHandbackInfo,
  TEMP_CLEAN_CONFIG,
  ASK_HANDBACK_KEEP_MS,
};

function emitSummary(res, o, out) {
  if (!res.tempStat) return;
  const s = res.tempStat;
  out(
    `【临时目录清理汇总】删 ${s.deleted} 项 / ${humanSize(s.deletedBytes)}；留 ${s.kept} 项 / ${humanSize(s.keptBytes)}`,
  );
  if (Object.keys(s.byPrefix).length) {
    out(
      '  按前缀删：' +
        Object.entries(s.byPrefix)
          .sort((a, b) => b[1].count - a[1].count)
          .map(([p, v]) => `${p} ${v.count} 项/${humanSize(v.bytes)}`)
          .join('；'),
    );
  }
  if (Object.keys(s.byReason).length)
    out(
      '  留下原因：' +
        Object.entries(s.byReason)
          .map(([r, n]) => `${r} ${n} 项`)
          .join('；'),
    );
}

if (require.main === module)
  (async () => {
    let o;
    try {
      o = parseArgs(process.argv.slice(2));
    } catch (e) {
      console.error(e.message + '\n' + usage());
      process.exit(1);
    }
    if (o.selftest) process.exit(selftest());
    try {
      const cfg = cfgFromEnv();
      if (o.register !== '') {
        register(cfg, JSON.parse(o.register));
        return;
      }
      if (o.listResearch) {
        const scanned = scanTemp(cfg);
        for (const r of scanned.research)
          console.log(JSON.stringify({ 名称: r.name, 字节: r.bytes, 路径: r.path }));
        console.log(`共 ${scanned.research.length} 项调研网页副本/截图，均不在前缀名单里，未动。`);
        return;
      }
      const res = run(cfg, o, (line) => console.log(line));
      emitSummary(res, o, (line) => console.log(line));
    } catch (e) {
      console.error(`出错：${e.message}`);
      process.exit(1);
    }
  })();

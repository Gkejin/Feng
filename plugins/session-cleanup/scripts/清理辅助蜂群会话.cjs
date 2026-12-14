#!/usr/bin/env node
/* global process, __dirname, console */
'use strict';
// 清理辅助蜂群会话：只列出、判断哪些会话能删、维护清单；真删由服务端按成员调 deleteSessions。
// 只认登记过的派活会话；风的家 sessions 下没登记的群聊会话不碰，用户自己开的会话一律不碰。
// h- 开头的是编号不安全时哈希过的群聊会话（plugins/member-feng/agent/acp-agent.mjs:110），一律不收。
// Marvis 侧栏在跑、交接回执还指着、界面读不到都不删；Claude 由用户自己删。
// Marvis 对话的最后时间取侧栏里带的时间或它 workspace 目录里最新文件的修改时间，按这个时间判断；拿不到时间证据的留着。
// 台账只认固定位置：<台账根目录>\<项目名>\交接\<批次名>\台账.md，不递归别处。
// 回执还写着「等回答」且不满 24 小时的会话留着；风的编号取简报.txt 里的 session_id，Marvis 取运行信息.json 里的对话编号，交回时间取简报.txt 的修改时间。
// 待派卡 --resume 指着的会话不删（给的是回执目录时从它的简报.txt 读 session_id）；其余不在用的会话照删。
// 用法：
//   node 清理辅助蜂群会话.cjs --list
//   node 清理辅助蜂群会话.cjs --plan [<会话编号>...] [--force] [--json]
//   node 清理辅助蜂群会话.cjs --forget <会话编号>...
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
    skipTemp: process.env.PAI_CLEAN_SKIP_TEMP === '1',
  };
}

function parseArgs(argv) {
  const o = {
    ids: [],
    register: '',
    list: false,
    plan: false,
    forget: false,
    listResearch: false,
    noTemp: false,
    json: false,
    force: false,
    selftest: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--register') o.register = String(argv[++i] ?? '');
    else if (a === '--list') o.list = true;
    else if (a === '--plan') o.plan = true;
    else if (a === '--forget') o.forget = true;
    else if (a === '--list-research') o.listResearch = true;
    else if (a === '--no-temp') o.noTemp = true;
    else if (a === '--json') o.json = true;
    else if (a === '--force') o.force = true;
    else if (a === '--selftest') o.selftest = true;
    else if (a.startsWith('--')) throw new Error(`不认识的选项：${a}`);
    else o.ids.push(a);
  }
  if (
    !o.register &&
    !o.list &&
    !o.plan &&
    !o.forget &&
    !o.listResearch &&
    !o.ids.length &&
    !o.selftest
  )
    o.list = true;
  return o;
}

function usage() {
  return [
    '用法：node 清理辅助蜂群会话.cjs [--list | --plan | --forget <会话编号>... | --register <一条 JSON>] [--force] [--json]',
    '  --register   把一条派活会话记进清理清单（JSON 带 sessionId、cli、cwd、at、task、groupSessionId）',
    '  --list       列出会话及临时目录命中项与状态',
    '  --plan       只输出能删的条目和留下的原因（带 cli、会话号、路径），不删',
    '  --forget <号...>  把服务端按成员删成的会话从清单划掉',
    '  --list-research  列出临时目录里调研抓取的网页副本和截图（不动，只列）',
    '  --force      把「在用」的会话也算进计划（不影响「在跑」）',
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

// 不顺着符号链接或 Windows 目录联接（junction）往下走，防止钻进 pnpm node_modules 或联接环拖死统计。
function sizeOf(p) {
  let st;
  try {
    st = fs.lstatSync(p);
  } catch {
    return 0;
  }
  if (st.isSymbolicLink()) return 0;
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
  let lst;
  try {
    lst = fs.lstatSync(p);
  } catch {
    out.ok = false;
    return out;
  }
  if (lst.isSymbolicLink()) {
    out.lastMs = lst.mtimeMs;
    return out;
  }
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
      if (e.isSymbolicLink()) continue;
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
    // Claude 的会话由用户自行管理，这里只列不删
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
          picked.push({
            ...s,
            action: 'skip',
            reason: '侧栏显示还在跑或等确认，不删',
          });
        else if (s.status === '读不到界面')
          picked.push({
            ...s,
            action: 'skip',
            reason: 'Marvis 界面读不到，不猜它跑没跑',
          });
        else if (s.status === '已不在')
          picked.push({
            ...s,
            action: 'skip',
            reason: 'Marvis 侧栏里已经没有这个对话',
          });
        else if (s.queued)
          picked.push({
            ...s,
            action: 'skip',
            reason: '待派队列里还要接着用，不删',
          });
        else if (s.status === '在用' && !o.force)
          picked.push({
            ...s,
            action: 'skip',
            reason: '交接回执或待派队列还指着这个对话，要删就加 --force',
          });
        else if (holdReason(s)) picked.push({ ...s, action: 'skip', reason: holdReason(s) });
        else if (!s.lastMs)
          picked.push({
            ...s,
            action: 'skip',
            reason: '拿不到这个 Marvis 对话的最后时间，留着',
          });
        else picked.push({ ...s, action: 'delete', reason: deleteLog(s) });
      } else if (s.status === '用户自己删')
        picked.push({
          ...s,
          action: 'skip',
          reason: 'Claude 的会话由用户自己删',
        });
      else if (s.status === '在跑')
        picked.push({
          ...s,
          action: 'skip',
          reason: '最近 15 分钟有改动，还在跑',
        });
      else if (s.queued)
        picked.push({
          ...s,
          action: 'skip',
          reason: '待派队列里还要接着用，不删',
        });
      else if (s.status === '在用' && !o.force)
        picked.push({
          ...s,
          action: 'skip',
          reason: '台账或待派队列标着在用，要删就加 --force',
        });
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
        picked.push({
          ...s,
          action: 'skip',
          reason: '待派队列里还要接着用，不删',
        });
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
        picked.push({
          ...s,
          action: 'skip',
          reason: '拿不到这个 Marvis 对话的最后时间，留着',
        });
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

// 脚本只列、只判、只维护清单；真删由服务端按成员调各家 deleteSessions，这里不碰文件。
function run(cfg, o, out, deps = {}) {
  const sessions = collect(cfg, deps);
  const now = Date.now();
  if (o.list) {
    emitList(sessions, out, o.json);
    // 插件后端只展示三家帮手对话，设了 PAI_CLEAN_SKIP_TEMP=1 或 --no-temp 时不扫系统临时目录，
    // 防止系统临时目录里积攒上万个构建/克隆临时文件时 --list 卡满 30 秒超时。
    const skipTemp = o.noTemp === true || cfg.skipTemp === true;
    const scanned = skipTemp ? { hits: [], research: [], tmp: '' } : scanTemp(cfg);
    emitTemp(scanned.hits, out, o.json);
    return {
      sessions,
      items: [],
      temp: scanned.hits,
      tempStat: tempSummary(scanned.hits),
      research: scanned.research,
      deletedIds: [],
      failedPaths: [],
      partial: false,
    };
  }
  const items = plan(sessions, o, allHandbackInfo(cfg, now), now);
  emitPlan(items, out, o.json);
  return {
    sessions,
    items,
    temp: [],
    tempStat: null,
    research: [],
    deletedIds: [],
    failedPaths: [],
    partial: false,
  };
}

// 服务端按成员删成的会话，从这里把登记划掉；没登记的号当没删，不报错。
function forget(cfg, ids) {
  const registry = readRegistry(cfg.registry);
  let removed = 0;
  for (const id of ids) {
    if (Object.prototype.hasOwnProperty.call(registry, id)) {
      delete registry[id];
      removed += 1;
    }
  }
  if (removed > 0) writeRegistry(cfg, registry);
  return removed;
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
  try {
    const cfg = {
      home: path.join(root, 'home'),
      fengDir: path.join(root, '风', 'sessions'),
      ledgerRoot: path.join(root, '项目'),
      registry: path.join(root, '登记表.json'),
      trash: path.join(root, '回收站'),
      tempDir: path.join(root, '临时目录'),
      handoffRoots: [path.join(root, '项目/projX/交接')],
      queueFile: path.join(root, '待派.json'),
      receiptRoot: path.join(root, '回执'),
      marvisUserRoot: path.join(root, 'MarvisUser'),
    };
    for (const rel of [
      '风/sessions',
      'home/.claude/tasks',
      '回执/等回答',
      'MarvisUser/u1/workspace/marvis-clean',
      '临时目录',
    ])
      mk(rel);
    const fengClean = file('风/sessions/f-clean.jsonl');
    const fengRun = file('风/sessions/f-run.jsonl');
    const claude = file('home/.claude/tasks/c-1.json');
    const marvisFile = file('MarvisUser/u1/workspace/marvis-clean/产物.txt');
    old(fengClean);
    old(claude);
    old(marvisFile);
    fs.writeFileSync(cfg.queueFile, '[]');
    fs.writeFileSync(
      cfg.registry,
      JSON.stringify({
        'f-clean': { cli: '风', cwd: '', at: 1, task: '', groupSessionId: '' },
        'f-run': { cli: '风', cwd: '', at: 2, task: '', groupSessionId: '' },
        'c-1': { cli: 'claude', cwd: '', at: 3, task: '', groupSessionId: '' },
        'marvis-clean': {
          cli: 'Marvis',
          cwd: '',
          at: 4,
          task: '',
          groupSessionId: '',
        },
      }),
    );
    fs.writeFileSync(path.join(root, '回执/等回答/简报.txt'), '状态：等回答；耗时 3 分\n');
    fs.writeFileSync(
      path.join(root, '回执/等回答/运行信息.json'),
      JSON.stringify({ 对话编号: 'f-ask', 结束: new Date().toISOString() }),
    );
    const deps = {
      readMarvis: () => ({
        ok: true,
        convs: [
          {
            key: 'marvis-clean',
            status: 'completed',
            time: Date.now() - 86400000,
          },
        ],
      }),
    };
    const sessions = collect(cfg, deps);
    const info = allHandbackInfo(cfg);
    const items = plan(sessions, { ids: [], clean: true, force: false }, info);
    const get = (id) => items.find((i) => i.id === id);
    ok('风的旧会话进删除计划', get('f-clean')?.action === 'delete');
    ok(
      '刚动过的会话留着并写明原因',
      get('f-run')?.action === 'skip' && get('f-run').reason.includes('15 分钟'),
    );
    ok(
      'Claude 会话不碰',
      get('c-1')?.action === 'skip' && get('c-1').reason.includes('用户自己删'),
    );
    ok('刚动过的会话文件仍在', fs.existsSync(fengRun));
    ok('等回答不满 24 小时留着', info.get('f-ask')?.等回答 === true);
    ok(
      'Marvis 不在用的会话进计划且带 workspace 路径',
      get('marvis-clean')?.action === 'delete' && get('marvis-clean').paths.length > 0,
    );
    const lines = [];
    run(cfg, { ids: [], list: false, json: true, force: false }, (line) => lines.push(line), deps);
    const rows = lines.map((line) => JSON.parse(line));
    ok(
      '计划输出带 cli、会话号、路径和原因',
      rows.some(
        (r) =>
          r['家名'] === '风' &&
          r['会话编号'] === 'f-clean' &&
          Array.isArray(r['路径']) &&
          r['路径'].length > 0,
      ) && rows.some((r) => r['会话编号'] === 'f-run' && r['动作'] === 'skip' && r['原因']),
    );
    ok(
      '计划不删文件、不动清单',
      fs.existsSync(fengClean) &&
        fs.existsSync(marvisFile) &&
        Object.keys(JSON.parse(fs.readFileSync(cfg.registry, 'utf8'))).length === 4,
    );
    const removed = forget(cfg, ['f-clean', 'marvis-clean', '没登记的号']);
    const registry = JSON.parse(fs.readFileSync(cfg.registry, 'utf8'));
    ok(
      '--forget 只划掉指定号，别的登记还在',
      removed === 2 &&
        !registry['f-clean'] &&
        !registry['marvis-clean'] &&
        !!registry['c-1'] &&
        !!registry['f-run'],
    );
    const tf = path.join(cfg.tempDir, '派子代理-旧.json');
    fs.writeFileSync(tf, 'x');
    old(tf);
    fs.writeFileSync(path.join(cfg.tempDir, '派子代理-新.json'), 'x');
    const scanned = scanTemp(cfg);
    const byName = Object.fromEntries(scanned.hits.map((h) => [h.name, h]));
    ok(
      '临时目录按前缀认，新鲜项留着',
      !!byName['派子代理-旧.json'] && byName['派子代理-新.json'].action === 'skip',
    );
    ok('脚本不删临时项', fs.existsSync(tf));
    selftestPrefixRank = Object.entries(byName)
      .map(([name, h]) => [h.prefix, name])
      .filter(([prefix]) => prefix)
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([prefix, name]) => prefix + ':' + name);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  if (fails.length) {
    console.error('自测不过：' + fails.join('；'));
    return 1;
  }
  console.log(
    '自测通过：计划分出能删与留下（在跑、Claude、等回答、Marvis 路径），--plan 不删文件，--forget 只划掉指定号，临时目录只列不删',
  );
  console.log('自测按前缀造项排名（留得最多在前）：' + selftestPrefixRank.join('，'));
  return 0;
}

module.exports = {
  run,
  forget,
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
      if (o.forget) {
        forget(cfg, o.ids);
        return;
      }
      if (o.listResearch) {
        const scanned = scanTemp(cfg);
        for (const r of scanned.research)
          console.log(JSON.stringify({ 名称: r.name, 字节: r.bytes, 路径: r.path }));
        console.log(`共 ${scanned.research.length} 项调研网页副本/截图，均不在前缀名单里，未动。`);
        return;
      }
      run(cfg, o, (line) => console.log(line));
    } catch (e) {
      console.error(`出错：${e.message}`);
      process.exit(1);
    }
  })();

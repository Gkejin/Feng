import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

// 讲代码结构、模块、接口的文档由程序从代码生成，放在 docs/代码结构/；改了代码跑 `pnpm docs:gen` 重新生成。
// `pnpm lint` 里跑 `--check`：生成的和仓库里的不一样就报，文档不会悄悄过期。
// 做法照 cherry-studio 的文档索引生成器加 --check。没用 TypeDoc：插件的注释写在 .mjs 里、类型另放 .d.mts，
// 插件清单（提供、依赖、权限）也不在 TypeScript 里；仓库用的 TypeScript 6.0 它支不支持也没核实。
// 只用仓库已有的 TypeScript 解析器逐个文件读，不做类型检查，几百个文件一两秒跑完。

export const OUT_DIR = 'docs/代码结构';

const GENERATED_NOTE =
  '<!-- 本页由 scripts/gen-code-docs.mjs 从代码生成，别手改；改了代码跑 pnpm docs:gen。 -->';

/** 四类单元：每个子目录一个，有 package.json 或 docs/功能/ 里有它的功能文件才算。 */
const GROUPS = [
  { dir: 'apps', title: '应用', folder: '应用' },
  { dir: 'packages', title: '包', folder: '包' },
  { dir: 'plugins', title: '插件', folder: '插件' },
  { dir: 'tools', title: '工具', folder: '工具' },
];

/** 每个单元做了什么、怎么测、打算做什么的唯一出处；本页只照着它渲染，不另写一份。 */
export const FEATURE_DIR = 'docs/功能';

/** 目录入口页名：项目里只有仓库根叫 README，其余目录入口叫「索引」。 */
export const INDEX_PAGE = '索引.md';

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.mjs', '.js', '.cjs']);
/** 这些目录里不是给人读的源码：依赖、产物、测试、运行时数据、风执行器的会话和技能。 */
const SKIP_DIRS = new Set([
  'node_modules',
  // 「Magpie 智能体」插件按本机路径现写，不进仓库。
  'Magpie插件',
  'dist',
  '.cache',
  'coverage',
  '__tests__',
  'fixtures',
  'tests',
  'sessions',
  '运行数据',
  '技能',
  'vendor',
]);
const SKIP_FILE = /\.(test|spec)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$/u;

const KIND_LABELS = {
  function: '函数',
  const: '常量',
  class: '类',
  interface: '接口',
  type: '类型',
  enum: '枚举',
  default: '默认导出',
  reexport: '转出',
};

function posix(path) {
  return path.split(sep).join('/');
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

/** 中文标点、汉字、全角符号。 */
const CJK = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/u;

/** 断开的几行并成一行：中文接中文不加空格，其余照常空一格。 */
function joinLines(parts) {
  let text = '';
  for (const part of parts) {
    if (text === '') text = part;
    else if (CJK.test(text.at(-1) ?? '') && CJK.test(part[0] ?? '')) text += part;
    else text += ` ${part}`;
  }
  return text;
}

/** 表格单元格里不能有换行和竖线。 */
function cell(text) {
  return String(text).replace(/\s+/gu, ' ').replaceAll('|', '\\|').trim();
}

/** 去掉注释记号，按空行分段，取第一段并成一行。 */
export function commentSummary(raw) {
  const text = raw
    .replace(/^\/\*\*?/u, '')
    .replace(/\*\/$/u, '')
    .split(/\r?\n/u)
    .map((line) =>
      line
        .replace(/^\s*\/\/\s?/u, '')
        .replace(/^\s*\*\s?/u, '')
        .trimEnd(),
    );
  const paragraph = [];
  for (const line of text) {
    if (line.trim() === '') {
      if (paragraph.length > 0) break;
      continue;
    }
    if (/^\s*@/u.test(line)) break;
    paragraph.push(line.trim());
  }
  return joinLines(paragraph).trim();
}

/** 一串注释区间里，挨着的单行注释并成一块。 */
function commentBlocks(text, ranges) {
  const blocks = [];
  for (const range of ranges) {
    const last = blocks.at(-1);
    const between = last === undefined ? '' : text.slice(last.end, range.pos);
    if (
      last !== undefined &&
      last.kind === ts.SyntaxKind.SingleLineCommentTrivia &&
      range.kind === ts.SyntaxKind.SingleLineCommentTrivia &&
      !/\n\s*\n/u.test(between)
    ) {
      last.end = range.end;
      continue;
    }
    blocks.push({ pos: range.pos, end: range.end, kind: range.kind });
  }
  return blocks;
}

/**
 * 文件开头那段说明：import 前后第一块后面空了一行的注释（贴着声明的是那个声明的说明，不算）。
 */
function fileSummary(source) {
  const text = source.getFullText();
  const statements = source.statements;
  const firstCode = statements.find((statement) => !ts.isImportDeclaration(statement));
  const positions = [0];
  if (firstCode !== undefined && firstCode.pos !== 0) positions.push(firstCode.pos);
  for (const position of positions) {
    const ranges = ts.getLeadingCommentRanges(text, position) ?? [];
    for (const block of commentBlocks(text, ranges)) {
      const next = text.slice(block.end).match(/^[ \t]*\r?\n([ \t]*\r?\n)?/u);
      const detached = next?.[1] !== undefined || text.slice(block.end).trim() === '';
      if (!detached) continue;
      const raw = text.slice(block.pos, block.end);
      if (raw.startsWith('#!') || /eslint-disable|@ts-|prettier-ignore/u.test(raw)) continue;
      const summary = commentSummary(raw);
      if (summary !== '') return summary;
    }
  }
  return '';
}

function jsDocSummary(node) {
  const docs = ts.getJSDocCommentsAndTags(node).filter((item) => ts.isJSDoc(item));
  const last = docs.at(-1);
  if (last === undefined) return '';
  const comment = ts.getTextOfJSDocComment(last.comment) ?? '';
  return commentSummary(comment);
}

function isExported(node) {
  return (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export) !== 0;
}

function isDefault(node) {
  return (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Default) !== 0;
}

function params(node) {
  return node.parameters
    .map((param) => (ts.isIdentifier(param.name) ? param.name.text : '{…}'))
    .join(', ');
}

/** 一个文件导出了什么：名字、种类、源码行号、一句说明；函数带上参数名。 */
export function exportsOf(source) {
  const items = [];
  const lineOf = (node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  for (const statement of source.statements) {
    if (ts.isExportDeclaration(statement)) {
      const from = statement.moduleSpecifier?.getText(source).replace(/^['"]|['"]$/gu, '') ?? '';
      const names =
        statement.exportClause !== undefined && ts.isNamedExports(statement.exportClause)
          ? statement.exportClause.elements.map((element) => element.name.text)
          : ['*'];
      if (from !== '') {
        items.push({
          name: names.join('、'),
          kind: 'reexport',
          line: lineOf(statement),
          doc: `从 ${from}`,
        });
      }
      continue;
    }
    if (ts.isExportAssignment(statement)) {
      items.push({
        name: 'default',
        kind: 'default',
        line: lineOf(statement),
        doc: jsDocSummary(statement),
      });
      continue;
    }
    if (!isExported(statement)) continue;
    const doc = jsDocSummary(statement);
    if (ts.isFunctionDeclaration(statement)) {
      const name = isDefault(statement) ? 'default' : (statement.name?.text ?? 'default');
      items.push({
        name: `${name}(${params(statement)})`,
        kind: 'function',
        line: lineOf(statement),
        doc,
      });
    } else if (ts.isClassDeclaration(statement)) {
      items.push({
        name: statement.name?.text ?? 'default',
        kind: 'class',
        line: lineOf(statement),
        doc,
      });
    } else if (ts.isInterfaceDeclaration(statement)) {
      items.push({ name: statement.name.text, kind: 'interface', line: lineOf(statement), doc });
    } else if (ts.isTypeAliasDeclaration(statement)) {
      items.push({ name: statement.name.text, kind: 'type', line: lineOf(statement), doc });
    } else if (ts.isEnumDeclaration(statement)) {
      items.push({ name: statement.name.text, kind: 'enum', line: lineOf(statement), doc });
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name)) continue;
        const init = declaration.initializer;
        const callable =
          init !== undefined && (ts.isArrowFunction(init) || ts.isFunctionExpression(init));
        items.push({
          name: callable ? `${declaration.name.text}(${params(init)})` : declaration.name.text,
          kind: callable ? 'function' : 'const',
          line: lineOf(declaration),
          doc,
        });
      }
    }
  }
  return items;
}

function scriptKind(file) {
  const ext = extname(file);
  if (ext === '.tsx') return ts.ScriptKind.TSX;
  if (ext === '.ts' || ext === '.mts') return ts.ScriptKind.TS;
  return ts.ScriptKind.JS;
}

export function describeSource(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
  return { summary: fileSummary(source), exports: exportsOf(source) };
}

function sourceFiles(dir) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.')) {
        found.push(...sourceFiles(join(dir, entry.name)));
      }
    } else if (SOURCE_EXTENSIONS.has(extname(entry.name)) && !SKIP_FILE.test(entry.name)) {
      found.push(join(dir, entry.name));
    }
  }
  return found;
}

/** `packages/contracts/src` 里导出的字符串常量：常量名 → 字面值（事件名）。 */
function contractEventNames(repoRoot) {
  const names = new Map();
  const dir = join(repoRoot, 'packages/contracts/src');
  if (!existsSync(dir)) return names;
  for (const file of sourceFiles(dir)) {
    const text = readFileSync(file, 'utf8');
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
    for (const statement of source.statements) {
      if (!ts.isVariableStatement(statement) || !isExported(statement)) continue;
      for (const declaration of statement.declarationList.declarations) {
        const init = declaration.initializer;
        if (!ts.isIdentifier(declaration.name)) continue;
        if (init !== undefined && ts.isStringLiteralLike(init)) {
          names.set(declaration.name.text, init.text);
        }
      }
    }
  }
  return names;
}

/** 同一文件里 `const X = '事件名'`：插件多半在本文件把事件名写成常量。 */
function localStringConsts(source) {
  const names = new Map();
  const walk = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const init = node.initializer;
      if (init !== undefined && ts.isStringLiteralLike(init)) names.set(node.name.text, init.text);
    }
    ts.forEachChild(node, walk);
  };
  walk(source);
  return names;
}

/** 一行上面紧挨着的注释，取第一句；没有注释返回空串。 */
function commentAbove(lines, index) {
  const picked = [];
  let at = index - 1;
  const last = (lines[at] ?? '').trim();
  if (!last.startsWith('//') && last.endsWith('*/')) {
    while (at >= 0) {
      const line = lines[at].trim();
      picked.unshift(line);
      if (line.startsWith('/*')) break;
      at -= 1;
    }
  } else {
    while (at >= 0 && lines[at].trim().startsWith('//')) {
      picked.unshift(lines[at].trim());
      at -= 1;
    }
  }
  return firstSentence(commentSummary(picked.join('\n')));
}

/**
 * 一份文件里 ctx.emit / ctx.on 的第一个参数：事件名（常量换成字面值）、行号、
 * 那一行上面紧挨着的注释第一句。
 */
export function eventRefs(file, text, contractNames = new Map()) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
  const locals = localStringConsts(source);
  const lines = text.split(/\r?\n/u);
  const refs = [];
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text;
      const arg = node.arguments[0];
      if (
        (method === 'emit' || method === 'on') &&
        node.expression.expression.getText(source) === 'ctx' &&
        arg !== undefined &&
        (ts.isStringLiteralLike(arg) || ts.isIdentifier(arg))
      ) {
        const literal = ts.isStringLiteralLike(arg);
        const written = arg.getText(source);
        const start = node.getStart(source);
        const line = source.getLineAndCharacterOfPosition(start).line;
        refs.push({
          kind: method,
          name: literal ? arg.text : (locals.get(written) ?? contractNames.get(written) ?? written),
          line: line + 1,
          doc: commentAbove(lines, line),
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return refs;
}

/** 插件的事件写在这两种文件里：server/ 下的源码、插件根目录的 .mjs。 */
function eventFile(path) {
  return path.startsWith('server/') || (!path.includes('/') && path.endsWith('.mjs'));
}

/** 同一个事件发或订很多次：只列第一次出现的那一行。 */
function uniqueEvents(refs) {
  const seen = new Set();
  return refs.filter((ref) => {
    const key = `${ref.kind}:${ref.name}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function firstSentence(text) {
  const match = text.match(/^.*?[。！？]/u);
  return (match?.[0] ?? text).trim();
}

/** 行首代码围栏：``` 或 ~~~，返回标记和长度；不在围栏里返回 null。 */
function fenceRun(line) {
  const match = line.match(/^\s{0,3}(`{3,}|~{3,})/u);
  return match === null ? null : { char: match[1][0], len: match[1].length };
}

/** 去掉一行里的 HTML 注释；跨行注释用 open 传给下一行，返回去掉注释后的可见文字。 */
function stripComments(line, open) {
  let text = '';
  let rest = line;
  let inComment = open;
  for (;;) {
    if (inComment) {
      const end = rest.indexOf('-->');
      if (end === -1) return { text, open: true };
      rest = rest.slice(end + 3);
      inComment = false;
      continue;
    }
    const start = rest.indexOf('<!--');
    if (start === -1) return { text: text + rest, open: false };
    text += rest.slice(0, start);
    rest = rest.slice(start + 4);
    inComment = true;
  }
}

/**
 * 取 README 的「## 标题」小节正文，给代码结构总览和 README 检查共用。
 * 围栏里的伪标题既不能当小节开头，也不能截断小节；HTML 注释不算可见正文，
 * 所以只有注释的小节等于没内容。
 */
export function readmeSectionText(text, title) {
  const heading = `## ${title}`;
  const lines = [];
  let fence = null;
  let commentOpen = false;
  for (const raw of text.split(/\r?\n/u)) {
    if (fence !== null) {
      lines.push({ text: raw, heading: false });
      const run = fenceRun(raw);
      if (run !== null && run.char === fence.char && run.len >= fence.len) fence = null;
      continue;
    }
    const stripped = stripComments(raw, commentOpen);
    commentOpen = stripped.open;
    const run = commentOpen ? null : fenceRun(stripped.text);
    lines.push({
      text: stripped.text,
      heading: run === null && /^##\s/u.test(stripped.text.trim()),
    });
    if (run !== null) fence = run;
  }
  const start = lines.findIndex((line) => line.heading && line.text.trim() === heading);
  if (start === -1) return '';
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (lines[index].heading) {
      end = index;
      break;
    }
  }
  return lines
    .slice(start + 1, end)
    .map((line) => line.text)
    .join('\n')
    .trim();
}

/** 扫一个单元：清单、说明、每个源码文件的开头说明和导出。 */
function readUnit(repoRoot, group, name, contractNames) {
  const root = join(repoRoot, group.dir, name);
  const feature = readJson(join(repoRoot, FEATURE_DIR, `${name}.json`));
  const pkg = readJson(join(root, 'package.json')) ?? (feature === null ? null : {});
  if (pkg === null) return null;
  const found = sourceFiles(root)
    .map((file) => ({ file, path: posix(relative(root, file)) }))
    .sort((a, b) => a.path.localeCompare(b.path, 'en'));
  const files = [];
  const events = [];
  for (const { file, path } of found) {
    const text = readFileSync(file, 'utf8');
    files.push({ path, ...describeSource(file, text) });
    if (group.dir === 'plugins' && eventFile(path)) {
      for (const ref of eventRefs(path, text, contractNames)) events.push({ ...ref, file: path });
    }
  }
  const manifest = pkg.fengApp ?? null;
  const description =
    (typeof pkg.description === 'string' ? pkg.description : '') ||
    firstSentence(typeof feature?.是什么 === 'string' ? feature.是什么 : '') ||
    (typeof manifest?.title === 'string' ? manifest.title : '');
  return {
    group,
    name,
    title: typeof manifest?.id === 'string' ? manifest.id : name,
    packageName: typeof pkg.name === 'string' ? pkg.name : name,
    location: `${group.dir}/${name}`,
    feature,
    description,
    manifest,
    files,
    events: uniqueEvents(events),
  };
}

export function readUnits(repoRoot) {
  const units = [];
  const contractNames = contractEventNames(repoRoot);
  for (const group of GROUPS) {
    const dir = join(repoRoot, group.dir);
    if (!existsSync(dir)) continue;
    const names = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, 'en'));
    for (const name of names) {
      const unit = readUnit(repoRoot, group, name, contractNames);
      if (unit !== null) units.push(unit);
    }
  }
  return units;
}

function list(value) {
  if (!Array.isArray(value) || value.length === 0) return '无';
  return value
    .map((item) =>
      typeof item === 'string' ? `\`${item}\`` : `\`${cell(item?.id ?? JSON.stringify(item))}\``,
    )
    .join('、');
}

function pageName(unit) {
  return `${unit.name}.md`;
}

/** 事件一节里的一组：事件名、文件:行，有紧挨着的注释就带上第一句。 */
function eventItems(unit, kind) {
  const refs = unit.events.filter((ref) => ref.kind === kind);
  if (refs.length === 0) return ['无。', ''];
  const lines = [];
  for (const ref of refs) {
    const where = `\`${cell(ref.file)}:${ref.line}\``;
    const name = `\`${cell(ref.name)}\``;
    lines.push(
      ref.doc === '' ? `- ${name}（${where}）` : `- ${name}（${where}）：${cell(ref.doc)}`,
    );
  }
  lines.push('');
  return lines;
}

/** 照 docs/功能/<单元>.json 渲染：是什么、功能（入口、端到端、手测）、要点、计划、详见。 */
function featureSection(unit) {
  const feature = unit.feature;
  const source = `../../功能/${unit.name}.json`;
  if (feature === null || typeof feature !== 'object') return [];
  const lines = [];
  if (typeof feature.是什么 === 'string' && feature.是什么 !== '') lines.push(feature.是什么, '');
  const items = Array.isArray(feature.功能) ? feature.功能 : [];
  lines.push('## 功能', '', `出处：[docs/功能/${unit.name}.json](${source})。`, '');
  if (items.length === 0) lines.push('还没登记功能。', '');
  else {
    lines.push('| 功能 | 入口 | 端到端 | 手测 |', '| --- | --- | --- | --- |');
    for (const item of items) {
      const specs = Array.isArray(item.端到端) ? item.端到端 : [];
      const manual = Array.isArray(item.手测) ? item.手测 : [];
      lines.push(
        `| ${cell(item.功能 ?? '')} | ${cell(item.入口 ?? '')} | ${specs.length === 0 ? '无' : specs.map((s) => `\`${cell(s)}\``).join('、')} | ${manual.length === 0 ? '无' : manual.map((s) => cell(s)).join('、')} |`,
      );
    }
    lines.push('');
  }
  const points = Array.isArray(feature.要点) ? feature.要点 : [];
  if (points.length > 0) lines.push('## 要点', '', ...points.map((point) => `- ${point}`), '');
  const plan = Array.isArray(feature.计划) ? feature.计划 : [];
  lines.push(
    '## 计划开发',
    '',
    ...(plan.length === 0 ? ['暂无。'] : plan.map((item) => `- ${item}`)),
    '',
  );
  if (typeof feature.详见 === 'string') {
    lines.push(`用法与结构详见 [${feature.详见}](../../../${feature.详见})。`, '');
  }
  return lines;
}

function unitPage(unit) {
  const lines = [`# ${unit.title}`, '', GENERATED_NOTE, ''];
  lines.push(`位置：\`${unit.location}\`（包名 \`${unit.packageName}\`）`, '');
  // 有功能文件的「是什么」就只印它：一句话简介本来就取自它的第一句。
  const intro = typeof unit.feature?.是什么 === 'string' ? unit.feature.是什么 : '';
  if (intro === '' && unit.description !== '') lines.push(unit.description, '');
  lines.push(...featureSection(unit));
  if (unit.manifest !== null) {
    const manifest = unit.manifest;
    lines.push(
      '## 插件清单',
      '',
      '| 项 | 值 |',
      '| --- | --- |',
      `| 名称 | ${cell(manifest.title ?? '')} |`,
      `| 后端入口 | ${manifest.server ? `\`${manifest.server}\`` : '无'} |`,
      `| 前端入口 | ${manifest.client ? `\`${manifest.client}\`` : '无'} |`,
      `| 提供的服务 | ${list(manifest.provides)} |`,
      `| 要用的服务 | ${list(manifest.requires)} |`,
      `| 权限 | ${list(manifest.permissions)} |`,
      `| 插槽 | ${list(manifest.slots)} |`,
      `| 派活命令 | ${list(manifest.dispatchCommands)} |`,
      '',
    );
  }
  if (unit.group.dir === 'plugins') {
    lines.push('## 事件', '');
    lines.push('发出的事件（`ctx.emit`）：', '', ...eventItems(unit, 'emit'));
    lines.push('订阅的事件（`ctx.on`）：', '', ...eventItems(unit, 'on'));
  }
  lines.push('## 文件', '');
  if (unit.files.length === 0) lines.push('没有源码文件。', '');
  for (const file of unit.files) {
    lines.push(`### \`${file.path}\``, '');
    if (file.summary !== '') lines.push(file.summary, '');
    if (file.exports.length > 0) {
      lines.push('| 导出 | 种类 | 行号 | 说明 |', '| --- | --- | --- | --- |');
      for (const item of file.exports) {
        lines.push(
          `| \`${cell(item.name)}\` | ${KIND_LABELS[item.kind]} | ${item.line} | ${cell(item.doc)} |`,
        );
      }
      lines.push('');
    }
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

function overviewPage(units) {
  const lines = [
    '# 代码结构',
    '',
    GENERATED_NOTE,
    '',
    '风是 Electron 桌面应用：主进程（壳）拉起基座，基座按插件清单装插件，插件之间只经服务和事件往来；界面是 React，插件的界面在里面占位。下面按应用、包、插件列出每一块做什么，点进去看每个文件的说明和导出。',
    '',
  ];
  lines.push(
    '产品总览（已实现、计划开发）在仓库根 [README](../../README.md)；每个单元的功能、要点和计划在 [docs/功能/](../功能/)，下面各单元页照着渲染。',
    '',
  );
  for (const group of GROUPS) {
    const members = units.filter((unit) => unit.group === group);
    if (members.length === 0) continue;
    lines.push(`## ${group.title}`, '');
    if (group.dir === 'plugins') {
      lines.push('| 插件 | 做什么 | 提供的服务 | 要用的服务 |', '| --- | --- | --- | --- |');
      for (const unit of members) {
        lines.push(
          `| [${unit.title}](${group.folder}/${pageName(unit)}) | ${cell(unit.description)} | ${list(unit.manifest?.provides)} | ${list(unit.manifest?.requires)} |`,
        );
      }
    } else {
      lines.push('| 名称 | 位置 | 做什么 |', '| --- | --- | --- |');
      for (const unit of members) {
        lines.push(
          `| [${unit.title}](${group.folder}/${pageName(unit)}) | \`${unit.location}\` | ${cell(unit.description)} |`,
        );
      }
    }
    lines.push('');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

/** 要生成的全部页面：相对 docs/代码结构/ 的路径 → 正文。 */
export function renderDocs(repoRoot) {
  const units = readUnits(repoRoot);
  const pages = new Map([[INDEX_PAGE, overviewPage(units)]]);
  for (const unit of units) pages.set(`${unit.group.folder}/${pageName(unit)}`, unitPage(unit));
  return pages;
}

function existingPages(outRoot) {
  if (!existsSync(outRoot)) return [];
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else found.push(posix(relative(outRoot, path)));
    }
  };
  walk(outRoot);
  return found;
}

/** 生成的和仓库里的哪些对不上：缺的、内容不同的、多出来的。 */
export function staleDocs(repoRoot) {
  const outRoot = join(repoRoot, OUT_DIR);
  const pages = renderDocs(repoRoot);
  const stale = [];
  for (const [path, text] of pages) {
    const file = join(outRoot, path);
    if (!existsSync(file)) stale.push(`缺 ${path}`);
    else if (readFileSync(file, 'utf8').replace(/\r\n/gu, '\n') !== text)
      stale.push(`过期 ${path}`);
  }
  for (const path of existingPages(outRoot)) {
    if (!pages.has(path)) stale.push(`多出 ${path}`);
  }
  return stale;
}

/** 单元页路径（相对 docs/代码结构/）→ 管它的源码目录和功能文件；索引页不在这里。 */
function pageOwners(path) {
  const [folder, file] = path.split('/');
  const group = GROUPS.find((item) => item.folder === folder);
  if (group === undefined || file === undefined || !file.endsWith('.md')) return null;
  const name = file.slice(0, -3);
  return { dir: `${group.dir}/${name}/`, feature: `${FEATURE_DIR}/${name}.json` };
}

/**
 * 这次暂存的文件管得着这一页吗：改了它单元里的文件、它的功能文件或这页本身。索引页列的是各单元的
 * 名称和说明，改了单元的 package.json、功能文件或索引页本身才算。
 */
export function pageTouchedBy(path, files) {
  const page = `${OUT_DIR}/${path}`;
  if (files.includes(page)) return true;
  if (path === INDEX_PAGE) {
    return files.some(
      (file) =>
        (file.startsWith(`${FEATURE_DIR}/`) && file.endsWith('.json')) ||
        GROUPS.some((group) => new RegExp(`^${group.dir}/[^/]+/package\\.json$`, 'u').test(file)),
    );
  }
  const owners = pageOwners(path);
  if (owners === null) return false;
  return files.some((file) => file.startsWith(owners.dir) || file === owners.feature);
}

/** 暂存区里的这一页（没进暂存区返回 null）；换行统一成 \n。 */
function stagedPage(repoRoot, path) {
  try {
    return execFileSync('git', ['show', `:${OUT_DIR}/${path}`], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).replace(/\r\n/gu, '\n');
  } catch {
    return null;
  }
}

/**
 * 提交钩子用：按这次暂存的文件查。和这次改动有关的页拿暂存区里的版本比（重新生成了却没一起暂存也挡），
 * 对不上就算 blocking；和这次无关的页只是工作区里别人的改动还没生成，列进 others 只提醒、不挡。
 */
export function staleDocsForStaged(repoRoot, files) {
  const pages = renderDocs(repoRoot);
  const outRoot = join(repoRoot, OUT_DIR);
  const blocking = [];
  const others = [];
  for (const [path, text] of pages) {
    if (pageTouchedBy(path, files)) {
      const staged = stagedPage(repoRoot, path);
      if (staged === null) blocking.push(`缺 ${path}（生成了也要一起暂存）`);
      else if (staged !== text) blocking.push(`过期 ${path}（暂存区里的这页和代码对不上）`);
    } else if (!existsSync(join(outRoot, path))) others.push(`缺 ${path}`);
    else if (readFileSync(join(outRoot, path), 'utf8').replace(/\r\n/gu, '\n') !== text)
      others.push(`过期 ${path}`);
  }
  for (const path of existingPages(outRoot)) {
    if (pages.has(path)) continue;
    (pageTouchedBy(path, files) ? blocking : others).push(`多出 ${path}`);
  }
  return { blocking, others };
}

export function writeDocs(repoRoot) {
  const outRoot = join(repoRoot, OUT_DIR);
  const pages = renderDocs(repoRoot);
  // 删掉对不上任何单元的旧页：单元改名或删了，旧页跟着走。
  for (const path of existingPages(outRoot)) {
    if (!pages.has(path)) rmSync(join(outRoot, path));
  }
  for (const [path, text] of pages) {
    const file = join(outRoot, path);
    mkdirSync(dirname(file), { recursive: true });
    if (!existsSync(file) || readFileSync(file, 'utf8') !== text) writeFileSync(file, text);
  }
  return pages.size;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
  const stagedAt = process.argv.indexOf('--staged');
  if (stagedAt >= 0) {
    // 提交钩子：lint-staged 传进来的是绝对路径，换成相对仓库根、正斜杠。
    const files = process.argv.slice(stagedAt + 1).map((file) => posix(relative(repoRoot, file)));
    const { blocking, others } = staleDocsForStaged(repoRoot, files);
    if (others.length > 0) {
      console.warn(
        `提醒：这几页和工作区代码对不上，但不是这次改的（别人还没生成），本次不挡：\n${others.join('\n')}`,
      );
    }
    if (blocking.length > 0) {
      console.error(blocking.join('\n'));
      console.error(
        `代码结构文档和这次改的代码对不上 ${blocking.length} 处：跑 npx pnpm docs:gen，把改动的页一起暂存再提交`,
      );
      process.exit(1);
    }
  } else if (process.argv.includes('--check')) {
    const stale = staleDocs(repoRoot);
    if (stale.length > 0) {
      console.error(stale.join('\n'));
      console.error(`代码结构文档和代码对不上 ${stale.length} 处：跑 pnpm docs:gen 重新生成再提交`);
      process.exit(1);
    }
  } else {
    console.log(`代码结构文档：生成 ${writeDocs(repoRoot)} 页，在 ${OUT_DIR}/`);
  }
}

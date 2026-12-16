import { basename, dirname, join } from 'node:path';
import {
  CORE_MEMORY_FILE_NAME,
  DATA_REPO_GITIGNORE,
  CORE_MEMORY_PATHS,
  MEMORY_MCP_DIR_NAME,
  MEMORY_PROJECTS_DIR_NAME,
  MEMORY_RULES_DIR_NAME,
  MEMORY_SKILLS_DIR_NAME,
} from '@feng/contracts';

/**
 * 每个用户一份自己的 Ai-Memory。「我的」里本来就有东西，第一次打开直接接上；不存在或是空的，
 * 先问用户：选一个自己已有的记忆文件夹，或用这份空白模板在「我的」生成一份。
 * 模板里只有骨架和说明，不含任何人的私人内容；生成以后程序不再往「我的」里写。
 */

export const MEMORY_HOME_DIR_NAME = '我的';

const README = `# 我的

这是你自己的 Ai-Memory：你电脑上的各家 AI（Claude Code、Codex 这些）共用的长期记忆，全是普通的 Markdown 文件，用记事本也能改。

- [记忆/通用记忆.md](记忆/通用记忆.md)：每次开工前都要读的那份核心记忆，是这一格的入口。写你是谁、怎么跟你说话、哪些事绝对不能做；只在某类事情上才用到的细则也放这一格，一个文件一类。
- [经验](经验/索引.md)：踩过的坑、试出来的做法，下次照着做。
- [技能](技能/索引.md)：固定的做事流程。
- [项目](项目/索引.md)：每个项目一个文件夹，放方案和查过的资料。
- [MCP](MCP/索引.md)：你自己接入的 MCP 服务器，一个一份 \`.json\`。

在风的「记忆管理」里能勾选哪些 AI 同步这份记忆。想在别的电脑上也用，自己建一个私有的 Git 仓库，在风的设置里填上地址。
`;

const CORE = `# 通用记忆

这一份是核心记忆，放在 \`记忆/\` 里，是这一格的入口；各家 AI 每次开工前读的都是它。只写换个对话也一直成立的事；别的细则也放进 \`记忆/\`，一个文件一类，比如写代码的规矩、做设计的规矩，这份里写清什么时候来读哪份。坑和做法放进 \`经验/\`，项目资料放进 \`项目/\`。

## 关于我

（你是做什么的、希望 AI 怎么配合你。）

## 说话和写东西

（用什么语言、写多长、先说结论还是先说过程。）

## 红线

（做错了收不回来的事：花钱、删文件、对外发消息之前要先问你的，写在这里。）

## 记忆怎么记

- 我说「记住」「以后都这样」的事，写进这份或 \`记忆/\` 里对应的文件，写清原话和日期。
- 新的做法和踩过的坑写进 \`经验/\`；只在一个项目里成立的写进 \`项目/<项目名>/\`。
- 同一件事只写一处，别处链过去；旧说法被推翻了，当场改掉旧的，不叠着写。
`;

const MCP_NOTE = `# MCP

你自己接入的 MCP 服务器放这里：一个服务器一份 \`.json\`，文件名写它是干什么的，比如 \`网页搜索.json\`。MCP 是让 AI 用上外部工具和资料的统一插头；风派活起风这个成员时，会把这里打开着的服务器一起接给它。

连网上的服务器：

\`\`\`json
{
  "name": "web-search",
  "说明": "联网搜索",
  "url": "https://example.com/mcp",
  "enabled": true
}
\`\`\`

在本机起一个程序的，把 \`url\` 换成 \`command\` 和 \`args\`：

\`\`\`json
{
  "name": "my-tool",
  "说明": "读本机的表格",
  "command": "npx",
  "args": ["-y", "some-mcp-server"],
  "enabled": true
}
\`\`\`

密钥、令牌不写进这里：这个文件夹跟着你的记忆进 Git 历史，写进来就可能随提交流出去。要密钥的服务器，密钥放在那个程序自己的设置或环境变量里。
`;

const FOLDER_NOTES: Readonly<Record<string, string>> = {
  经验: '# 经验\n\n踩过的坑和试出来的做法：碰到什么情况、照着做哪几步、最后一次确认有效是哪天。\n',
  [MEMORY_SKILLS_DIR_NAME]:
    '# 技能\n\n固定的做事流程，一个流程一个文件夹，里面放说明和要用到的脚本。\n',
  [MEMORY_PROJECTS_DIR_NAME]:
    '# 项目\n\n每个项目一个文件夹，放方案（为什么这么定、要做成什么样）和查过的资料（出处和日期）。\n',
  [MEMORY_MCP_DIR_NAME]: MCP_NOTE,
};

const GITIGNORE = `# 凭据不进历史记录
.env
.env.*
*.pem
*.key
.token
credentials*.json
`;

/** 模板里的全部文件：相对「我的」的路径 → 内容。 */
export const MEMORY_TEMPLATE_FILES: Readonly<Record<string, string>> = {
  'README.md': README,
  [`${MEMORY_RULES_DIR_NAME}/${CORE_MEMORY_FILE_NAME}`]: CORE,
  '.gitignore': GITIGNORE,
  ...Object.fromEntries(
    Object.entries(FOLDER_NOTES).map(([folder, text]) => [`${folder}/索引.md`, text]),
  ),
};

export interface MemoryTemplateDeps {
  /** 读目录；不存在要抛错或返回 null。 */
  readdir(path: string): Promise<readonly string[] | null>;
  mkdir(path: string): Promise<void>;
  writeFile(path: string, text: string): Promise<void>;
  /** 在目录里跑一条 git 命令，返回退出码；没装 git 时返回 null。 */
  git(cwd: string, args: readonly string[]): Promise<number | null>;
}

export type MemoryTemplateResult =
  /** existing：里面本来就有用户自己的东西；false 是没生成成（出错）。 */
  | { readonly created: false; readonly existing: boolean }
  | { readonly created: true; readonly history: 'started' | 'no-git' | 'failed' };

/** 和记忆远程同步同一个身份：不读用户全局 Git 配置，也不弹签名框。 */
const GIT_IDENTITY = [
  '-c',
  'user.name=风',
  '-c',
  'user.email=feng@localhost',
  '-c',
  'commit.gpgsign=false',
];

/**
 * 「我的」里已经有东西就一个字都不动；不存在或是空的才生成，再试着建历史记录。
 * 历史记录建在「数据」这一层（走查 104）：一个仓库同时装「我的」和「设置」，根上的 .gitignore
 * 把缓存、运行、密钥、数据库临时文件、旧备份挡在外面。这里第一次提交只放 .gitignore 和「我的」；
 * 「设置」等记忆插件第一次上传时，先把数据库日志并回库文件再提交。数据这一层已经是仓库的（比如用户自己
 * 克隆来的数据仓库），只把新生成的「我的」提交进去，不碰别的改动。
 */
export async function ensureMemoryHome(
  dir: string,
  deps: MemoryTemplateDeps,
): Promise<MemoryTemplateResult> {
  const entries = await deps.readdir(dir).catch(() => null);
  if (entries !== null && entries.length > 0) return { created: false, existing: true };
  await deps.mkdir(dir);
  for (const [relative, text] of Object.entries(MEMORY_TEMPLATE_FILES)) {
    const parts = relative.split('/');
    if (parts.length > 1) await deps.mkdir(join(dir, ...parts.slice(0, -1)));
    await deps.writeFile(join(dir, ...parts), text);
  }
  const root = dirname(dir);
  const home = basename(dir);
  const rootEntries = (await deps.readdir(root).catch(() => null)) ?? [];
  const hasRepo = rootEntries.includes('.git');
  if (!hasRepo) {
    const init = await deps.git(root, ['init', '-q', '-b', 'main']).catch(() => null);
    if (init === null) return { created: true, history: 'no-git' };
    if (init !== 0) return { created: true, history: 'failed' };
  }
  const paths = [home];
  if (!rootEntries.includes('.gitignore')) {
    await deps.writeFile(join(root, '.gitignore'), DATA_REPO_GITIGNORE);
    paths.unshift('.gitignore');
  } else if (!hasRepo) {
    paths.unshift('.gitignore');
  }
  const add = await deps.git(root, ['add', '-A', '--', ...paths]).catch(() => 1);
  const commit =
    add === 0
      ? await deps
          .git(root, [...GIT_IDENTITY, 'commit', '-q', '-m', '开始记', '--', ...paths])
          .catch(() => 1)
      : 1;
  return { created: true, history: commit === 0 ? 'started' : 'failed' };
}

function isEmptySetting(value: unknown): boolean {
  return value === undefined || value === '';
}

/** 「我的」现在的样子：existing 里面有用户自己的东西，empty 不存在或是空的。 */
export type MemoryHomeProbe = 'existing' | 'empty';

export async function probeMemoryHome(
  dir: string,
  readdir: (path: string) => Promise<readonly string[] | null>,
): Promise<MemoryHomeProbe> {
  const entries = await readdir(dir).catch(() => null);
  return entries !== null && entries.length > 0 ? 'existing' : 'empty';
}

/**
 * 第一次打开要不要问用户怎么接上记忆：「我的」是空的，规则路径也还没设过。
 * 用户选过（接了别处的文件夹，或建了空白的）以后这两样总有一样不空，就不再问。
 */
export function memoryHomeNeedsChoice(probe: MemoryHomeProbe, rulesPath: unknown): boolean {
  return probe === 'empty' && isEmptySetting(rulesPath);
}

/**
 * 选来当记忆的文件夹里至少要有一份 .md（核心记忆在「记忆/通用记忆.md」或最外层的 通用记忆.md）；
 * 一份都没有多半是选错了。null 是能用。
 */
export function memoryFolderProblem(entries: readonly string[] | null): string | null {
  if (entries === null) return '这个文件夹打不开，换一个试试';
  if (hasCoreMemoryFile(entries)) return null;
  if (!entries.some((name) => name.toLowerCase().endsWith('.md'))) {
    return '这个文件夹里没有 .md 文件，像是选错了：记忆文件夹里至少要有一份，比如 记忆/通用记忆.md';
  }
  return null;
}

/**
 * 记忆文件夹接进设置：记忆规则和知识目录指过去，记忆页、知识问答、派活读的都是这一份。
 * 只填还空着的项，用户自己设过的不动。本来就有内容、又有核心记忆（记忆/通用记忆.md 或最外层的
 * 通用记忆.md，比如从 GitHub 下风、带着自己记忆的新用户）的再打开「新对话带上规则」，派活时成员读到的
 * 就是这里的规则；空白模板只有骨架，没有核心记忆的文件夹也说不准是不是规则，都不替用户打开，记忆页里随时能勾。
 */
export function memoryHomeSettings(
  values: Readonly<Record<string, unknown>>,
  dir: string,
  kind: 'created' | 'existing',
  hasCoreMemory = true,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  const rulesUnset = isEmptySetting(values['memory.rulesPath']);
  if (rulesUnset) patch['memory.rulesPath'] = dir;
  if (isEmptySetting(values['knowledge.directory'])) patch['knowledge.directory'] = dir;
  if (kind === 'existing' && hasCoreMemory && rulesUnset && values['memory.loadRules'] !== true) {
    patch['memory.loadRules'] = true;
  }
  return patch;
}

/**
 * 「换用已有文件夹」：这两项正指着自动建的那份（autoCreated，自动建时记下的目录）时改成新选的目录。
 * 只认值完全等于那份目录的项：用户手动改过的不覆盖。
 */
export function memoryHomeSwitchSettings(
  values: Readonly<Record<string, unknown>>,
  autoCreated: string | null,
  dir: string,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (autoCreated === null) return patch;
  if (values['memory.rulesPath'] === autoCreated) patch['memory.rulesPath'] = dir;
  if (values['knowledge.directory'] === autoCreated) patch['knowledge.directory'] = dir;
  return patch;
}

/**
 * 记忆文件夹里有没有核心记忆（按名字比，不分大小写）：先认新位置「记忆/通用记忆.md」，再认最外层的
 * 通用记忆.md。entries 是记忆文件夹最外层的名字，只到这一层看不到「记忆」里面，所以看见「记忆」这一格
 * 就当有——新模板一定把核心记忆放在里面，挪过位置的老用户的也在里面。
 */
export function hasCoreMemoryFile(entries: readonly string[] | null): boolean {
  if (entries === null) return false;
  const names = entries.map((name) => name.replace(/\\/gu, '/').toLowerCase());
  if (CORE_MEMORY_PATHS.some((path) => names.includes(path.toLowerCase()))) return true;
  return names.includes(MEMORY_RULES_DIR_NAME.toLowerCase());
}

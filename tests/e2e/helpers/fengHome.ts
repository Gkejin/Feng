import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** 内置那段：风自己的工作方式，六行，收着时只露前三行。 */
export const FENG_BUILT_IN = [
  '动手前先读完要改的文件，读不全就不改。',
  '改完跑相关的类型检查和单测，过了再交回。',
  '交回第一行写结论：做完了、没做完还是做不了，再写改了哪些文件。',
  '删东西一律进回收站，不永久删除。',
  '不碰网络配置、代理和环境变量。',
  '卡住超过十分钟就停下，把卡在哪、试过什么写进交回。',
].join('\n');

/** 你加的那段：派活固定规矩，真环境里放在记忆仓库，派 Marvis 也附这一份。 */
export const FENG_MINE = [
  '删东西进回收站。',
  '写代码、改代码照编程技能包 dev-manual 做，做界面、改界面照设计技能包 design-manual 做，交回写参照了哪几节。',
].join('\n');

export const FENG_MINE_NOTE = '派 Marvis 也附这一份，改了两边一起变';

export interface FengHomeFixture {
  /** 夹具外层临时目录，用例自己的别的临时文件也可以放这里，跟着一起清。 */
  readonly root: string;
  /** 当 FENG_HOME 用的风根目录。 */
  readonly home: string;
  /** 「派活固定规矩」那段的文件：和真环境一样在风根目录外，清单里写绝对路径。 */
  readonly ruleFile: string;
  /** 风根目录的 MCP服务器.json：两台，一台关着、一台开着。 */
  readonly mcpFile: string;
}

/** 夹具里那两台 MCP 服务器：设置页「外部工具」照这份列。 */
export const FENG_MCP_SERVERS = [
  {
    name: 'web-search',
    说明: '联网搜索',
    url: 'http://127.0.0.1:9/mcp/web-search',
    enabled: false,
  },
  {
    name: 'deepwiki',
    说明: '查开源项目的源码和文档',
    url: 'https://mcp.deepwiki.com/mcp',
    enabled: true,
  },
];

const created: string[] = [];
let cleanupHooked = false;

function track(dir: string): void {
  created.push(dir);
  if (cleanupHooked) return;
  cleanupHooked = true;
  // 和临时数据目录一样等测试进程退出再清：重启类用例要拿同一份夹具再起一次应用。
  process.once('exit', () => {
    for (const item of created.splice(0)) {
      try {
        rmSync(item, { recursive: true, force: true });
      } catch (error) {
        console.warn(`[e2e] 风夹具目录没删掉：${item}`, error);
      }
    }
  });
}

/**
 * 一份临时的风根目录：清单、两段正文和各自的默认正文。设置页对风规矩的读写只落在这里，
 * 真风根目录和记忆仓库里那份派活固定规矩前后不变（规格 07 验收 7）。
 * manifest 为 false 时只建空目录，用来测「读不到」。
 */
export function makeFengHome(
  options: {
    manifest?: boolean;
    /** 给了就建在这个固定目录（端到端的固定格里，清空由格管），不另建临时目录、也不登记退出时删。 */
    root?: string;
  } = {},
): FengHomeFixture {
  const root = options.root ?? mkdtempSync(join(tmpdir(), 'pa-e2e-feng-'));
  if (options.root === undefined) track(root);
  const home = join(root, '风');
  const ruleFile = join(root, '记忆仓库', '派活固定规矩.txt');
  const mcpFile = join(home, 'MCP服务器.json');
  mkdirSync(join(home, '系统提示词', '默认'), { recursive: true });
  mkdirSync(join(root, '记忆仓库'), { recursive: true });
  if (options.manifest === false) {
    return { root, home, ruleFile, mcpFile };
  }
  writeFileSync(mcpFile, JSON.stringify({ servers: FENG_MCP_SERVERS }, null, 2) + '\n', 'utf8');
  writeFileSync(join(home, '系统提示词', '工作方式.md'), FENG_BUILT_IN + '\n', 'utf8');
  writeFileSync(join(home, '系统提示词', '默认', '工作方式.md'), FENG_BUILT_IN + '\n', 'utf8');
  writeFileSync(join(home, '系统提示词', '默认', '派活固定规矩.txt'), FENG_MINE + '\n', 'utf8');
  writeFileSync(ruleFile, FENG_MINE + '\n', 'utf8');
  writeFileSync(
    join(home, '系统提示词.json'),
    JSON.stringify(
      {
        段落: [
          {
            名称: '风的工作方式',
            文件: '系统提示词/工作方式.md',
            默认: '系统提示词/默认/工作方式.md',
            说明: '只有风用',
          },
          {
            名称: '派活固定规矩',
            文件: ruleFile,
            默认: '系统提示词/默认/派活固定规矩.txt',
            说明: FENG_MINE_NOTE,
          },
        ],
      },
      null,
      2,
    ),
    'utf8',
  );
  return { root, home, ruleFile, mcpFile };
}

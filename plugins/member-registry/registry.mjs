/* global process, URL */
/**
 * 成员注册表（M6）：登记 claude / codex 真成员适配与 M5 假成员的启动参数。
 * 只登记元数据与启动配置，不拉起成员进程、不读登录文件；定位本机 claude
 * 的活由插件入口经基座 resources.exec.run 做一次，再把结果注入到这里，
 * 模块顶层不碰 node:fs / node:child_process。
 */
import { fileURLToPath } from 'node:url';
import * as claude from '../member-claude/launch.mjs';
import * as codex from '../member-codex/launch.mjs';

const FAKE_AGENT = fileURLToPath(new URL('../../tools/fake-agent/index.mjs', import.meta.url));

/** 本机 claude 可执行文件路径：插件入口装载时经受控接口查一次后注入。 */
let claudeExecutable = undefined;

/** 插件入口把查到的本机 claude 路径注入进来；空值按未注入处理。 */
export function configureClaudeExecutable(value) {
  claudeExecutable = typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/** `where claude` 的原样输出交进来，挑能直接起的那个（先 .exe 再 .cmd）。 */
export function configureClaudeFromWhere(stdout) {
  configureClaudeExecutable(claude.pickClaudeExecutable(stdout));
}

export function fakeMemberLaunch() {
  return { command: process.execPath, args: [FAKE_AGENT] };
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function overrideRequests(overrides) {
  const record = isRecord(overrides) ? overrides : {};
  const requests = {};
  for (const key of ['model', 'effort']) {
    const value = record[key];
    if (typeof value === 'string' && value !== '') {
      requests[key] = value;
    }
  }
  return requests;
}

export function createRegistry() {
  const members = new Map();
  /** 名单变了要通知的人：别的插件直接调服务登记（派活登记风）时，成员注册表插件靠它把新名单报出去。 */
  const watchers = new Set();

  function baseResolveLaunch(id) {
    const member = members.get(id);
    if (member === undefined) {
      return null;
    }
    if (typeof member.launch === 'function') {
      const resolved = member.launch();
      if (resolved !== null && typeof resolved === 'object') {
        const env = {};
        for (const [key, value] of Object.entries(isRecord(resolved.env) ? resolved.env : {})) {
          env[key] = value === undefined || value === null ? '' : String(value);
        }
        return {
          command: typeof resolved.command === 'string' ? resolved.command : process.execPath,
          args: Array.isArray(resolved.args) ? resolved.args.slice() : [],
          ...(Object.keys(env).length > 0 ? { env } : {}),
        };
      }
      return null;
    }
    if (typeof member.command === 'string') {
      return {
        command: member.command,
        args: Array.isArray(member.args) ? member.args.slice() : [],
      };
    }
    return null;
  }

  /**
   * 单次覆盖：只改本次启动参数，绝不动注册表里存的默认命令/参数。
   * 不支持覆盖的成员照原样返回启动配置，并在 message 里写明原因。
   */
  function resolveLaunchWithOverrides(id, overrides = {}) {
    const base = baseResolveLaunch(id);
    const requests = overrideRequests(overrides);
    const keys = Object.keys(requests);
    const member = members.get(id);
    // 成员自带的会话配置（比如 Antigravity 的 Claude 那池默认用 Sonnet）：本次点名的模型盖过它。
    const defaults = isRecord(member?.configDefaults) ? { ...member.configDefaults } : {};
    if (keys.length === 0) {
      return {
        launch: base,
        unsupported: false,
        ignored: [],
        message: '',
        ...(Object.keys(defaults).length > 0 ? { configOverrides: defaults } : {}),
      };
    }
    const supported = Array.isArray(member?.overrideKeys) ? member.overrideKeys : [];
    const ignored = keys.filter((key) => !supported.includes(key));
    if (member?.overrideVia === 'acp' && ignored.length === 0) {
      return {
        launch: base,
        unsupported: false,
        ignored: [],
        message: '',
        configOverrides: { ...defaults, ...requests },
      };
    }
    if (
      member === undefined ||
      typeof member.buildLaunchArgs !== 'function' ||
      typeof member.overrideCommand !== 'string' ||
      member.overrideCommand === '' ||
      ignored.length > 0
    ) {
      return {
        launch: base,
        unsupported: true,
        ignored,
        message: '这个成员不支持单设模型',
      };
    }
    const options = {};
    if (typeof requests.model === 'string') {
      // Codex 的单次覆盖按任务卡用 -m；headless 默认参数仍保留既有 --model 写法。
      options[id === 'codex' ? 'overrideModel' : 'model'] = requests.model;
    }
    if (typeof requests.effort === 'string') {
      options.effort = requests.effort;
    }
    return {
      launch: {
        command: member.overrideCommand,
        args: member.buildLaunchArgs(options),
      },
      unsupported: false,
      ignored: [],
      message: '',
    };
  }

  return {
    register(id, definition) {
      members.set(id, { ...definition, id });
      for (const watcher of [...watchers]) {
        watcher();
      }
    },
    /** 名单每变一次调一次 listener；返回的函数取消订阅。 */
    onChange(listener) {
      watchers.add(listener);
      return () => {
        watchers.delete(listener);
      };
    },
    get(id) {
      return members.get(id) ?? null;
    },
    has(id) {
      return members.has(id);
    },
    list() {
      return [...members.values()].map((member) => ({
        id: member.id,
        label: typeof member.label === 'string' ? member.label : member.id,
      }));
    },
    /** 启动参数解析：优先 definition.launch() 的结果，其次 command/args 字段。 */
    resolveLaunch(id, overrides = {}) {
      if (Object.keys(overrideRequests(overrides)).length > 0) {
        // 完整结果交回：unsupported、message、ignored 都由调用方决定怎么用，不再只丢一个 launch。
        return resolveLaunchWithOverrides(id, overrides);
      }
      return baseResolveLaunch(id);
    },
    resolveLaunchWithOverrides,
  };
}

/** 默认注册表：两个真成员（只登记，不启动）+ M5 假成员（标成只给测试用）。 */
export function defaultRegistry() {
  const registry = createRegistry();
  registry.register('claude', {
    label: 'Claude Code',
    // 出方案稿时切到「只出方案，不动手」（plugins/member-claude/agent/stream-json.mjs 的 MODES）。
    draftMode: 'plan',
    launch: () => claude.buildMemberLaunch({ claudeExecutable }),
    sessionMeta: (options) => claude.buildSessionMeta(options),
    overrideVia: 'acp',
    overrideCommand: 'claude',
    overrideKeys: ['model', 'effort'],
    buildAuthStatusArgs: claude.buildAuthStatusArgs,
    parseAuthStatus: claude.parseAuthStatus,
    checkAuth: claude.checkAuth,
    parseQuota: claude.parseQuota,
    checkQuota: claude.checkQuota,
  });
  registry.register('codex', {
    label: 'Codex',
    overrideCommand: 'codex',
    overrideKeys: ['model', 'effort'],
    buildLaunchArgs: codex.buildLaunchArgs,
    buildAuthStatusArgs: codex.buildAuthStatusArgs,
    parseAuthStatus: codex.parseAuthStatus,
    checkAuth: codex.checkAuth,
    parseQuota: codex.parseQuota,
    checkQuota: codex.checkQuota,
  });
  // 拉起官方的 agy 命令行（它自带 ACP），用户在 Antigravity 里自己登录；风不碰它的登录和设置。
  // 谷歌模型和 Claude 模型是 Antigravity 里两个额度池，各登记成一个成员、各占一个并发名额。
  // 两池都在开会话时按 ACP 会话配置切模型，不吃 agy 自己的默认模型：
  // 谷歌那池切到 Gemini 4 Neon 高档（Neon 排在长程的 Carbon 与快活的 Hydrogen 之间，是含它套餐里新对话的默认档）；
  // Claude 那池切到 Sonnet 5.5 中档。两处只覆盖会话配置，不改 agy 的设置和登录。
  registry.register('antigravity', {
    label: 'Antigravity（谷歌）',
    command: 'agy',
    args: ['acp'],
    overrideVia: 'acp',
    overrideKeys: ['model', 'thought_level'],
    configDefaults: { model: 'gemini-4-neon', thought_level: 'high' },
  });
  registry.register('antigravity-claude', {
    label: 'Antigravity（Claude）',
    command: 'agy',
    args: ['acp'],
    overrideVia: 'acp',
    overrideKeys: ['model', 'thought_level'],
    configDefaults: { model: 'claude-sonnet-5-5', thought_level: 'medium' },
  });
  // 测试与 e2e 里注册的是 M5 假成员：假成员脚本来自 M5，启动参数从这里取。
  // 标成只给测试用：名单只在端到端里报出它，正式用的人建群时看不到。
  registry.register('fake', { label: '假成员（M5）', testOnly: true, ...fakeMemberLaunch() });
  registry.register('fake-member', {
    label: '假成员（M5）',
    testOnly: true,
    ...fakeMemberLaunch(),
  });
  return registry;
}

/** 进程内共享实例：acp-driver 与 render-run 进程内取同一份注册表。 */
export const sharedRegistry = defaultRegistry();

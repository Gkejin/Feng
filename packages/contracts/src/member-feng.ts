/**
 * 风成员插件：读写风的系统提示词，开关风能接的 MCP 服务器。
 * 正文存在风根目录「系统提示词.json」清单列出的文件里，风和派活脚本都直接读那些文件；
 * 改了从下一次新开的风会话起生效，续接的会话沿用开头那份。
 * 每段被替换前的正文由插件存一版，能对比、能回到上一版；清单给了「默认」的段能恢复默认。
 * MCP 服务器的开关写回风根目录的「MCP服务器.json」，风下一次起来（下一次派活）照新的接。
 */

export const MEMBER_FENG_COMMAND_EVENT = 'member-feng/command';
export const MEMBER_FENG_STATE_EVENT = 'member-feng/state';
export const MEMBER_FENG_SERVICE = 'member-feng:service';

/** 会改文件的三个动作：改一段、恢复默认、回到上一版。 */
export type MemberFengWriteOp = 'set' | 'reset' | 'restore';
/** MCP 服务器：mcpGet 列出每台，mcpSet 开或关一台。 */
export type MemberFengMcpOp = 'mcpGet' | 'mcpSet';
export type MemberFengOp = 'get' | MemberFengWriteOp | MemberFengMcpOp;

const WRITE_OPS: readonly MemberFengWriteOp[] = ['set', 'reset', 'restore'];

/** 某段被替换前的那一版，每段只留一版。 */
export interface FengPromptPrevious {
  readonly text: string;
  readonly chars: number;
  /** 被替换的时间，ISO 格式。 */
  readonly replacedAt: string;
  /** 被哪个动作替换掉的。 */
  readonly replacedBy: MemberFengWriteOp;
}

/** 系统提示词的一段：清单里的名称、实际文件、给人看的说明，和文件正文。 */
export interface FengPromptSection {
  readonly name: string;
  readonly path: string;
  readonly note?: string;
  readonly text: string;
  readonly chars: number;
  /** 正文的 sha256 前 12 位；改的时候作 baseDigest 带回来，防止盖掉别处刚改的。 */
  readonly digest: string;
  /** 清单列了这份文件但它不存在：风新开会话会拒绝开工。 */
  readonly missing?: boolean;
  /** 清单「默认」指的那份正文，恢复默认就写回它；没配默认就没有这一项。 */
  readonly defaultText?: string;
  /** 现在的正文和默认一样。 */
  readonly isDefault?: boolean;
  readonly previous?: FengPromptPrevious;
}

/** 风新开会话实际会发的整份系统提示词：各段非空正文按清单顺序，技能索引接在最后，段间空一行。 */
export interface FengPromptPreview {
  readonly text: string;
  readonly chars: number;
  /** 和风会话日志里 systemPrompt.digest 同一算法，对得上就说明风用的是这一版。 */
  readonly digest: string;
  /** 接在最后的技能索引那一段（风根目录「技能」下的名字和描述）；没有技能是空串。设置页拿它拼正在改的稿子。 */
  readonly skillIndex: string;
}

/** 风能接的一台 MCP 服务器：配置文件里的名字、网址、开没开，和给人看的一句「说明」（没写就没有）。 */
export interface FengMcpServer {
  readonly name: string;
  readonly url: string;
  readonly enabled: boolean;
  readonly note?: string;
}

/**
 * get 读全部段；set 把 section 那段改成 text；reset 写回那段的默认；restore 回到那段的上一版。
 * 三个写动作都可带 baseDigest（改之前读到的 digest），和文件现在的对不上就不写。
 * mcpGet 列出每台 MCP 服务器；mcpSet 把 server 那一台开（enabled 为 true）或关。
 */
export interface MemberFengCommandPayload {
  readonly op: MemberFengOp;
  readonly section?: string;
  readonly text?: string;
  readonly baseDigest?: string;
  readonly server?: string;
  readonly enabled?: boolean;
}

export interface MemberFengStateEvent {
  readonly type: typeof MEMBER_FENG_STATE_EVENT;
  readonly pluginId: string;
  readonly state: {
    readonly op: string;
    readonly sections?: readonly FengPromptSection[];
    readonly preview?: FengPromptPreview;
    readonly mcp?: { readonly servers: readonly FengMcpServer[] };
    readonly error?: string;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function isWriteOp(value: unknown): value is MemberFengWriteOp {
  return WRITE_OPS.some((op) => op === value);
}

function isOptional(value: unknown, check: (item: unknown) => boolean): boolean {
  return value === undefined || check(value);
}

function isPrevious(value: unknown): value is FengPromptPrevious {
  return (
    isRecord(value) &&
    typeof value['text'] === 'string' &&
    typeof value['chars'] === 'number' &&
    typeof value['replacedAt'] === 'string' &&
    isWriteOp(value['replacedBy'])
  );
}

function isSection(value: unknown): value is FengPromptSection {
  return (
    isRecord(value) &&
    isNonEmptyString(value['name']) &&
    isNonEmptyString(value['path']) &&
    isOptional(value['note'], (item) => typeof item === 'string') &&
    typeof value['text'] === 'string' &&
    typeof value['chars'] === 'number' &&
    typeof value['digest'] === 'string' &&
    isOptional(value['missing'], (item) => typeof item === 'boolean') &&
    isOptional(value['defaultText'], (item) => typeof item === 'string') &&
    isOptional(value['isDefault'], (item) => typeof item === 'boolean') &&
    isOptional(value['previous'], isPrevious)
  );
}

function isPreview(value: unknown): value is FengPromptPreview {
  return (
    isRecord(value) &&
    typeof value['text'] === 'string' &&
    typeof value['chars'] === 'number' &&
    typeof value['digest'] === 'string' &&
    typeof value['skillIndex'] === 'string'
  );
}

function isMcpServer(value: unknown): value is FengMcpServer {
  return (
    isRecord(value) &&
    isNonEmptyString(value['name']) &&
    typeof value['url'] === 'string' &&
    typeof value['enabled'] === 'boolean' &&
    isOptional(value['note'], (item) => typeof item === 'string')
  );
}

function isMcpList(value: unknown): value is { readonly servers: readonly FengMcpServer[] } {
  return isRecord(value) && Array.isArray(value['servers']) && value['servers'].every(isMcpServer);
}

export function parseMemberFengCommandPayload(value: unknown): MemberFengCommandPayload | null {
  if (!isRecord(value)) {
    return null;
  }
  const { op, section, text, baseDigest, server, enabled } = value;
  if (op === 'mcpGet') {
    return { op };
  }
  if (op === 'mcpSet') {
    return isNonEmptyString(server) && typeof enabled === 'boolean'
      ? { op, server, enabled }
      : null;
  }
  if (op !== 'get' && !isWriteOp(op)) {
    return null;
  }
  if (op !== 'get' && !isNonEmptyString(section)) {
    return null;
  }
  if (op === 'set' && typeof text !== 'string') {
    return null;
  }
  if (baseDigest !== undefined && typeof baseDigest !== 'string') {
    return null;
  }
  return {
    op,
    ...(typeof section === 'string' ? { section } : {}),
    ...(typeof text === 'string' ? { text } : {}),
    ...(typeof baseDigest === 'string' ? { baseDigest } : {}),
  };
}

export function parseMemberFengStateEvent(value: unknown): MemberFengStateEvent | null {
  if (
    !isRecord(value) ||
    value['type'] !== MEMBER_FENG_STATE_EVENT ||
    !isNonEmptyString(value['pluginId'])
  ) {
    return null;
  }
  const state = value['state'];
  if (!isRecord(state) || !isNonEmptyString(state['op'])) {
    return null;
  }
  const { sections, preview, mcp, error } = state;
  if (sections !== undefined && (!Array.isArray(sections) || !sections.every(isSection))) {
    return null;
  }
  if (preview !== undefined && !isPreview(preview)) {
    return null;
  }
  if (mcp !== undefined && !isMcpList(mcp)) {
    return null;
  }
  if (error !== undefined && typeof error !== 'string') {
    return null;
  }
  return {
    type: MEMBER_FENG_STATE_EVENT,
    pluginId: value['pluginId'],
    state: {
      op: state['op'],
      ...(Array.isArray(sections) && sections.every(isSection) ? { sections } : {}),
      ...(isPreview(preview) ? { preview } : {}),
      ...(isMcpList(mcp) ? { mcp } : {}),
      ...(typeof error === 'string' ? { error } : {}),
    },
  };
}

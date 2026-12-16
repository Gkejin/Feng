/** 派活规则纯逻辑：校验默认值，并按标签、规则、在跑数算一个派活方案。只算内存，不接插件、不存盘。 */
import { normalizeEffort, THINKING_LEVEL_LABELS } from '@feng/contracts';

const VERSION = 1;
const MAIN_SESSION_FALLBACK = 'butler';
/** 管家由风这个成员来当：主会话是管家时，落回主会话的活派给风。 */
const BUTLER_MEMBER_ID = 'feng';
/** 没点名时默认发给风；配置成不在册的成员编号时也退回这个值。 */
const CHAT_DEFAULT_TARGET_FALLBACK = 'feng';
const MAIN_MEMBER_IDS = new Set(['claude', 'codex', 'antigravity']);

const DEFAULT_LIMITS = Object.freeze({
  cardMaxChars: 1200,
  stepLimit: 10,
  defaultMinutes: 20,
  maxMinutes: 30,
  totalMaxConcurrent: 4,
});

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pick(data, ...keys) {
  for (const key of keys) {
    if (data[key] !== undefined) return data[key];
  }
  return undefined;
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function stringArray(value) {
  if (!Array.isArray(value)) return null;
  return value.filter((item) => nonEmptyString(item) !== null).map((item) => String(item));
}

function optionalString(value) {
  if (value === undefined || value === null) return null;
  return nonEmptyString(value);
}

function optionalBoolean(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

function positiveInteger(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function recordSkipped(skipped, id, reason) {
  skipped.push({ id: String(id), reason });
}

function normalizeTag(raw, index, skipped) {
  const label = `任务标签[${index + 1}]`;
  if (!isRecord(raw)) {
    recordSkipped(skipped, label, `${label} 必须是对象，已跳过`);
    return null;
  }
  const id = nonEmptyString(raw.id);
  if (id === null) {
    recordSkipped(skipped, label, `${label} 缺少非空的 id，已跳过`);
    return null;
  }
  const keywords = raw.keywords === undefined ? [] : stringArray(raw.keywords);
  if (keywords === null) {
    recordSkipped(skipped, id, `${label} 的 keywords 必须是字符串数组，已跳过`);
    return null;
  }
  const name = nonEmptyString(raw.name) ?? id;
  const note = typeof raw.note === 'string' ? raw.note : '';
  return { id, name, keywords, note };
}

function defaultMemberTier(memberId) {
  return MAIN_MEMBER_IDS.has(memberId) ? 'main' : 'swarm';
}

function normalizeMemberTier(value, memberId, label, skipped) {
  if (value === undefined) return defaultMemberTier(memberId);
  if (value === 'main' || value === 'swarm') return value;
  const fallback = defaultMemberTier(memberId);
  recordSkipped(
    skipped,
    memberId,
    `${label} 的 tier 必须是 main 或 swarm，已按成员编号使用默认值 ${fallback}`,
  );
  return fallback;
}

function normalizeMember(raw, index, skipped) {
  const label = `成员[${index + 1}]`;
  if (!isRecord(raw)) {
    recordSkipped(skipped, label, `${label} 必须是对象，已跳过`);
    return null;
  }
  const memberId = nonEmptyString(raw.memberId);
  if (memberId === null) {
    recordSkipped(skipped, label, `${label} 缺少非空的 memberId，已跳过`);
    return null;
  }
  if (
    raw.maxConcurrent !== undefined &&
    (!Number.isInteger(raw.maxConcurrent) || raw.maxConcurrent < 1)
  ) {
    recordSkipped(skipped, memberId, `${label} 的 maxConcurrent 必须是正整数，已跳过`);
    return null;
  }
  const tags = raw.tags === undefined ? [] : stringArray(raw.tags);
  if (tags === null) {
    recordSkipped(skipped, memberId, `${label} 的 tags 必须是字符串数组，已跳过`);
    return null;
  }
  const tier = normalizeMemberTier(raw.tier, memberId, label, skipped);
  return {
    memberId,
    tier,
    enabled: optionalBoolean(raw.enabled, true),
    allowSameVendorSubSessions:
      tier === 'main' ? optionalBoolean(raw.allowSameVendorSubSessions, false) : false,
    strengths: typeof raw.strengths === 'string' ? raw.strengths : '',
    tags,
    maxConcurrent: positiveInteger(raw.maxConcurrent, 1),
    defaultModel: optionalString(raw.defaultModel),
    defaultEffort: optionalString(raw.defaultEffort),
    keepSession: optionalBoolean(raw.keepSession, true),
    modelSelectable: optionalBoolean(raw.modelSelectable, true),
  };
}

/** 把外壳交来的成员名册并进规则名单：名册有、规则没配的按默认补一条；移出的从名单和默认先后里去掉。
 * 规则里已写了的成员原样保留，一个字段都不改。返回名单和默认先后两样，供归一化和派活共用。 */
export function mergeRoster(rules, roster) {
  const source = isRecord(rules) ? rules : {};
  const removed = new Set(
    Array.isArray(roster?.removed) ? roster.removed.filter((id) => typeof id === 'string') : [],
  );
  const members = (Array.isArray(source.members) ? source.members : []).filter(
    (member) => isRecord(member) && !removed.has(member.memberId),
  );
  const added = [];
  const quotas = isRecord(roster?.members) ? roster.members : {};
  for (const [memberId, limit] of Object.entries(quotas)) {
    if (removed.has(memberId) || members.some((member) => member.memberId === memberId)) continue;
    const maxConcurrent = Number.isInteger(limit) && limit >= 1 ? limit : 1;
    members.push({
      memberId,
      tier: defaultMemberTier(memberId),
      enabled: true,
      strengths: '',
      tags: [],
      maxConcurrent,
      allowSameVendorSubSessions: false,
      defaultModel: null,
      defaultEffort: null,
      keepSession: true,
      modelSelectable: true,
    });
    added.push(memberId);
  }
  const baseOrder = Array.isArray(source.defaultMemberOrder)
    ? source.defaultMemberOrder.filter((id) => !removed.has(id))
    : members.map((member) => member.memberId);
  const defaultMemberOrder = [...baseOrder];
  for (const id of added) {
    if (!defaultMemberOrder.includes(id)) defaultMemberOrder.push(id);
  }
  return { members, defaultMemberOrder };
}

function normalizeMainSession(raw, members, skipped) {
  if (raw === undefined) return MAIN_SESSION_FALLBACK;
  const value = nonEmptyString(raw);
  if (value === MAIN_SESSION_FALLBACK || members.some((member) => member.memberId === value)) {
    return value;
  }
  const shown = typeof raw === 'string' ? raw : String(raw);
  recordSkipped(
    skipped,
    'mainSession',
    `主会话成员 ${shown || '（空）'} 不是成员编号也不是 butler，已使用默认值 ${MAIN_SESSION_FALLBACK}`,
  );
  return MAIN_SESSION_FALLBACK;
}

function normalizeChatDefaultTarget(raw, members, skipped) {
  if (raw === undefined) return CHAT_DEFAULT_TARGET_FALLBACK;
  const value = nonEmptyString(raw);
  if (value !== null && members.some((member) => member.memberId === value)) {
    return value;
  }
  const shown = typeof raw === 'string' ? raw : String(raw);
  recordSkipped(
    skipped,
    'chatDefaultTarget',
    `没点名时默认发给谁 ${shown || '（空）'} 不是成员编号，已使用默认值 ${CHAT_DEFAULT_TARGET_FALLBACK}`,
  );
  return CHAT_DEFAULT_TARGET_FALLBACK;
}

function normalizeAssignmentRule(raw, index, skipped) {
  const label = `派给谁的规则[${index + 1}]`;
  if (!isRecord(raw)) {
    recordSkipped(skipped, label, `${label} 必须是对象，已跳过`);
    return null;
  }
  const id = nonEmptyString(raw.id) ?? `rule-${index + 1}`;
  const when = raw.when === undefined ? {} : raw.when;
  if (!isRecord(when)) {
    recordSkipped(skipped, id, `${label} 的 when 必须是对象，已跳过`);
    return null;
  }
  const whenTags = when.tags === undefined ? [] : stringArray(when.tags);
  if (whenTags === null) {
    recordSkipped(skipped, id, `${label} 的 when.tags 必须是字符串数组，已跳过`);
    return null;
  }
  const prefer = raw.prefer === undefined ? [] : stringArray(raw.prefer);
  if (prefer === null) {
    recordSkipped(skipped, id, `${label} 的 prefer 必须是字符串数组，已跳过`);
    return null;
  }
  return {
    id,
    when: { tags: whenTags },
    prefer,
    exclusive: optionalBoolean(raw.exclusive, false),
    enabled: optionalBoolean(raw.enabled, true),
  };
}

function normalizeProposalRule(raw, index, mainMemberIds, mainSession, skipped) {
  const label = `方案出稿规则[${index + 1}]`;
  if (!isRecord(raw)) {
    recordSkipped(skipped, label, `${label} 必须是对象，已跳过`);
    return null;
  }
  const id = nonEmptyString(raw.id) ?? `proposal-${index + 1}`;
  const when = raw.when === undefined ? {} : raw.when;
  if (!isRecord(when)) {
    recordSkipped(skipped, id, `${label} 的 when 必须是对象，已跳过`);
    return null;
  }
  const whenTags = when.tags === undefined ? [] : stringArray(when.tags);
  if (whenTags === null) {
    recordSkipped(skipped, id, `${label} 的 when.tags 必须是字符串数组，已跳过`);
    return null;
  }
  const draftersRaw = raw.drafters === undefined ? [] : stringArray(raw.drafters);
  if (draftersRaw === null) {
    recordSkipped(skipped, id, `${label} 的 drafters 必须是字符串数组，已跳过`);
    return null;
  }
  const drafters = [...new Set(draftersRaw)].filter((memberId) => mainMemberIds.has(memberId));
  if (drafters.length === 0) {
    recordSkipped(skipped, id, `${label} 的 drafters 必须包含主力成员编号，已跳过`);
    return null;
  }
  const requestedIntegrator = nonEmptyString(raw.integrator);
  const integrator = mainMemberIds.has(requestedIntegrator)
    ? requestedIntegrator
    : mainMemberIds.has(mainSession)
      ? mainSession
      : drafters[0];
  return {
    id,
    when: { tags: whenTags },
    drafters,
    integrator,
    enabled: optionalBoolean(raw.enabled, true),
  };
}

function normalizeModelRoute(raw, index, skipped) {
  const label = `按任务选模型第 ${index + 1} 条`;
  if (!isRecord(raw)) {
    recordSkipped(skipped, label, `${label} 必须是对象，已跳过`);
    return null;
  }
  const id = nonEmptyString(raw.id) ?? `route-${index + 1}`;
  const model = nonEmptyString(raw.model);
  if (model === null) {
    recordSkipped(skipped, id, `${label} 缺少非空的 model，已跳过`);
    return null;
  }
  const when = raw.when === undefined ? {} : raw.when;
  if (!isRecord(when)) {
    recordSkipped(skipped, id, `${label} 的 when 必须是对象，已跳过`);
    return null;
  }
  const whenTags = when.tags === undefined ? [] : stringArray(when.tags);
  if (whenTags === null) {
    recordSkipped(skipped, id, `${label} 的 when.tags 必须是字符串数组，已跳过`);
    return null;
  }
  const fallbacks = raw.fallbacks === undefined ? [] : stringArray(raw.fallbacks);
  if (fallbacks === null) {
    recordSkipped(skipped, id, `${label} 的 fallbacks 必须是字符串数组，已跳过`);
    return null;
  }
  return {
    id,
    when: { memberId: optionalString(when.memberId), tags: whenTags },
    model,
    effort: optionalString(raw.effort),
    fallbacks,
    enabled: optionalBoolean(raw.enabled, true),
  };
}

function normalizeLimits(raw, skipped) {
  const source = raw === undefined ? {} : raw;
  if (!isRecord(source)) {
    recordSkipped(skipped, '派活上限', '派活上限必须是对象，已使用默认值');
    return { ...DEFAULT_LIMITS };
  }
  const limits = {};
  for (const [key, fallback] of Object.entries(DEFAULT_LIMITS)) {
    const value = source[key];
    if (value === undefined) {
      limits[key] = fallback;
    } else if (Number.isInteger(value) && value > 0) {
      limits[key] = value;
    } else {
      recordSkipped(
        skipped,
        `派活上限.${key}`,
        `派活上限的 ${key} 必须是正整数，已用默认值 ${fallback}`,
      );
      limits[key] = fallback;
    }
  }
  return limits;
}

function normalizeArrayBlock(raw, label, normalizer, skipped) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    recordSkipped(skipped, label, `${label} 必须是数组，已使用空数组`);
    return [];
  }
  const result = [];
  raw.forEach((item, index) => {
    const normalized = normalizer(item, index, skipped);
    if (normalized !== null) result.push(normalized);
  });
  return result;
}

/** 把设置里的六块数据校验、补默认值；不合法条目逐条跳过并记入 skipped。 */
export function normalizeRules(data, roster = null) {
  const skipped = [];
  if (!isRecord(data)) {
    return {
      version: VERSION,
      taskTags: [],
      members: [],
      assignmentRules: [],
      proposalRules: [],
      modelRoutes: [],
      limits: { ...DEFAULT_LIMITS },
      defaultMemberOrder: [],
      mainSession: MAIN_SESSION_FALLBACK,
      chatDefaultTarget: CHAT_DEFAULT_TARGET_FALLBACK,
      skipped,
    };
  }

  const taskTags = normalizeArrayBlock(
    pick(data, 'taskTags', '任务标签'),
    '任务标签',
    normalizeTag,
    skipped,
  );
  const members = normalizeArrayBlock(
    pick(data, 'members', '成员'),
    '成员',
    normalizeMember,
    skipped,
  );
  // 名册里的新帮手按默认补进名单，移出的从名单和默认先后里去掉；规则里写了的成员不动。
  const orderRaw = pick(data, 'defaultMemberOrder', 'defaultOrder', '默认先后');
  const parsedOrder = stringArray(orderRaw);
  const merged = mergeRoster(
    { members, ...(parsedOrder === null ? {} : { defaultMemberOrder: parsedOrder }) },
    roster,
  );
  const mergedMembers = merged.members;
  const assignmentRules = normalizeArrayBlock(
    pick(data, 'assignmentRules', 'dispatchRules', 'rules', '派给谁的规则'),
    '派给谁的规则',
    normalizeAssignmentRule,
    skipped,
  );
  const mainMemberIds = new Set(
    mergedMembers.filter((member) => member.tier === 'main').map((member) => member.memberId),
  );
  const proposalRulesRaw = pick(data, 'proposalRules', '方案出稿规则');
  const mainSession = normalizeMainSession(pick(data, 'mainSession'), mergedMembers, skipped);
  const chatDefaultTarget = normalizeChatDefaultTarget(
    pick(data, 'chatDefaultTarget'),
    mergedMembers,
    skipped,
  );
  const proposalRules = normalizeArrayBlock(
    proposalRulesRaw,
    '方案出稿规则',
    (raw, index, skipped) => normalizeProposalRule(raw, index, mainMemberIds, mainSession, skipped),
    skipped,
  );
  const modelRoutes = normalizeArrayBlock(
    pick(data, 'modelRoutes', 'routes', '模型路由规则'), // 旧配置键照读
    '按任务选模型',
    normalizeModelRoute,
    skipped,
  );
  const limits = normalizeLimits(pick(data, 'limits', '派活上限'), skipped);
  return {
    version: VERSION,
    taskTags,
    members: mergedMembers,
    assignmentRules,
    proposalRules,
    modelRoutes,
    limits,
    defaultMemberOrder: merged.defaultMemberOrder,
    mainSession,
    chatDefaultTarget,
    skipped,
  };
}

function runningCount(running, memberId) {
  if (!isRecord(running)) return 0;
  const value = running[memberId];
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function freeSlots(member, running, capacities = {}) {
  const configured = capacities[member.memberId];
  const limit = Number.isInteger(configured) && configured > 0 ? configured : member.maxConcurrent;
  return limit - runningCount(running, member.memberId);
}

/** 按四步算派活方案：打标签、挑成员、挑模型、交出理由。 */
export function planDispatch(rules, request, running, roster = null) {
  const normalized = normalizeRules(rules, roster);
  const req = isRecord(request) ? request : {};
  const reasons = [];
  const text = typeof req.text === 'string' ? req.text : '';
  // 打标签只看 tagText（任务自己写的标题、目标、步骤、补充）；没给就看全文。全文里有卡片模板的固定字样，会误中关键词。
  const lowerText = (typeof req.tagText === 'string' ? req.tagText : text).toLowerCase();
  const tags = [];

  for (const tag of stringArray(req.tags) ?? []) {
    if (!tags.includes(tag)) tags.push(tag);
  }
  for (const tag of normalized.taskTags) {
    const hit = tag.keywords.some((keyword) => lowerText.includes(keyword.toLowerCase()));
    if (hit && !tags.includes(tag.id)) tags.push(tag.id);
  }
  reasons.push(
    tags.length > 0
      ? `卡片标签为：${tags.join('、')}（来自关键词命中和调用方指定）`
      : '卡片没有命中标签关键词，也没有指定标签',
  );

  const membersById = new Map(normalized.members.map((member) => [member.memberId, member]));
  const duty = isRecord(req['duty']) ? req['duty'] : {};
  const capacities = isRecord(req['capacities']) ? req['capacities'] : {};
  const isOnDuty = (memberId) => duty[memberId] !== false;
  const hasCapacity = (member) =>
    member.enabled && isOnDuty(member.memberId) && freeSlots(member, running, capacities) > 0;
  const fromDefaultOrder = () =>
    normalized.defaultMemberOrder
      .map((id) => membersById.get(id))
      .filter((member) => member !== undefined && isOnDuty(member.memberId));

  let memberId = null;
  let queued = false;
  let ruleId = null;

  if (nonEmptyString(req.memberId) !== null) {
    if (!isOnDuty(req.memberId)) {
      return {
        mode: 'single',
        memberId: null,
        model: null,
        effort: null,
        allowSameVendorSubSessions: false,
        tags,
        queued: false,
        ruleId: null,
        routeId: null,
        modelSource: 'none',
        fallbacks: [],
        reasons: [...reasons, '点名的成员不在岗，本次不派活'],
      };
    }
    memberId = req.memberId;
    reasons.push(`调用方点名成员 ${memberId}，按点名优先派活`);
    const member = membersById.get(memberId);
    if (member === undefined) {
      return {
        mode: 'single',
        memberId: null,
        model: null,
        effort: null,
        allowSameVendorSubSessions: false,
        tags,
        queued: false,
        ruleId: null,
        routeId: null,
        modelSource: 'none',
        fallbacks: [],
        reasons: [...reasons, `点名的成员不在名单里：${memberId}`],
      };
    } else if (member.enabled === false) {
      return {
        mode: 'single',
        memberId: null,
        model: null,
        effort: null,
        allowSameVendorSubSessions: false,
        tags,
        queued: false,
        ruleId: null,
        routeId: null,
        modelSource: 'none',
        fallbacks: [],
        reasons: [...reasons, `点名的成员 ${memberId} 已停用，本次不派活`],
      };
    } else if (member !== undefined && freeSlots(member, running, capacities) <= 0) {
      queued = true;
      reasons.push(`点名成员 ${memberId} 的在跑数已达上限 ${member.maxConcurrent}，排队等待`);
    }
  } else {
    const proposal = normalized.proposalRules.find(
      (rule) =>
        rule.enabled &&
        rule.when.tags.length > 0 &&
        rule.when.tags.some((tag) => tags.includes(tag)),
    );
    if (proposal !== undefined) {
      const unavailable = [];
      const drafters = proposal.drafters.filter((id) => {
        const member = membersById.get(id);
        if (member === undefined) {
          unavailable.push(id + ' 没装');
          return false;
        }
        if (!member.enabled) {
          unavailable.push(id + ' 已关掉');
          return false;
        }
        if (!isOnDuty(id)) {
          unavailable.push(id + ' 不在岗');
          return false;
        }
        return true;
      });
      if (unavailable.length > 0) {
        reasons.push('方案规则 ' + proposal.id + ' 跳过出稿成员：' + unavailable.join('、'));
      }
      if (drafters.length < 2) {
        reasons.push(
          '方案规则 ' +
            proposal.id +
            ' 只剩 ' +
            drafters.length +
            ' 家可用出稿成员（' +
            (drafters.join('、') || '无') +
            '），退回普通派活',
        );
      } else {
        let integrator = proposal.integrator;
        const integratorMember = membersById.get(integrator);
        if (integratorMember === undefined || !integratorMember.enabled || !isOnDuty(integrator)) {
          integrator = drafters[0];
          reasons.push(
            '方案规则 ' + proposal.id + ' 的整合成员不可用，改由 ' + integrator + ' 整合',
          );
        }
        reasons.push(
          '命中方案规则 ' +
            proposal.id +
            '，由 ' +
            drafters.join('、') +
            ' 各出一份，' +
            integrator +
            ' 整合',
        );
        return {
          mode: 'proposal',
          memberId: integrator,
          drafters,
          integrator,
          model: null,
          effort: null,
          allowSameVendorSubSessions:
            membersById.get(integrator)?.allowSameVendorSubSessions === true,
          tags,
          queued: false,
          ruleId: proposal.id,
          routeId: null,
          modelSource: 'none',
          fallbacks: [],
          reasons,
        };
      }
    }
    const matched = normalized.assignmentRules.find(
      (rule) =>
        rule.enabled &&
        rule.when.tags.length > 0 &&
        rule.when.tags.some((tag) => tags.includes(tag)),
    );
    if (matched !== null && matched !== undefined) {
      ruleId = matched.id;
      let unavailableMain = null;
      for (const id of matched.prefer) {
        const member = membersById.get(id);
        const tier = member?.tier ?? defaultMemberTier(id);
        if (tier === 'main' && (member === undefined || member.enabled === false)) {
          unavailableMain = id;
          break;
        }
        if (member?.enabled && isOnDuty(id)) break;
      }
      const prefer = matched.prefer.filter(
        (id) => membersById.has(id) && membersById.get(id).enabled && isOnDuty(id),
      );
      if (unavailableMain !== null) {
        memberId =
          normalized.mainSession === MAIN_SESSION_FALLBACK
            ? BUTLER_MEMBER_ID
            : normalized.mainSession;
        reasons.push(
          '主力 ' +
            unavailableMain +
            ' 没装，归主会话里的 ' +
            (normalized.mainSession === MAIN_SESSION_FALLBACK ? '风' : memberId),
        );
      } else if (prefer.length === 0 && matched.exclusive) {
        reasons.push('专属规则的候选成员都不在岗，本次不派活');
        return {
          mode: 'single',
          memberId: null,
          model: null,
          effort: null,
          allowSameVendorSubSessions: false,
          tags,
          queued: false,
          ruleId: null,
          routeId: null,
          modelSource: 'none',
          fallbacks: [],
          reasons,
        };
      } else {
        reasons.push(`命中派活规则 ${ruleId}，候选成员先后为：${prefer.join('、') || '（无）'}`);
        const ready = prefer.find((id) => hasCapacity(membersById.get(id)));
        if (ready !== undefined) {
          memberId = ready;
        } else if (prefer.length > 0) {
          memberId = prefer[0];
          queued = true;
          if (matched.exclusive) {
            reasons.push(`专属规则 ${ruleId} 的候选都已满，排队等待 ${memberId}，不转给别的成员`);
          } else {
            const fallback = fromDefaultOrder().find(hasCapacity);
            if (fallback !== undefined) {
              memberId = fallback.memberId;
              queued = false;
              reasons.push(`规则候选都已满，按默认先后改派给 ${memberId}`);
            } else {
              reasons.push(`规则候选和默认先后里的成员都已满，排队等待 ${memberId}`);
            }
          }
        } else {
          const fallback = fromDefaultOrder().find(hasCapacity);
          if (fallback !== undefined) {
            memberId = fallback.memberId;
            reasons.push(`规则没有可用候选，按默认先后派给 ${memberId}`);
          } else {
            queued = true;
            reasons.push('规则没有可用候选，默认先后里也没有在岗成员，本次不派活');
          }
        }
      }
    } else {
      reasons.push('没有派活规则命中，按默认先后挑成员');
      const ready = fromDefaultOrder().find(hasCapacity);
      if (ready !== undefined) {
        memberId = ready.memberId;
      } else {
        const order = fromDefaultOrder();
        if (order.length > 0) {
          memberId = order[0].memberId;
          queued = true;
          reasons.push(`默认先后里的成员都已满，排队等待 ${memberId}`);
        } else {
          queued = false;
          reasons.push('默认先后里没有在岗成员，本次不派活');
        }
      }
    }
  }
  if (memberId === null) {
    queued = false;
    reasons.push('没有在岗成员可选，本次不派活');
  }

  const member = memberId === null ? undefined : membersById.get(memberId);
  const matchedRoute = normalized.modelRoutes.find(
    (route) =>
      route.enabled &&
      (route.when.memberId === null || route.when.memberId === memberId) &&
      (route.when.tags.length === 0 || route.when.tags.some((tag) => tags.includes(tag))),
  );
  const routeId = matchedRoute?.id ?? null;
  const modelSelectable = member === undefined ? true : member.modelSelectable;
  let model = null;
  let effort = null;
  let modelSource = 'none';
  let fallbacks = [];

  if (!modelSelectable) {
    reasons.push(`成员 ${memberId} 不支持换模型，本次不加模型和强度，即使上面指定了也忽略`);
  } else {
    fallbacks = matchedRoute === undefined ? [] : [...matchedRoute.fallbacks];
    const requestedModel = optionalString(req.model);
    if (requestedModel !== null) {
      model = requestedModel;
      modelSource = 'request';
      reasons.push(`本次指定的模型 ${model} 优先于路由规则和成员默认`);
    } else if (matchedRoute !== undefined) {
      model = matchedRoute.model;
      modelSource = 'route';
      reasons.push(`命中按任务选模型的「${routeId}」，模型取 ${model}`);
    } else if (member !== undefined && member.defaultModel !== null) {
      model = member.defaultModel;
      modelSource = 'member';
      reasons.push(`没有本次指定和路由规则，模型取成员 ${memberId} 的默认值 ${model}`);
    } else {
      reasons.push('没有本次指定、路由规则和成员默认模型，模型交给成员自己的默认');
    }

    const requestedEffort = optionalString(req.effort);
    if (requestedEffort !== null) {
      effort = requestedEffort;
    } else if (modelSource === 'route' && matchedRoute !== undefined) {
      effort = matchedRoute.effort;
    } else if (modelSource === 'member' && member !== undefined) {
      effort = member.defaultEffort;
    }
    // 试算结果给人看：八档写成设置里同一套名字，认不出的旧写法原样说。
    if (effort !== null) {
      const level = normalizeEffort(effort);
      const named = level !== '' && level === effort.trim().toLowerCase();
      reasons.push(`思考程度取「${named ? THINKING_LEVEL_LABELS[level] : effort}」`);
    }
  }

  return {
    mode: 'single',
    memberId,
    model,
    effort,
    allowSameVendorSubSessions: member?.allowSameVendorSubSessions === true,
    tags,
    queued,
    ruleId,
    routeId,
    modelSource,
    fallbacks,
    reasons,
  };
}

/** 蜂群卡的重量只按本次传入的任务卡和规则上限算。 */
function swarmCardLimits(req, limits) {
  const steps = Array.isArray(req.steps) ? req.steps.length : 0;
  const estimate = req.estimateMinutes;
  const minutes = Number.isFinite(estimate) && estimate > 0 ? estimate : limits.defaultMinutes;
  return [
    {
      label: '卡片字数',
      value: typeof req.text === 'string' ? req.text.length : 0,
      limit: limits.cardMaxChars,
    },
    { label: '步骤数', value: steps, limit: limits.stepLimit },
    { label: '预计分钟数', value: minutes, limit: limits.maxMinutes },
  ];
}

/** 派活前把规则损坏、没有成员、并发已满、总并发超限和蜂群卡过重一次说清。 */
export function preflightDispatch(rules, request, running, roster = null) {
  const normalized = normalizeRules(rules, roster);
  const plan = planDispatch(normalized, request, running);
  const problems = normalized.skipped.map((entry) => `${entry.id}：${entry.reason}`);
  const blockers = [];
  if (plan.memberId === null) blockers.push('没有在岗成员能接这件活');
  if (plan.queued) problems.push('候选成员并发已满，这件要排队');
  const assigned = normalized.members.find((member) => member.memberId === plan.memberId);
  if (assigned?.tier === 'swarm') {
    const req = isRecord(request) ? request : {};
    for (const item of swarmCardLimits(req, normalized.limits)) {
      if (item.value > item.limit) {
        blockers.push(`活太重，拆成几轮再派：${item.label} ${item.value} 超过上限 ${item.limit}`);
      }
    }
  }
  const counts = isRecord(running) ? running : {};
  const total = Object.values(counts).reduce(
    (sum, value) => sum + (Number.isFinite(value) && value > 0 ? Math.floor(value) : 0),
    0,
  );
  if (total >= normalized.limits.totalMaxConcurrent) {
    blockers.push(`总并发已达上限 ${normalized.limits.totalMaxConcurrent}`);
  }
  return { ok: blockers.length === 0, problems, blockers, plan };
}

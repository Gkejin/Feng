/**
 * 派活规则插件：把 plan.mjs 的纯计算接进内核，规则整份存数据库。
 * 这里只做存档读取、服务提供和命令/事件接线，规则内容仍由 plan.mjs 归一化。
 */
import { normalizeRules, planDispatch, preflightDispatch } from '../plan.mjs';

const PLUGIN_ID = 'dispatch-rules';
const COMMAND_EVENT = 'dispatch-rules/command';
const STATE_EVENT = 'dispatch-rules/state';
const STORE_SERVICE = 'dispatch-rules:store';

/** 关键词取记忆仓库 scripts/派命令行子代理.cjs 的 SYSTEM_ENV_RE，正则拆成可子串匹配的词。 */
const SYSTEM_ENV_KEYWORDS = [
  'HKLM',
  'HKCU',
  'HKEY_',
  'regedit',
  'reg add',
  'reg delete',
  'reg query',
  'reg.exe add',
  'reg.exe delete',
  'reg.exe query',
  'Windows 注册表',
  '系统注册表',
  'PATH 上',
  '安装目录',
  '安装位置',
  'winget',
  'choco',
  'npm install -g',
  'npm install --global',
  'npm uninstall -g',
  'npm uninstall --global',
  'Get-Service',
  'Get-CimInstance',
  'schtasks',
  'netstat',
  'where.exe',
];

export function defaultDispatchRules() {
  return {
    version: 1,
    taskTags: [
      {
        id: 'sys-env',
        name: '系统环境',
        keywords: [...SYSTEM_ENV_KEYWORDS],
        note: '涉及电脑系统本身的操作会统一交给 Marvis 处理。',
      },
      {
        id: 'security',
        name: '安全',
        keywords: ['安全', 'security', '漏洞', 'vulnerability', 'cve', '渗透', '加密', 'encrypt'],
        note: '安全交给 Codex。',
      },
      {
        id: 'audit',
        name: '审计',
        keywords: ['审计', 'audit', '合规', '代码审查', 'code review', '风险', 'risk'],
        note: '审计交给 Codex。',
      },
      {
        id: 'backend',
        name: '后端',
        keywords: ['后端', '接口', '数据库', 'server', 'api', 'backend', 'database'],
        note: '后端交给 Codex。',
      },
      {
        id: 'frontend',
        name: '前端',
        keywords: ['前端', '界面', '页面', 'frontend', 'css', 'html', '组件', '样式'],
        note: '前端代码交给 Claude。',
      },
      {
        id: 'aesthetics',
        name: '审美',
        keywords: ['审美', '美观', '配色', '视觉', '排版', 'design', 'layout'],
        note: '审美交给 Claude。',
      },
      {
        id: 'creative',
        name: '创意',
        keywords: ['创意', '点子', '灵感', '头脑风暴', 'brainstorm', 'creative'],
        note: '创意先给 Claude，Antigravity 也可接。',
      },
      {
        id: 'plan',
        name: '方案',
        keywords: ['方案', '规划', '计划', 'plan', 'roadmap', '步骤'],
        note: '方案规划先给 Claude，Antigravity 也可接。',
      },
      {
        id: 'scheduling',
        name: '调度',
        keywords: ['调度', '派活', '分工', 'schedule', '排期', '任务分配', '统筹'],
        note: '任务调度交给 Claude。',
      },
      {
        id: 'copywriting',
        name: '文案',
        keywords: ['文案', '写作', '润色', 'copy', 'copywriting', '稿子', '宣传语'],
        note: '文案交给 Antigravity。',
      },
      {
        id: 'research',
        name: '调研',
        keywords: ['调研', '查资料', '调查', 'research', '资料', '搜集', '选型'],
        note: '普通联网调研交给风，不占 Antigravity 的额度。',
      },
      {
        id: 'deep-research',
        name: '深度调研',
        keywords: ['YouTube', '视频', '论文', '文献', '学术', '期刊'],
        note: '执行层查不到的（YouTube 视频、专业论文文献）交给 Antigravity。',
      },
    ],
    members: [
      {
        memberId: 'codex',
        tier: 'main',
        enabled: true,
        strengths: '管安全、审计和后端。',
        tags: [],
        maxConcurrent: 2,
        allowSameVendorSubSessions: false,
        defaultModel: null,
        defaultEffort: null,
        keepSession: true,
        modelSelectable: true,
      },
      {
        memberId: 'claude',
        tier: 'main',
        enabled: true,
        strengths: '管审美、创意、前端代码、方案规划和任务调度。',
        tags: [],
        maxConcurrent: 2,
        allowSameVendorSubSessions: false,
        defaultModel: null,
        defaultEffort: null,
        keepSession: true,
        modelSelectable: true,
      },
      {
        memberId: 'antigravity',
        tier: 'main',
        enabled: true,
        strengths: '管文案，也做创意、方案规划和调研。',
        tags: [],
        maxConcurrent: 2,
        allowSameVendorSubSessions: false,
        defaultModel: null,
        defaultEffort: null,
        keepSession: true,
        modelSelectable: true,
      },
      {
        memberId: 'marvis',
        enabled: true,
        strengths: '擅长系统环境和 Windows 本机操作；只在点名时派给它。',
        tags: ['sys-env'],
        maxConcurrent: 2,
        defaultModel: null,
        defaultEffort: null,
        keepSession: true,
        modelSelectable: true,
      },
      {
        memberId: 'feng',
        enabled: true,
        strengths: '擅长写代码、查仓库和执行工程任务。',
        tags: [],
        maxConcurrent: 6,
        defaultModel: null,
        defaultEffort: null,
        keepSession: false,
        modelSelectable: true,
      },
    ],
    assignmentRules: [
      {
        id: 'sys-env-only-marvis',
        when: { tags: ['sys-env'] },
        prefer: ['marvis'],
        exclusive: true,
        // 默认不自动挑 Marvis：干活慢，点名才派；要恢复在派活规则里打开。
        enabled: false,
      },
      {
        id: 'security-audit-backend-to-codex',
        when: { tags: ['security', 'audit', 'backend'] },
        prefer: ['codex'],
        exclusive: false,
        enabled: true,
      },
      {
        id: 'frontend-aesthetics-scheduling-to-claude',
        when: { tags: ['frontend', 'aesthetics', 'scheduling'] },
        prefer: ['claude'],
        exclusive: false,
        enabled: true,
      },
      {
        id: 'creative-plan-to-claude-antigravity',
        when: { tags: ['creative', 'plan'] },
        prefer: ['claude', 'antigravity'],
        exclusive: false,
        enabled: true,
      },
      {
        id: 'copywriting-deep-research-to-antigravity',
        when: { tags: ['copywriting', 'deep-research'] },
        prefer: ['antigravity'],
        exclusive: false,
        enabled: true,
      },
      {
        id: 'research-to-feng',
        when: { tags: ['research'] },
        prefer: ['feng'],
        exclusive: false,
        enabled: true,
      },
    ],
    proposalRules: [
      {
        id: 'plan-antigravity-claude',
        when: { tags: ['plan'] },
        drafters: ['antigravity', 'claude'],
        integrator: 'claude',
        enabled: false,
      },
    ],
    modelRoutes: [],
    limits: {
      cardMaxChars: 1200,
      stepLimit: 10,
      defaultMinutes: 20,
      maxMinutes: 30,
      totalMaxConcurrent: 8,
    },
    defaultMemberOrder: ['feng'],
    mainSession: 'butler',
    chatDefaultTarget: 'feng',
  };
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function storeOf(ctx) {
  const service = ctx?.[STORE_SERVICE];
  return isRecord(service) ? service : null;
}

/** 存档里的原始规则；可能缺省或写坏，交给 normalizeRules 逐条跳过。名册不在这里。 */
function loadRuleData(store) {
  if (store === null || typeof store.get !== 'function') {
    return defaultDispatchRules();
  }
  try {
    const stored = store.get();
    if (isRecord(stored) && isRecord(stored['data'])) {
      const data = stored['data'];
      return data['proposalRules'] === undefined
        ? { ...data, proposalRules: defaultDispatchRules().proposalRules }
        : data;
    }
  } catch {
    // 存档坏了就按默认规则起步，不让插件因此起不来。
  }
  return defaultDispatchRules();
}

export default async function apply(ctx, resources) {
  const store = storeOf(ctx);
  let ruleData = loadRuleData(store);
  // 外壳交来的成员名册只放内存：不写进规则库，插件重载后外壳照状态里的指纹再交一次。
  let roster = null;

  function currentRules() {
    return normalizeRules(ruleData, roster);
  }

  function rosterStamp() {
    return roster !== null && typeof roster['stamp'] === 'string' ? roster['stamp'] : null;
  }

  function save(next) {
    if (store === null || typeof store.set !== 'function') {
      return;
    }
    store.set({ version: next.version, data: clone(next) });
  }

  const service = {
    get() {
      return clone(currentRules());
    },
    set(data) {
      const next = normalizeRules(data, roster);
      // 存档只写规则本身：名册补进来的成员不落盘，去掉名册后照样按原规则跑。
      const stored = normalizeRules(data);
      if (isRecord(data) && data['chatDefaultTarget'] !== undefined) {
        // 用户选的是名册里的帮手时，存档保留他选的编号，别退回默认值。
        stored.chatDefaultTarget = data['chatDefaultTarget'];
      }
      // 先落盘再换内存里的规则：写盘失败时内存还停在上一份存好的规则上。
      save(stored);
      ruleData = data;
      return clone(next);
    },
    plan(request, running) {
      return planDispatch(ruleData, request, running, roster);
    },
    preflight(request, running) {
      return preflightDispatch(ruleData, request, running, roster);
    },
  };

  const stopProvide =
    isRecord(resources) && typeof resources.provide === 'function'
      ? resources.provide('service', service)
      : null;

  function emitState(state) {
    ctx.emit(STATE_EVENT, {
      type: STATE_EVENT,
      pluginId: PLUGIN_ID,
      // 报回收到哪一份名册：外壳对不上就再交一次，插件重载后也能自己恢复。
      state: { ...state, rosterStamp: rosterStamp() },
    });
  }

  function skippedReasons(skipped) {
    return skipped.map((item) => `${item.id}：${item.reason}`);
  }

  /** 存规则出错的原因照原样回给界面，不替用户猜；服务端没带原因就说明没带。 */
  function errorReason(error) {
    const message = error instanceof Error ? error.message : error;
    return typeof message === 'string' && message.trim() !== '' ? message : '服务端没有给出原因';
  }

  function handleCommand(payload) {
    const record = isRecord(payload) ? payload : {};
    const op = record['op'];
    if (op === 'get') {
      const current = currentRules();
      emitState({ op, rules: clone(current), skipped: clone(current.skipped) });
      return;
    }
    if (op === 'roster') {
      const members = record['members'];
      const removed = record['removed'];
      roster =
        isRecord(members) && Array.isArray(removed)
          ? {
              members,
              removed: removed.filter((id) => typeof id === 'string' && id !== ''),
              stamp: typeof record['stamp'] === 'string' ? record['stamp'] : null,
            }
          : null;
      const current = currentRules();
      emitState({ op: 'get', rules: clone(current), skipped: clone(current.skipped) });
      return;
    }
    if (op === 'set') {
      let next;
      try {
        next = service.set(record['data']);
      } catch (error) {
        emitState({ op, error: errorReason(error) });
        return;
      }
      emitState({
        op,
        rules: next,
        skipped: next.skipped,
        reasons: skippedReasons(next.skipped),
      });
      return;
    }
    if (op === 'plan' || op === 'preflight') {
      const result =
        op === 'plan'
          ? service.plan(record['request'], record['running'])
          : service.preflight(record['request'], record['running']);
      emitState({ op, rules: service.get(), plan: result.plan, preflight: result });
    }
  }

  const stopCommand =
    typeof ctx.on === 'function'
      ? ctx.on(COMMAND_EVENT, (payload) => {
          handleCommand(payload);
        })
      : null;

  emitState({ op: 'get', rules: service.get(), skipped: clone(currentRules().skipped) });

  return () => {
    stopCommand?.();
    stopProvide?.dispose?.();
  };
}

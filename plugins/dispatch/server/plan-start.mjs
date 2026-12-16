/** M9 派活插件：派活计划、成员容量、额度闸门与启动链（从 server/index.mjs 的 apply 闭包里拆出来的一块）。 */
import {
  ACP_STATE_EVENT,
  BUTLER_GROUP_ID,
  DISPATCH_SESSION_RECORD_EVENT,
  DISPATCH_RULES_SERVICE,
  EXTRA_SKILL_DIRS_ENV,
  FENG_MODEL_LAUNCH_SERVICE,
  MEMBER_ATTENTION_EVENT,
  MEMORY_COMPOSE_SERVICE,
  MEMORY_MCP_DIR_NAME,
  MEMORY_SKILLS_DIR_NAME,
  USER_MCP_DIR_ENV,
  FENG_THINKING_LEVEL_ENV,
  fengModelEnv,
  normalizeEffort,
  restStatusAt,
} from '@feng/contracts';
import { join } from 'node:path';
import { clearTimeout } from 'node:timers';
import {
  concurrencyLimit,
  concurrencyBlockedMessage,
  concurrencyMessage,
  countRunningSessions,
  restBlockedMessage,
  restMessage,
} from '../concurrency.mjs';
import { cardWithRules } from './rules-card.mjs';
import {
  recordDispatchFailure,
  recordDispatchPlan,
  setMcpServers,
  upsertRunningSession,
} from '../state.mjs';
import { isRecord, str } from './util.mjs';

/** 项目工作台的登记清单：派活按项目分类（开源 / 私人）附规矩（G9）。 */
const PROJECTS_REGISTRY_SERVICE = 'projects:registry';

/**
 * 没点名时的缺省成员：和派活规则自己的缺省一致
 * （plugins/dispatch-rules/plan.mjs 的 CHAT_DEFAULT_TARGET_FALLBACK）。
 */
const DEFAULT_MEMBER_ID = 'feng';

/** 「我的资源」只读工具在会话里的 MCP 名字。 */
const MY_RESOURCES_MCP_NAME = 'my-resources';
/** 「画布」工具在会话里的 MCP 名字。 */
const CANVAS_MCP_NAME = 'canvas';
/** 卡里提到 DeepWiki 时按需挂的 MCP：和派满风的 mcpEnvFor 同一份地址与规则。 */
const DEEPWIKI_SERVER = Object.freeze({
  name: 'deepwiki',
  url: 'https://mcp.deepwiki.com/mcp',
});

/**
 * 建派活计划与启动这一块：调度名额、额度闸门、起会话和派活规则服务都在里面。
 * shared 是各块共用的东西（ctx、resources、state、跟着块走的可变数据、还没拆成块的公共动作），
 * 见 docs/模块/dispatch.md「服务端怎么拆块」。块之间互相调用一律在调用时经 shared 取。
 */
export function createPlanStart(shared) {
  /** 在不在岗：命令里带了（外壳从界面派活时带上）就照命令，没带就照外壳交来的名额；都没有算在岗。 */
  function dutyOf(record) {
    if (isRecord(record?.['duty'])) return record['duty'];
    return shared.state.memberQuota?.duty ?? {};
  }

  /** 这个成员此刻在不在休息：名额里给它设了休息时段、此刻落在里面，就给出休到几点；否则 null。 */
  function restingUntil(memberId, now = Date.now()) {
    const rule = shared.state.memberQuota?.members?.[memberId]?.rest ?? null;
    if (rule === null) return null;
    const status = restStatusAt(rule, now);
    return status?.resting === true ? status.until : null;
  }

  /** 交给任务中心挑成员用的在岗表：休息中的成员也当不在岗，这一件先给别人或等它休完。 */
  function centerDuty() {
    const duty = { ...(shared.state.memberQuota?.duty ?? {}) };
    for (const memberId of Object.keys(shared.state.memberQuota?.members ?? {})) {
      if (restingUntil(memberId) !== null) duty[memberId] = false;
    }
    return duty;
  }

  function emitTimelineNotice(sessionId, memberId, messageText, detail) {
    if (sessionId === '' || sessionId === 'idle') return;
    shared.ctx.emit(shared.GROUPS_COMMAND_EVENT, {
      op: 'message',
      sessionId,
      groupId: shared.groupRosters.has(sessionId) ? sessionId : undefined,
      memberId,
      role: 'concurrency',
      text: messageText,
      detail,
      at: Date.now(),
    });
  }

  /** 并发上限：先照外壳交来的派活配置，没写的照设置里的兜底（只有 Marvis 有），再没有就 2。 */
  function limitOf(memberId) {
    const configured = shared.state.memberQuota?.members?.[memberId]?.limit;
    if (Number.isInteger(configured) && configured > 0) return configured;
    return concurrencyLimit(shared.settings, memberId, 2);
  }

  /**
   * 排队原因写进派活记录、任务中心那件、带任务编号的通知：派活回执的 record.reason 和 task_wait
   * 当场看得到为什么没起会话、要用户做什么，不再只是一句「排队中」（t1963：额度闸门挡下的活一声不响）。
   */
  function noteQueuedReason(config, text, kind) {
    const taskId = str(config?.taskId);
    if (taskId === '') return;
    const memberId = str(config?.memberId, DEFAULT_MEMBER_ID);
    // 派活记录：dispatch_task 的回执里 record.reason 就来自这里。
    let record = shared.state.dispatchRecords.find(
      (item) => str(item?.['taskId']) === taskId && str(item?.['memberId']) === memberId,
    );
    if (record === undefined) {
      record = recordDispatchPlan(shared.state, {
        taskId,
        memberId,
        model: str(config?.model),
        effort: normalizeEffort(config?.effort),
        ruleId: '',
        queued: true,
        reasons: [],
      });
    }
    const reasons = Array.isArray(record['reasons']) ? record['reasons'] : [];
    if (!reasons.includes(text)) reasons.push(text);
    record['reasons'] = reasons;
    record['reason'] = reasons.join('；');
    record['queued'] = true;
    // 任务中心那件写明为什么还没起：右栏点开就看得到。
    const mirror = [...shared.centerMirror.values()].find((item) => item.taskId === taskId);
    const center = shared.centerOf();
    if (mirror !== undefined && center !== null && typeof center['note'] === 'function') {
      try {
        center['note'](shared.DISPATCHER_ACTOR, { taskId, kind, text });
      } catch {
        // 记不上也照发通知：通知带任务编号，等这件的 task_wait 一样醒得来。
      }
    }
    // 带任务编号发通知：只等这件的人当场醒，理由原文一并送到。
    shared.notices.emitNotice(kind, text, [], taskId);
  }

  /** 到上限就留排队并提示；提示里的数字来自设置，文案不写死 2。 */
  async function tryDispatch(config, prompt) {
    const memberId = str(config.memberId, DEFAULT_MEMBER_ID);
    // 每轮先清掉「Magpie 挡的」记号：只有真被 Magpie 挡下才重新记上，派出去或被别的原因挡都不算。
    config['magpieBlocked'] = false;
    const duty = dutyOf(config);
    if (duty[memberId] === false) {
      shared.state.deferredDispatches.delete(config.taskId);
      shared.notices.emitNotice('duty_blocked', '点名的成员不在岗，这次没有派活');
      return false;
    }
    // 休息时段里不派新活：先排着，每 30 秒那一拍会再试，休完就派出去。
    const restUntil = restingUntil(memberId);
    if (restUntil !== null) {
      shared.state.deferredDispatches.set(config.taskId, { config, prompt });
      if (config['resting'] !== true) {
        config['resting'] = true;
        noteQueuedReason(
          config,
          restMessage(shared.membersHealth.memberLabel(memberId), restUntil),
          'rest',
        );
        emitTimelineNotice(
          config.sessionId,
          memberId,
          restBlockedMessage(shared.membersHealth.memberLabel(memberId), restUntil),
          { kind: 'rest', memberId, until: restUntil },
        );
      }
      return false;
    }
    config['resting'] = false;
    if (shared.membersHealth.quotaBlocked(memberId)) {
      shared.state.deferredDispatches.set(config.taskId, { config, prompt });
      if (config['quotaBlocked'] !== true) {
        config['quotaBlocked'] = true;
        const label = shared.membersHealth.memberLabel(memberId);
        const resetAt = shared.membersHealth.quotaResetAtOf(memberId, Date.now());
        const when =
          typeof resetAt === 'number' && Number.isFinite(resetAt)
            ? `（额度重置于 ${new Date(resetAt).toLocaleString('zh-CN', { hour12: false })}）`
            : '';
        noteQueuedReason(
          config,
          `${label} 的额度有问题，这件先排队没起会话${when}：等额度重置后接着派，或现在用 task_edit 换人派`,
          'quota_blocked',
        );
      }
      return false;
    }
    config['quotaBlocked'] = false;
    const limit = limitOf(memberId);
    if (countRunningSessions(shared.state.runningSessions, memberId) >= limit) {
      shared.state.deferredDispatches.set(config.taskId, { config, prompt });
      if (config['limited'] !== true) {
        config['limited'] = true;
        noteQueuedReason(
          config,
          concurrencyMessage(shared.membersHealth.memberLabel(memberId), limit),
          'concurrency',
        );
        emitTimelineNotice(
          config.sessionId,
          memberId,
          concurrencyBlockedMessage(shared.membersHealth.memberLabel(memberId), limit),
          { kind: 'concurrency', memberId, limit },
        );
      }
      return false;
    }
    config['limited'] = false;
    // 走 Magpie 的成员先探一下 Magpie 开没开：连不上就留着排队，不白白起一条会话再烧成卡住。
    // 取地址是异步的（读风的设置），所以这一件先同步从待派队列撤下来：等地址这段时间里，
    // 别的拍子读队列、发状态都不会再把它当排队的件派一遍。真被 Magpie 挡下再放回去。
    shared.state.deferredDispatches.delete(config.taskId);
    const magpieAddress = await shared.membersHealth.magpieAddressFor(memberId, config);
    if (magpieAddress !== '' && (await shared.membersHealth.magpieDown(magpieAddress))) {
      config['magpieBlocked'] = true;
      shared.state.deferredDispatches.set(config.taskId, { config, prompt });
      // 排着要说清为什么：不然派活方回执里只有一句排队、任务中心那件也看不出在等什么。
      noteQueuedReason(
        config,
        `${shared.membersHealth.memberLabel(memberId)} 走的 Magpie 连不上，这件先排队没起会话：Magpie 开起来后自动接着派`,
        'magpie_down',
      );
      // 放回队列也照发一次状态：刚才撤下来时界面上的排队列表已经少了这一件。
      shared.stateEmit.emitState();
      shared.membersHealth.scheduleMagpieRetry?.();
      return false;
    }
    try {
      await startAndPrompt(config, prompt);
    } catch (error) {
      // 起不来（Marvis 没启动、连不上、题目投不进去）：当场记失败、把中心那件放回队里，
      // 不把任务留在「在做」里干等看门狗。
      failMemberStart(config, memberId, error);
      return false;
    }
    return true;
  }

  /** 一个会话关闭后，把这家被挡下的任务按原顺序补派出去。 */
  async function drainDeferred(memberId) {
    if (shared.shutdownOrphans.isStoppingForShutdown()) return;
    for (const [taskId, deferred] of [...shared.state.deferredDispatches]) {
      if (deferred.config.memberId !== memberId) {
        continue;
      }
      // 不在岗的成员照旧排着：tryDispatch 遇 duty 为 false 会把这件从待派队列删掉，等它回岗再说。
      if (dutyOf(deferred.config)[memberId] === false) {
        continue;
      }
      if (!(await tryDispatch(deferred.config, deferred.prompt))) {
        // 这一件被挡住只是它自己的事，后面那几件照排。
        continue;
      }
      shared.state.deferredDispatches.delete(taskId);
    }
  }

  /**
   * 别的插件服务给的 MCP 启动配置：command、参数、环境变量照搬；
   * 插件没装、关着、服务还没起来、形状不对就是 null，不报错也不挡派活。
   */
  function serviceLaunch(serviceName, key) {
    let service = undefined;
    const reflect = shared.ctx['reflect'];
    if (isRecord(reflect) && typeof reflect['get'] === 'function') {
      try {
        service = reflect['get'](serviceName);
      } catch {
        service = undefined;
      }
    }
    if (service === undefined) {
      try {
        service = shared.ctx[serviceName];
      } catch {
        service = undefined;
      }
    }
    if (!isRecord(service)) return null;
    let launch;
    try {
      launch = service[key];
    } catch {
      return null;
    }
    if (!isRecord(launch)) return null;
    const command = typeof launch['command'] === 'string' ? launch['command'] : '';
    const args = Array.isArray(launch['args'])
      ? launch['args'].filter((item) => typeof item === 'string')
      : [];
    if (command === '' || (args[0] ?? '') === '') return null;
    return { command, args, env: isRecord(launch['env']) ? { ...launch['env'] } : {} };
  }

  /** 连接器插件给的 Gemini MCP 启动配置（connectorLaunch）。 */
  function geminiConnectorLaunch() {
    return serviceLaunch(shared.GEMINI_SERVICE, 'connectorLaunch');
  }

  /**
   * 「我的资源」插件的只读「查资源」工具：插件开着就给 mcpLaunch，关掉后回 null，新起的会话就不挂。
   * 入口文件在插件自己的文件夹里，随插件一起装，不另查在不在。
   */
  function myResourcesMcpServer() {
    if (typeof shared.MY_RESOURCES_SERVICE !== 'string') return null;
    const launch = serviceLaunch(shared.MY_RESOURCES_SERVICE, 'mcpLaunch');
    return launch === null ? null : { name: MY_RESOURCES_MCP_NAME, ...launch };
  }

  /**
   * 画布插件的「画布」工具：成员能列、读、改画布。工具进程经基座的事件口连回画布插件，
   * 所以和派活自己的工具一样补上基座地址和口令；插件关掉后回 null，新起的会话就不挂。
   */
  function canvasMcpServer(port, token) {
    if (typeof shared.CANVAS_SERVICE !== 'string' || port === '' || token === '') return null;
    const launch = serviceLaunch(shared.CANVAS_SERVICE, 'mcpLaunch');
    if (launch === null) return null;
    return {
      name: CANVAS_MCP_NAME,
      ...launch,
      env: { ...launch.env, FENG_BASE_PORT: port, FENG_BASE_TOKEN: token },
    };
  }

  /**
   * 连接器入口文件在不在：插件服务端不能直接碰 fs，走 shared.ctx.fs 异步查一次、按入口路径缓存结论。
   * 查不到（没服务、越界、文件不在）一律当没有。
   */
  const geminiEntryReady = new Map();

  async function refreshGeminiEntry() {
    const launch = geminiConnectorLaunch();
    if (launch === null) {
      geminiEntryReady.clear();
      return;
    }
    const entry = launch.args[0];
    try {
      geminiEntryReady.set(
        entry,
        (await shared.ctx.fs({ readonlyAllow: [entry] }).exists(entry)) === true,
      );
    } catch {
      geminiEntryReady.set(entry, false);
    }
  }

  /** 挂给成员和主会话的那一项：入口文件确认在才给；这一拍还没查到就先不挂，查到后下一次就带上。 */
  function geminiMcpServer() {
    const launch = geminiConnectorLaunch();
    if (launch === null) return null;
    if (geminiEntryReady.get(launch.args[0]) !== true) {
      void refreshGeminiEntry();
      return null;
    }
    return { name: 'gemini', ...launch };
  }

  function mcpServersFor(payload, prompt = '') {
    const port = str(payload?.['basePort'], process.env['FENG_BASE_PORT'] ?? '');
    const token = str(payload?.['baseToken'], process.env['FENG_BASE_TOKEN'] ?? '');
    const role = shared.taskMcpRoleOf(payload);
    const executor = role === 'executor';
    // 主会话（群里被设为主会话的成员）和管家群里的风（指挥）：拿完整的调度工具，身份交给任务中心认。
    const scheduler = role === 'scheduler';
    // 管家群里的风是管家：多给它读日志、跑体检、改设置（要你确认）这些修复工具，卡挂在这个会话里。
    const butler =
      payload?.['groupId'] === BUTLER_GROUP_ID && str(payload?.['memberId']) === 'feng';
    const servers = [
      {
        name: shared.state.mcpServerName,
        command: process.execPath,
        args: [join(shared.resources.pluginDir, 'mcp', 'server.mjs')],
        env: {
          FENG_BASE_PORT: port,
          FENG_BASE_TOKEN: token,
          // 任务中心派出去的会话只当辅助蜂群：工具只剩看任务卡、报卡住、报一声还在做；
          // 指挥拿全表，风命令行按 FENG_TASK_ROLE 拼指挥规矩，对话编号交给任务中心认。
          ...(executor || scheduler
            ? {
                FENG_TASK_ROLE: role,
                FENG_MEMBER_ID: str(payload?.['memberId']),
                FENG_SESSION_ID: str(payload?.['sessionId']),
                ...(scheduler ? { FENG_CONVERSATION_ID: str(payload?.['conversationId']) } : {}),
              }
            : {}),
          ...(butler
            ? {
                FENG_BUTLER_TOOLS: '1',
                FENG_SESSION_ID: str(payload?.['sessionId']),
                FENG_CONVERSATION_ID: str(payload?.['conversationId']),
              }
            : {}),
        },
      },
    ];
    // 群聊里直接对话的成员、主会话、管家都经连接器用 Gemini；任务中心派出去的辅助蜂群不挂，省内存。
    if (!executor) {
      const gemini = geminiMcpServer();
      if (gemini !== null) servers.push(gemini);
      // 派活前先查用户手上有哪些订阅和权益：只读工具，和 Gemini 一样不给辅助蜂群挂。
      const myResources = myResourcesMcpServer();
      if (myResources !== null) servers.push(myResources);
      // 画布：用户在提示词里附了画布块，成员要能读那几块、按要求改；辅助蜂群不挂。
      const canvas = canvasMcpServer(port, token);
      if (canvas !== null) servers.push(canvas);
    }
    // 卡里写了 DeepWiki（标题、目标、步骤、补充都会进 prompt 或 text）的，起会话时接上；
    // 没写的不接，已有同名项不重复加。规则看的是这张卡本身，不是随包配置。
    const cardText = [str(payload?.['title']), str(payload?.['text']), str(prompt)].join('\n');
    if (
      /deepwiki/iu.test(cardText) &&
      !servers.some((item) => item.name === DEEPWIKI_SERVER.name)
    ) {
      servers.push({ ...DEEPWIKI_SERVER });
    }
    // 状态里亮出来的是主脑那一份；辅助蜂群那份只给它自己的会话，不盖掉主脑的。
    if (!executor && !scheduler) setMcpServers(shared.state, servers);
    return servers;
  }

  /**
   * 用户给风选的模型（基座内存里的那份）：管家群里的风先用管家那一位，没选再用风这个成员的；
   * 都没选或取不到就是 null，风走默认。
   */
  function fengModelLaunch(role = 'feng') {
    try {
      const service = shared.ctx[FENG_MODEL_LAUNCH_SERVICE];
      if (typeof service?.get !== 'function') return null;
      const own = service.get(role) ?? null;
      return own ?? (role === 'butler' ? (service.get('feng') ?? null) : null);
    } catch {
      return null;
    }
  }

  /** 这张卡照的任务中心那件：按编号找，没编号就按会话号找；没挂中心返回 null。 */
  function centerCardTaskOf(config) {
    const center = shared.centerOf();
    if (center === null) return null;
    const found = shared.centerTaskOf(center, str(config['taskId']));
    if (isRecord(found)) return found;
    if (typeof center['view'] !== 'function') return null;
    try {
      const sessionId = str(config['sessionId']);
      return (
        (center['view']()?.tasks ?? []).find(
          (item) =>
            isRecord(item) && isRecord(item['claim']) && item['claim']?.['sessionId'] === sessionId,
        ) ?? null
      );
    } catch {
      return null;
    }
  }

  /**
   * startAndPrompt 拼卡首规矩用的范围：中心里找得到这件就按中心的只读/写范围，找不到按 config 带上算，再没有就当有写范围。
   * center 表示这件挂在任务中心上：卡首不加「只用 git commit … 提交」那句，受影响单测那句写成「交回前」，
   * 由任务中心验收后自己提交并回（卡尾 RULES 第 2 条写的是不要提交）；经 dispatch_task 直派、没挂中心的照旧加提交那句。
   */
  function cardRuleScopeOf(config) {
    const found = centerCardTaskOf(config);
    const centerWriteScope =
      isRecord(found) && Array.isArray(found['writeScope']) ? found['writeScope'] : null;
    return {
      center: isRecord(found),
      readOnly: (isRecord(found) && found['readOnly'] === true) || config.readOnly === true,
      writeScope:
        centerWriteScope ?? (Array.isArray(config.writeScope) ? config.writeScope : ['*']),
    };
  }

  /**
   * 发卡前核字段：只核挂在任务中心上的那件（卡首规矩照它写，中心字段才作数）；
   * 没挂中心的是经 dispatch_task 直派，写范围和怎么验在发布那一步已经核过，占位怎么验只给它用。
   * 中心那件非只读却没写范围、或没写怎么验，就不发卡，别让成员照着空范围整仓做。
   */
  function centerCardFieldProblemOf(config) {
    const found = centerCardTaskOf(config);
    if (!isRecord(found)) return '';
    const missing = [];
    if (found['readOnly'] !== true) {
      const scope = Array.isArray(found['writeScope']) ? found['writeScope'] : [];
      if (scope.length === 0) missing.push('改哪些文件（只读的活写 readOnly）');
    }
    if (str(found['verify']) === '') missing.push('怎么验');
    return missing.length === 0 ? '' : `任务写得不够清楚，不能发卡：缺${missing.join('、')}`;
  }

  /** 等成员回话多久：默认 100 秒（Marvis 拉起窗口最多等一分钟），单测经 resources 调小。 */
  const startAckTimeoutMs = shared.durationFromResources('startAckTimeoutMs', 100_000);

  /**
   * 成员自己拉起会话、不发进程的（Marvis 这类，成员定义里写了 startAck）：派活要等它回话，
   * 收到带对话编号的在跑帧才算题目真的投出去了，核实过才算进行中。
   */
  function memberNeedsStartAck(memberId) {
    const members = shared.registry();
    if (members === null || typeof members['get'] !== 'function') return false;
    try {
      return members.get(memberId)?.['startAck'] === true;
    } catch {
      return false;
    }
  }

  /**
   * 等成员确认这一件真的开始了：收到带对话编号的在跑帧就通过；
   * 成员报起不来（attention 里 reason 是 aborted）当场带着原因失败，并标上 handled——
   * 那条 attention 自己已经记过失败、把任务放回队里，调用方不再记第二笔。
   * 到点没回话按没起来算，不把任务挂在「在做」里干等。
   */
  function waitMemberStartAck(sessionId) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let timer = null;
      const stops = [];
      const finish = (error) => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        for (const stop of stops) {
          try {
            stop();
          } catch {
            // 监听已经没了
          }
        }
        if (error === null) resolve();
        else reject(error);
      };
      stops.push(
        shared.ctx.on(ACP_STATE_EVENT, (payload) => {
          const record = isRecord(payload) ? payload : {};
          if (str(record['sessionId']) !== sessionId) return;
          const state = isRecord(record['state']) ? record['state'] : {};
          // 收到题目才算：带对话编号的在跑帧。
          if (str(record['status']) === 'running' && str(state['conversationId']) !== '') {
            finish(null);
          }
        }),
      );
      stops.push(
        shared.ctx.on(MEMBER_ATTENTION_EVENT, (payload) => {
          const record = isRecord(payload) ? payload : {};
          if (str(record['sessionId']) !== sessionId) return;
          if (str(record['reason']) !== 'aborted') return;
          const text = [str(record['title']), str(record['body'])]
            .filter((item) => item !== '')
            .join('：');
          const error = new Error(text === '' ? '成员没起来' : text);
          error['memberStartHandled'] = true;
          finish(error);
        }),
      );
      timer = globalThis.setTimeout(() => {
        finish(new Error('没回话，会话没起来'));
      }, startAckTimeoutMs);
      timer?.unref?.();
    });
  }

  /**
   * 成员没起来：当场记一笔派活失败（dispatch_task 的回执据此回 failed 带原因）、把中心那件放回队里、
   * 会话标成已关让出名额，不留在「在做」里干等看门狗。attention 那条路已经收过口的不再记第二笔。
   */
  function failMemberStart(config, memberId, error) {
    const sessionId = str(config.sessionId);
    sessionsGivenMemory.delete(sessionId);
    shared.emitAcp('close', { sessionId, memberId });
    // 报 aborted 那条路已经记过失败，但名额要在这里放：先标已关再返回，
    // 别让等回话时收到 abort 的会话一直挂在「在做」里占着成员名额。
    upsertRunningSession(shared.state, { sessionId, memberId, status: 'closed' });
    shared.stateEmit.emitState();
    if (isRecord(error) && error['memberStartHandled'] === true) return;
    const detail = error instanceof Error ? error.message : String(error ?? '');
    const reason = detail === '' ? '没起来，没拿到原因' : detail;
    shared.sessions.forgetSessionAlive(sessionId);
    // 会话登记也一并撤掉：没起来的会话没有进程，留着下次启动会被当成还在跑。
    shared.sessions.forgetSession(sessionId);
    const mirror = shared.centerMirror.get(sessionId);
    const taskId = mirror === undefined ? str(config.taskId) : mirror.taskId;
    if (mirror !== undefined) shared.centerMirror.delete(sessionId);
    recordDispatchFailure(shared.state, { taskId, memberId, reasons: [reason] });
    const center = shared.centerOf();
    if (center !== null && mirror !== undefined) {
      const putBack = center['reassign']?.(shared.SCHEDULER_ACTOR, { taskId, memberId: '' });
      if (putBack?.ok !== true) {
        shared.mirror.noteCenterStep(
          center,
          taskId,
          mirror.title,
          'dispatch_reassign_failed',
          `放回队里没成：${str(putBack?.error, '没回应')}`,
        );
      }
    }
    const fieldBlocked = isRecord(error) && error['fieldBlocked'] === true;
    shared.notices.emitNotice(
      fieldBlocked ? 'dispatch_rules_blocked' : 'center_lost',
      fieldBlocked
        ? `这件不发卡：${detail}`
        : `${shared.membersHealth.memberLabel(memberId)} 没起来，这件放回队里：${reason}`,
      [],
      taskId,
    );
  }

  /**
   * 派活起的会话在小组里落成一段对话：起会话前先按任务标题把这段对话开好，左栏一眼分得清是哪件活。
   * 群聊里点名派的（带 conversationId）回话落回发话的那段，不另开；已经有的对话由群服务原样留着。
   */
  function openRequesterConversation(config, prompt = '') {
    if (str(config?.conversationId) !== '') return;
    const sessionId = str(config?.sessionId);
    const taskTitle = str(config?.title);
    if (sessionId === '' || taskTitle === '') return;
    shared.ctx.emit(shared.GROUPS_COMMAND_EVENT, {
      op: 'openDispatchSession',
      sessionId,
      taskTitle,
      // 派给成员的原话（不带派活卡和规则）：对话里记成用户这边的一句。
      ...(str(prompt).trim() === '' ? {} : { prompt: str(prompt) }),
      ...(str(config?.groupId) === '' ? {} : { groupId: str(config.groupId) }),
      // G3：派出会话记下执行成员和所属主会话（派活方会话号），群服务据此标成派出会话。
      ...(str(config?.memberId) === '' ? {} : { memberId: str(config.memberId) }),
      ...(str(config?.requesterConversationId) === ''
        ? {}
        : { mainSessionId: str(config.requesterConversationId) }),
      at: Date.now(),
    });
  }

  async function startAndPrompt(config, prompt) {
    if (shared.shutdownOrphans.isStoppingForShutdown()) return;
    // 发卡前核一遍挂中心的那件：字段不齐不发卡，也不塞一张范围为空的卡给成员。
    const cardFieldProblem = centerCardFieldProblemOf(config);
    if (cardFieldProblem !== '') {
      const blocked = new Error(cardFieldProblem);
      blocked['fieldBlocked'] = true;
      throw blocked;
    }
    const memberId = str(config.memberId, DEFAULT_MEMBER_ID);
    // 成员自己拉起会话的（Marvis）：先把等回话的耳朵挂上再发话，免得回帧比监听先到。
    const startAck = memberNeedsStartAck(memberId)
      ? waitMemberStartAck(str(config.sessionId))
      : null;
    const scope = cardRuleScopeOf(config);
    const projectRules = await projectRulesFor(config);
    const cardText = await cardWithRules(memberId, prompt, {
      projectRules,
      cwd: config.cwd,
      exists: (path) => shared.ctx.fs({ readonlyAllow: [config.cwd] }).exists(path),
      readOnly: scope.readOnly,
      writeScope: scope.writeScope,
      center: scope.center,
    });
    // 起会话前核一次入口文件：连接器没装好或被删了就不挂，别让成员带个起不来的 MCP。
    if (str(config?.['mcpRole']) !== 'executor') await refreshGeminiEntry();
    const servers = mcpServersFor(config, prompt);
    const logFile =
      shared.fileFor(config.logFile, memberId) ||
      (typeof config.logFile === 'string' ? config.logFile : '');
    const pidFile =
      shared.fileFor(config.pidFile, memberId) ||
      (typeof config.pidFile === 'string' ? config.pidFile : '');
    const members = shared.registry();
    if (memberId === shared.FENG_MEMBER_ID && members !== null) {
      const role = config.groupId === BUTLER_GROUP_ID ? 'butler' : 'feng';
      const effort = normalizeEffort(config.effort);
      // 话和会话编号经 ACP 交给风，启动配置里只有它用哪个模型、哪档思考。
      shared.registerFengMember(members, () => ({
        env: {
          ...fengModelEnv(fengModelLaunch(role)),
          ...fengMemoryEnv(),
          ...(effort === '' ? {} : { [FENG_THINKING_LEVEL_ENV]: effort }),
        },
      }));
    }
    // 发话前给在工作副本里干活的成员打检查点：标签记第几轮；打不上不挡活。
    shared.worktrees.checkpointBeforePrompt(config);
    openRequesterConversation(config, prompt);
    shared.emitAcp('start', {
      sessionId: config.sessionId,
      // 派活刚起的会话，会话号是派活的编号，不是成员的旧会话：直接新建，别先 load/resume 卡住。
      createNewSession: true,
      memberId,
      allowSubSessions: config.allowSubSessions === true,
      logFile,
      pidFile,
      mcpServers: servers,
      // 成员自己也挡并发（Marvis 插件），交给它同一个上限，两边不会一个放一个挡。
      limit: limitOf(memberId),
      ...(typeof config.cwd === 'string' && config.cwd !== '' ? { cwd: config.cwd } : {}),
      ...shared.withDraftMode(shared.launchOverridesFor(config, memberId), config, memberId),
    });
    shared.sessions.noteSessionStarted(config);
    // 会话清理插件据此把帮手会话记进清理清单；只报这一拍，不改下面发话和等回话的流程。
    shared.ctx.emit(DISPATCH_SESSION_RECORD_EVENT, {
      type: DISPATCH_SESSION_RECORD_EVENT,
      pluginId: shared.PLUGIN_ID,
      memberId,
      sessionId: str(config.sessionId),
      // 群会话号只从 config 带过来；任务中心派的活没带，就写空串。
      groupSessionId: str(config.conversationId),
      taskId: str(config.taskId),
      cwd: typeof config.cwd === 'string' ? config.cwd : '',
      at: Date.now(),
    });
    // 同一条成员会话只在头一件活带规则和记忆：后面接着在这条会话里做的，成员早读过，不再塞一遍。
    const firstText = sessionsGivenMemory.has(config.sessionId)
      ? null
      : firstMessageWithMemory(config, memberId, cardText);
    sessionsGivenMemory.add(config.sessionId);
    shared.emitAcp('prompt', {
      sessionId: config.sessionId,
      memberId,
      text: cardText,
      ...(firstText === null ? {} : { firstText }),
    });
    if (startAck !== null) {
      // 核实会话真起来了、题目真投进去了；没起来就在这一处抛给调用方，不把它当进行中。
      await startAck;
    }
    // 起了会话就挂上静默探测的按需定时器：没有会话时它是空的，不占周期。
    shared.armSessionScan();
  }

  /**
   * 这件活落在项目工作台登记的哪个项目里：先看任务带的目标仓库，在工作副本里做的看副本出自哪个仓库，
   * 都没有再看工作目录。项目插件没开、没登记、查出错都回 null，卡首不加项目规矩。
   */
  async function projectRulesFor(config) {
    const registry = projectsRegistry();
    if (!isRecord(registry) || typeof registry['rulesForPath'] !== 'function') return null;
    const cwd = str(config?.cwd);
    let target = str(config?.repoPath);
    if (target === '' && cwd !== '') {
      const row = shared.worktrees?.worktreeRowForCwd?.(cwd);
      target = isRecord(row) ? str(row['repoPath']) : '';
    }
    if (target === '') target = cwd;
    if (target === '') return null;
    try {
      const rules = await registry['rulesForPath'](target);
      return isRecord(rules) ? rules : null;
    } catch {
      return null;
    }
  }

  /** 项目工作台的登记清单服务；项目插件没装、没起来就是 undefined。装载不按依赖排，运行时再取。 */
  function projectsRegistry() {
    const reflect = shared.ctx['reflect'];
    if (isRecord(reflect) && typeof reflect['get'] === 'function') {
      try {
        const service = reflect['get'](PROJECTS_REGISTRY_SERVICE);
        if (service !== undefined && service !== null) return service;
      } catch {
        // 没登记：下面直接取一次。
      }
    }
    try {
      return shared.ctx[PROJECTS_REGISTRY_SERVICE];
    } catch {
      return undefined;
    }
  }

  /** 这次运行里已经带过规则和记忆的成员会话（应用重启后，头一件活会再带一次）。 */
  const sessionsGivenMemory = new Set();

  /**
   * 记忆插件拼的新对话第一条（勾了「新对话带上规则」就带规则，再带群记忆、成员私有记忆）。
   * 装载顺序不按依赖排，运行时经 reflect 再取一次；记忆插件关着、取不到或什么都没带上，就是 null，照发原话。
   */
  /** 记忆插件给派活用的那份服务；记忆插件没装、没起来就是 undefined。 */
  function memoryComposeService() {
    let service = undefined;
    const reflect = shared.ctx['reflect'];
    if (isRecord(reflect) && typeof reflect['get'] === 'function') {
      try {
        service = reflect['get'](MEMORY_COMPOSE_SERVICE);
      } catch {
        service = undefined;
      }
    }
    if (service === undefined) {
      try {
        service = shared.ctx[MEMORY_COMPOSE_SERVICE];
      } catch {
        service = undefined;
      }
    }
    return service;
  }

  /**
   * 交给风这个成员的「我的」：里面的「技能」进它的技能索引，「MCP」里打开着的接给它。
   * 还没接上记忆文件夹、记忆插件没起来就什么都不带，风照旧只用自带的。
   */
  function fengMemoryEnv() {
    const service = memoryComposeService();
    if (!isRecord(service) || typeof service['homeDir'] !== 'function') return {};
    let home;
    try {
      home = str(service['homeDir']());
    } catch {
      return {};
    }
    if (home === '') return {};
    return {
      [EXTRA_SKILL_DIRS_ENV]: join(home, MEMORY_SKILLS_DIR_NAME),
      [USER_MCP_DIR_ENV]: join(home, MEMORY_MCP_DIR_NAME),
    };
  }

  function firstMessageWithMemory(config, memberId, prompt) {
    const service = memoryComposeService();
    if (!isRecord(service) || typeof service['firstMessage'] !== 'function') return null;
    try {
      const text = service['firstMessage']({
        groupId: str(config.groupId),
        memberId,
        taskText: prompt,
        sessionId: str(config.sessionId),
      });
      return typeof text === 'string' && text !== '' ? text : null;
    } catch {
      return null;
    }
  }

  /**
   * 派活规则服务；规则插件和派活插件的装载顺序不按依赖排序，所以运行时经 reflect 再取一次。
   * 没有或不能用时返回 null，调用方照旧按请求里的成员和模型派活。
   */
  function dispatchRulesService() {
    const { ctx } = shared;
    let service = undefined;
    const reflect = ctx['reflect'];
    if (isRecord(reflect) && typeof reflect['get'] === 'function') {
      try {
        service = reflect['get'](DISPATCH_RULES_SERVICE);
      } catch {
        service = undefined;
      }
    }
    if (service === undefined) {
      try {
        service = ctx[DISPATCH_RULES_SERVICE];
      } catch {
        service = undefined;
      }
    }
    return isRecord(service) && typeof service['plan'] === 'function' ? service : null;
  }

  return {
    dutyOf,
    restingUntil,
    centerDuty,
    emitTimelineNotice,
    limitOf,
    tryDispatch,
    drainDeferred,
    geminiConnectorLaunch,
    refreshGeminiEntry,
    geminiMcpServer,
    myResourcesMcpServer,
    mcpServersFor,
    fengModelLaunch,
    centerCardTaskOf,
    cardRuleScopeOf,
    centerCardFieldProblemOf,
    memberNeedsStartAck,
    waitMemberStartAck,
    failMemberStart,
    startAndPrompt,
    memoryComposeService,
    fengMemoryEnv,
    firstMessageWithMemory,
    dispatchRulesService,
  };
}

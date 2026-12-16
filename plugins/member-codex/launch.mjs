/**
 * Codex 成员适配：headless 启动参数、登录体检、额度识别的解析逻辑。
 *
 * 参数与体检命令按官方文档核对（出处见 docs/功能/member-codex.json）：
 *   - CLI reference: https://developers.openai.com/codex/cli/reference/
 *
 * 本模块不执行任何命令、不读取任何登录文件、不碰配置目录。
 * 命令一律交给注入的 executor；测试注入假执行器。
 */

export const MEMBER_ID = 'codex';

/**
 * 思考档：经启动参数 -c model_reasoning_effort=… 下发（buildLaunchArgs 的 effort 选项）。
 * 取值按官方配置说明写的 minimal、low、medium、high、xhigh；xhigh 只有部分模型认，模型不认时由 codex 自己报错。
 * 选「不思考」发最低的 minimal（不同模型认不认 none 说法不一，不冒险发）；选 max 发 xhigh。
 */
export const THINKING = Object.freeze({
  key: 'effort',
  levels: Object.freeze(['minimal', 'low', 'medium', 'high', 'xhigh']),
});

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 生成 codex exec 的 headless 启动参数。续接走 exec resume [SESSION_ID]。 */
export function buildLaunchArgs(options = {}) {
  const hasSession = typeof options.sessionId === 'string' && options.sessionId !== '';
  const args = hasSession
    ? ['exec', 'resume', options.sessionId, '--json', '--skip-git-repo-check']
    : ['exec', '--json', '--skip-git-repo-check'];
  if (typeof options.model === 'string' && options.model !== '') {
    // 既有写法保留：headless 默认参数继续用 --model，老调用不受影响。
    args.push('--model', options.model);
  }
  if (typeof options.overrideModel === 'string' && options.overrideModel !== '') {
    // 单次覆盖按任务卡用 -m；官方 CLI reference 把 --model 与 -m 列为同一个覆盖参数。
    // 出处：https://developers.openai.com/codex/cli/reference/
    args.push('-m', options.overrideModel);
  }
  if (typeof options.effort === 'string' && options.effort !== '') {
    // -c key=value 是一次性配置覆盖；官方 config reference 列出 model_reasoning_effort。
    // 出处：https://developers.openai.com/codex/cli/reference/
    //      https://developers.openai.com/codex/config-reference/
    args.push('-c', `model_reasoning_effort=${options.effort}`);
  }
  if (typeof options.sandbox === 'string' && options.sandbox !== '') {
    args.push('--sandbox', options.sandbox);
  }
  if (typeof options.askForApproval === 'string' && options.askForApproval !== '') {
    args.push('--ask-for-approval', options.askForApproval);
  }
  if (typeof options.developerInstructions === 'string' && options.developerInstructions !== '') {
    // developer_instructions 这个键官方配置文档有；但官方只举过 "-c log_dir=..." 的例子，
    // "-c 搭配 developer_instructions" 的写法未经官方示例核实。
    args.push('-c', `developer_instructions=${options.developerInstructions}`);
  }
  return args;
}

/** 代码生成配置用的环境：不设置全局禁用变量，记忆由 developer_instructions 逐会话注入。 */
export function buildLaunchEnv() {
  return {};
}

/** 登录体检命令：codex login status（exit 0 表示已登录）。 */
export function buildAuthStatusArgs() {
  return ['login', 'status'];
}

/** 解析 codex login status 的输出；文本里出现 not logged in 或 exit 1 都视为未登录。 */
export function parseAuthStatus(stdout, exitCode = 0) {
  const text = typeof stdout === 'string' ? stdout.trim() : '';
  const notLoggedIn = /not logged in/i.test(text);
  const loggedIn = exitCode === 0 && !notLoggedIn;
  let mode = null;
  if (loggedIn && text !== '') {
    const firstLine = text.split('\n')[0];
    mode = typeof firstLine === 'string' && firstLine.trim() !== '' ? firstLine.trim() : null;
  }
  return { loggedIn, mode, raw: text };
}

/** 用注入的执行器跑登录体检。 */
export async function checkAuth(executor) {
  const result = await executor(buildAuthStatusArgs());
  return parseAuthStatus(result.stdout, result.exitCode);
}

/**
 * 额度识别：从 codex exec --json 的事件流里提取 token 用量。
 * 事件形如 { type: 'turn.completed', usage: { input_tokens, cached_input_tokens, output_tokens } }。
 */
export function parseQuota(events = []) {
  const list = Array.isArray(events) ? events : [];
  let input = 0;
  let cached = 0;
  let output = 0;
  let found = false;
  for (const event of list) {
    if (!isRecord(event)) {
      continue;
    }
    const type = typeof event.type === 'string' ? event.type : '';
    const usage = isRecord(event.usage) ? event.usage : null;
    if (usage !== null && (type === 'turn.completed' || 'input_tokens' in usage)) {
      found = true;
      if (typeof usage.input_tokens === 'number') {
        input = usage.input_tokens;
      }
      if (typeof usage.cached_input_tokens === 'number') {
        cached = usage.cached_input_tokens;
      }
      if (typeof usage.output_tokens === 'number') {
        output = usage.output_tokens;
      }
    }
  }
  // rate_limits 两档滚动额度：秒时间戳换成毫秒，窗口分钟数认 300/10080 两档。
  const quotaEvents = [];
  for (const event of list) {
    if (!isRecord(event) || !isRecord(event.rate_limits)) {
      continue;
    }
    for (const bucket of [event.rate_limits.primary, event.rate_limits.secondary]) {
      if (!isRecord(bucket)) {
        continue;
      }
      const minutes = bucket.window_minutes;
      const window = minutes === 300 ? 'five_hour' : minutes === 10080 ? 'weekly' : null;
      const seconds = bucket.resets_at;
      if (window === null || typeof seconds !== 'number' || !Number.isFinite(seconds)) {
        continue;
      }
      const quotaEvent = {
        type: 'quota',
        window,
        resetAt: seconds * 1000,
        source: 'auto_status',
      };
      const usedPercent = bucket.used_percent;
      if (typeof usedPercent === 'number' && Number.isFinite(usedPercent)) {
        quotaEvent.usedPercent = usedPercent;
      }
      quotaEvents.push(quotaEvent);
    }
  }
  return {
    found,
    inputTokens: input,
    cachedInputTokens: cached,
    outputTokens: output,
    totalTokens: input + cached + output,
    quotaEvents,
  };
}

/** 用注入的执行器跑额度识别（登录体检 + 事件流用量）。 */
export async function checkQuota(executor, events = []) {
  const auth = await checkAuth(executor);
  return { auth, quota: parseQuota(events) };
}

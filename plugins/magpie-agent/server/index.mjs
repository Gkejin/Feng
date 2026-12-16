/**
 * Magpie 换模型插件：装载时在风的家里写好「Magpie插件」文件夹，用户在 Magpie 里导入后风出现在它的智能体列表；
 * 同时看着风设置的模型一段：旧版写成的 Anthropic 格式改成 OpenAI 格式，被改过就留一行日志。
 */
import { join } from 'node:path';
import { clearInterval, setInterval } from 'node:timers';
import { fileURLToPath } from 'node:url';
import { ensureMagpieAgentPlugin } from '../files.mjs';
import { SNAPSHOT_FILE, WATCH_INTERVAL_MS, createFengSettingsGuard } from '../feng-settings.mjs';

const PLUGIN_ID = 'magpie-agent';

/** 风的家：和风自己一样，设了 FENG_HOME 就用它，否则是仓库里的 apps/风/。 */
function fengHome() {
  return process.env.FENG_HOME ?? fileURLToPath(new URL('../../../apps/风/', import.meta.url));
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

export default async function apply(ctx, resources) {
  const home = fengHome();
  const log = (level, message) => {
    try {
      ctx.emit('plugin/log', { type: 'plugin/log', pluginId: PLUGIN_ID, level, message });
    } catch {
      // 日志发不出去不影响干活
    }
  };
  const homeFs = ctx.fs({ allow: [home] });
  try {
    await ensureMagpieAgentPlugin(homeFs, home);
  } catch (error) {
    // 写不进去不挡风打开；设置页点「复制位置」时壳会说文件夹不在。
    log('warn', `Magpie 插件文件夹没写成：${messageOf(error)}`);
  }

  const dataDir = typeof resources?.dataDir === 'string' ? resources.dataDir.trim() : '';
  const guard = createFengSettingsGuard({
    fs: homeFs,
    ...(dataDir === '' ? {} : { dataFs: ctx.fs(), snapshotPath: join(dataDir, SNAPSHOT_FILE) }),
    fengHome: home,
    log,
  });
  let checking = false;
  const check = async () => {
    if (checking) return;
    checking = true;
    try {
      await guard.check();
    } catch (error) {
      log('warn', `风设置没看成：${messageOf(error)}`);
    } finally {
      checking = false;
    }
  };
  await check();
  // Magpie 在自己的进程里写风的设置，风收不到通知：隔一会儿看一眼。
  const timer = setInterval(() => void check(), WATCH_INTERVAL_MS);
  timer.unref?.();

  // 写出去的文件留着：用户的 Magpie 已经导入了它，关掉本插件只是不再重写、不再看设置。
  return () => {
    clearInterval(timer);
  };
}

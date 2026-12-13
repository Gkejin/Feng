/** M9 派活插件：状态发射与节流——派活状态发给界面、停摆进出补发一次、跑一轮中心派活（从 server/index.mjs 的 apply 闭包里拆出来的一块）。 */
import { viewState } from '../state.mjs';
import { quotaView } from './members-health.mjs';

/**
 * 建状态发射与节流这块：emitState 把派活状态发成 dispatch/state，停摆只在进出时补发（没变就不发），
 * tickCenter 跑一轮中心派活、跑完看停摆进没进出没出。
 * shared 是各块共用的东西（ctx、resources、state、跟着块走的可变数据、还没拆成块的公共动作），
 * 见 plugins/dispatch/README.md「服务端怎么拆块」。块之间互相调用一律在调用时经 shared 取。
 */
export function createStateEmit(shared) {
  function emitState(extra = null) {
    shared.ctx.emit(shared.DISPATCH_STATE_EVENT, {
      type: shared.DISPATCH_STATE_EVENT,
      pluginId: shared.PLUGIN_ID,
      state: {
        ...viewState(shared.state),
        ...(extra === null ? {} : extra),
        stall: shared.centerDispatcher?.stall() ?? null,
        quotaWindows: quotaView(),
        skipped: (shared.centerDispatcher?.skipped() ?? shared.state.skipped)
          .slice(0, shared.SKIPPED_STATE_LIMIT)
          .map((item) => ({ ...item })),
        selfRelease: shared.selfRelease.view(),
        // 诊断用：意外退出计数（任务收口后清零），用例据此核对没有只加不删。
        unexpectedExits: shared.sessions.unexpectedExitSnapshot(),
      },
    });
  }

  /** 上一回报出去的停摆（空串表示没停摆）：停摆是 tick 末尾才定的，进出时各补发一次状态。 */
  let lastStallKey = '';

  function stallKeyOf(item) {
    const stall = item ?? null;
    return stall === null ? '' : `${stall.since}|${stall.reason}`;
  }

  /**
   * 跑一轮任务中心派活，再看停摆进没进出没出：state 的停摆只由派活那边在每轮末尾定，
   * 这一轮没派出件、也没新记的没派原因时没人发状态，所以进出停摆时这里补发一次，停摆没变就不发。
   */
  function reportStall() {
    const key = stallKeyOf(shared.centerDispatcher?.stall?.());
    if (key === lastStallKey) return;
    lastStallKey = key;
    emitState();
  }

  function tickCenter() {
    if (shared.centerDispatcher === null) return Promise.resolve();
    return Promise.resolve()
      .then(() => shared.centerDispatcher.tick())
      .finally(reportStall);
  }

  return { emitState, reportStall, tickCenter };
}

const PANEL_TEXT = '示例面板已就绪';

/**
 * 示例插件服务端：所有外部资源都走内核下发的 resources 入口，
 * 卸载时由内核逆序收回（定时器、端口、文件句柄、界面元素、服务名）。
 */
export default async function apply(ctx, resources) {
  resources.provide('samplePanel', { text: PANEL_TEXT });
  resources.slot.inject('sidebar', () => undefined);

  const logPath = `${resources.dataDir}/panel.log`;
  const log = await resources.file.open(logPath);
  const listener = await resources.net.listen('127.0.0.1', 0);
  await log.write(`ready port=${listener.port}\n`);

  resources.timer.setInterval(() => {
    log.write('tick\n').catch(() => undefined);
  }, 400);

  ctx.effect(() => {
    const stopPing = ctx.on('sample/ping', () => {
      log.write('ping\n').catch(() => undefined);
    });
    return () => {
      stopPing();
    };
  }, 'sample-panel:listener');

  // M4-隔4：prepare-dispose 逆序执行 effect 时写一次性标记，证明写盘在回包前完成。
  ctx.effect(
    () => async () => {
      const marker = await resources.file.open(`${resources.dataDir}/stopped.marker`);
      await marker.write('stopped\n');
      marker.dispose();
    },
    'sample-panel:stop-marker',
  );

  // M3 壳侧假事件源：基座把壳的 plugin:event 打到这两个事件，插件转成带插件 id 的 WS 事件。
  ctx.effect(() => {
    const stopNotify = ctx.on('sample/notify', (payload) => {
      const data = payload && typeof payload === 'object' ? payload : {};
      ctx.emit('notify/test', {
        type: 'notify/test',
        pluginId: 'sample-panel',
        title: typeof data.title === 'string' && data.title !== '' ? data.title : '任务完成',
        body: typeof data.body === 'string' && data.body !== '' ? data.body : '示例任务已完成',
        taskComplete: data.taskComplete === true,
      });
    });
    const stopActivity = ctx.on('sample/member-activity', (payload) => {
      const data = payload && typeof payload === 'object' ? payload : {};
      ctx.emit('member/activity', {
        type: 'member/activity',
        pluginId: 'sample-panel',
        memberId:
          typeof data.memberId === 'string' && data.memberId !== ''
            ? data.memberId
            : 'sample-member',
        active: data.active === true,
      });
    });
    return () => {
      stopNotify();
      stopActivity();
    };
  }, 'sample-panel:shell-events');
}

// hot reload server probe

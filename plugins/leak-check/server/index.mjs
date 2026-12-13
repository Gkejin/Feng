/**
 * M4-主 卸载验收插件：装载时申请端口、文件句柄、定时器和事件监听各一份，
 * 把端口与资源计数写进 dataDir 的状态文件；prepare-dispose 逆序回收后写停止标记。
 * verify:leak 每轮装卸后据此数五项读数，必须回到装载前。
 */
export default async function apply(ctx, resources) {
  // 验收专用插件：只有 verify:leak 显式开启时才申请资源，避免常规装载把它当业务插件。
  if (process.env['FENG_LEAK_CHECK'] !== '1') {
    return;
  }

  const statePath = `${resources.dataDir}/state.json`;
  const ticksPath = `${resources.dataDir}/ticks.log`;

  const listener = await resources.net.listen('127.0.0.1', 0);
  const state = await resources.file.open(statePath);
  const ticks = await resources.file.open(ticksPath);

  const stopPing = ctx.on('leak-check/ping', () => {
    ticks.write('ping\n').catch(() => undefined);
  });
  const timer = resources.timer.setInterval(() => {
    ticks.write('tick\n').catch(() => undefined);
  }, 200);

  await state.write(`${JSON.stringify({ ok: true, port: listener.port, pid: process.pid })}\n`);

  ctx.effect(
    () => () => {
      stopPing();
      timer.dispose();
      listener.dispose();
      ticks.dispose();
      state.dispose();
    },
    'leak-check:resources',
  );

  ctx.effect(
    () => async () => {
      const marker = await resources.file.open(`${resources.dataDir}/stopped.marker`);
      await marker.write('stopped\n');
      marker.dispose();
    },
    'leak-check:stop-marker',
  );
}

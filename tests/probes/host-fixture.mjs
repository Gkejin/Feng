// 宿主进程 fixture（M4-隔3 单测用）：模拟 plugins/plugin-host/main.ts 的 IPC 协议，
// 用可控的坏行为验基座的超时、崩溃重拉、事件序号与优雅关停，不真的吃满内存。
import process from 'node:process';

// 字面量与 contracts 里的常量一一对应，避免 fixture 子进程依赖构建产物。
const HOST_EVENT = 'host/event';
const HOST_READY = 'host/ready';
const HOST_REQUEST = 'host/request';
const HOST_RESPONSE = 'host/response';

function arg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? (process.argv[index + 1] ?? '') : '';
}
const pluginId = arg('--plugin-id') || 'probe';
// 单测把行为模式编码在 --server-entry 里（真实运行时那里是插件入口路径）。
const mode = arg('--server-entry') || 'ok';

function send(message) {
  process.send(message);
}

function reply(requestId, result) {
  send({ type: HOST_RESPONSE, pluginId, requestId, ok: true, payload: result });
}

send({ type: HOST_READY, pluginId, pid: process.pid });

let seq = 0;
// 隔5 日志链探针：插件日志走 host/event，基座按 pluginId 归口、过 log.ts 脱敏出口。
function pluginLog(text, level = 'info') {
  if (mode !== 'logging') {
    return;
  }
  seq += 1;
  send({
    type: HOST_EVENT,
    pluginId,
    seq,
    event: 'plugin/log',
    payload: { level, text },
  });
}
if (mode === 'events') {
  // ready 后立即发 1、2、4（漏 3），让基座验序号断裂并重订阅。
  for (const value of [1, 2, 4]) {
    seq = value;
    send({ type: HOST_EVENT, pluginId, seq, event: 'probe/tick', payload: { value } });
  }
}
// 父通道断开（基座或测试进程已退出）时自己退出，不留后台进程。
process.on('disconnect', () => {
  process.exit(0);
});
process.on('message', (message) => {
  if (message === null || typeof message !== 'object' || message.type !== HOST_REQUEST) {
    return;
  }
  const { requestId, channel, payload } = message;
  if (channel === 'start') {
    pluginLog('装载完成');
    reply(requestId, { pluginId, ok: true });
    return;
  }
  if (channel === 'invoke') {
    const inner = payload ?? {};
    if (inner.channel === 'ping') {
      reply(requestId, { pluginId, ok: true, pid: process.pid });
    } else if (inner.channel === 'resources') {
      reply(requestId, { pluginId, counts: { timer: 1, total: 1 } });
    } else if (inner.channel === 'echo') {
      reply(requestId, inner.payload);
    } else if (inner.channel === 'hang') {
      // 不回包：让 RPC 超时。
      return;
    } else if (inner.channel === 'loop') {
      // 同步死循环：宿主自己占死，基座靠超时+kill 收场。
      // 最多忙等 15 秒，防测试异常时残留。
      const busyUntil = Date.now() + 15000;
      while (Date.now() < busyUntil) {
        /* 故意卡住 */
      }
    } else if (inner.channel === 'crash') {
      // 模拟 OOM / 崩溃退出：基座应只重拉该插件，别的宿主不受影响。
      pluginLog('崩溃前留痕', 'error');
      process.exit(2);
    } else {
      reply(requestId, { pluginId, ok: true, channel: inner.channel });
    }
    return;
  }
  if (channel === 'ctx:resubscribe') {
    reply(requestId, { resubscribed: true, seq });
    return;
  }
  if (channel === 'prepare-dispose') {
    if (mode === 'stubborn') {
      // 故意不理 prepare-dispose：基座应在约定时间后强杀并记「未优雅退出」。
      return;
    }
    pluginLog('停止写盘完成');
    reply(requestId, { pluginId, graceful: true });
    return;
  }
  process.send({
    type: HOST_RESPONSE,
    pluginId,
    requestId,
    ok: false,
    error: { code: 'NO_SUCH_SERVICE', message: `宿主不认识通道：${channel}` },
  });
});

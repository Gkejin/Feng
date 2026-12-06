import type { IncomingMessage } from 'node:http';
import type { Server } from 'node:http';
import {
  parsePluginCommand,
  TOKEN_HEADER,
  type AnyPluginCommand,
  type CommandFailure,
  type PluginClientEntry,
  type PluginCommand,
  type PluginEvent,
  type SettingsView,
} from '@feng/contracts';
import { WebSocketServer } from 'ws';
import { MAX_WS_PAYLOAD_BYTES, inspectRequestSource } from './request-guard';
import { tokensMatch } from './token';

export const BASE_EVENTS_PATH = '/events';

export interface PluginSocketBridge {
  snapshot(): readonly PluginClientEntry[];
  onCommand(command: AnyPluginCommand): void;
}

export function attachWebSocket(
  server: Server,
  token: string,
  bridge?: PluginSocketBridge,
): WebSocketServer {
  const webSocketServer = new WebSocketServer({
    server,
    path: BASE_EVENTS_PATH,
    // 单条消息上限 64KB：超了 ws 按协议断开（1009），不在这里自己攒内存。
    maxPayload: MAX_WS_PAYLOAD_BYTES,
    // 升级前先按 HTTP 那条同样的规矩查来源：Host、Origin 不对就拒，省得被跨站页面连上来。
    // 再比口令，口令比较走常量时间；8.23 的 ws 见回调收两个参数就走异步校验这条路。
    verifyClient: (
      info: { req: IncomingMessage },
      done: (verified: boolean, code?: number, message?: string) => void,
    ) => {
      const source = inspectRequestSource(info.req);
      if (source !== null) {
        done(false, 403, source);
        return;
      }
      if (!tokensMatch(info.req.headers[TOKEN_HEADER], token)) {
        done(false, 401, 'unauthorized');
        return;
      }
      done(true);
    },
  });
  webSocketServer.on('connection', (socket) => {
    // 超限断开、客户端半途掉线都会走 socket 的 error，接住它，别让事件没人听变成进程级未捕获异常。
    socket.on('error', () => undefined);
    if (bridge === undefined) {
      return;
    }
    socket.send(
      JSON.stringify({ type: 'plugins:state', requestId: null, plugins: bridge.snapshot() }),
    );
    socket.on('message', (data: Buffer | string) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(data.toString()) as unknown;
      } catch {
        return;
      }
      const command = parsePluginCommand(parsed);
      if (command !== null) {
        bridge.onCommand(command);
      }
    });
  });
  return webSocketServer;
}

export function broadcastPluginState(
  webSocketServer: WebSocketServer,
  plugins: readonly PluginClientEntry[],
  requestId: string | null = null,
  error?: CommandFailure,
): void {
  const payload = JSON.stringify({
    type: 'plugins:state',
    requestId,
    plugins,
    ...(error === undefined ? {} : { error }),
  });
  for (const client of webSocketServer.clients) {
    client.send(payload);
  }
}

export function broadcastSettingsChange(
  webSocketServer: WebSocketServer,
  view: SettingsView,
  requestId: string | null = null,
): void {
  const payload = JSON.stringify({ type: 'settings/changed', requestId, view });
  for (const client of webSocketServer.clients) {
    client.send(payload);
  }
}

export function broadcastPluginEvent(webSocketServer: WebSocketServer, event: PluginEvent): void {
  const payload = JSON.stringify(event);
  for (const client of webSocketServer.clients) {
    client.send(payload);
  }
}

export { parsePluginCommand };

export type { PluginCommand };

export function closeWebSocketServer(webSocketServer: WebSocketServer): void {
  for (const client of webSocketServer.clients) {
    client.terminate();
  }
  webSocketServer.close();
}

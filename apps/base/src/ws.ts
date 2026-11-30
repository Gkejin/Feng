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
import { MAX_WS_PAYLOAD_BYTES } from './request-guard';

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
    verifyClient: (info: { req: IncomingMessage }) => info.req.headers[TOKEN_HEADER] === token,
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

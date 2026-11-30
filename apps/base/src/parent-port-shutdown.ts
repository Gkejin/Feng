import { isShutdownMessage } from '@feng/contracts';

export interface ParentPortLike {
  on(event: 'message', listener: (messageEvent: { data: unknown }) => void): unknown;
  off(event: 'message', listener: (messageEvent: { data: unknown }) => void): unknown;
}

export function watchParentPortForShutdown(
  port: ParentPortLike,
  onShutdown: () => void,
): () => void {
  const listener = (messageEvent: { data: unknown }): void => {
    if (isShutdownMessage(messageEvent.data)) {
      onShutdown();
    }
  };
  port.on('message', listener);
  return () => {
    port.off('message', listener);
  };
}

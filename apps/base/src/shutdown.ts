import type { Server } from 'node:http';

export function createShutdownHandler(
  server: Server,
  exit: (code: number) => void,
  beforeClose: () => void | Promise<void> = () => undefined,
): () => Promise<void> {
  return async () => {
    await beforeClose();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    exit(0);
  };
}

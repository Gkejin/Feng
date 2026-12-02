#!/usr/bin/env node
import { resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { createBridge } from './bridge.mjs';
import { loadOrCreateToken, parseConfig } from './config.mjs';
import { startStdio } from './mcp.mjs';

export async function main() {
  const config = parseConfig();
  const token = loadOrCreateToken(config.saveDir);
  const bridge = await createBridge({ ...config, token });
  const server = await startStdio(bridge);
  const stop = () => {
    void server
      .close()
      .catch(() => undefined)
      .finally(() => {
        void bridge
          .close()
          .catch(() => undefined)
          .finally(() => process.exit(0));
      });
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  return { bridge, server };
}

const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main().catch((error) => {
    process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n');
    process.exitCode = 1;
  });
}

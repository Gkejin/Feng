// 应用外的探针服务：只起真正的基座 HTTP 服务（带设置路由），不拉 Electron，
// 让 PowerShell 探针从进程外面去打它。端口与口令都由外部传入，不落盘。
import { mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import process from 'node:process';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { startBaseServer } = require('../../apps/base/dist/http.js');
const { openStore, createSettingsService } = require('../../packages/store/dist/index.js');

const token = process.env['PROBE_TOKEN'];
if (typeof token !== 'string' || token.length === 0) {
  process.stderr.write('缺少 PROBE_TOKEN\n');
  process.exit(2);
}

const dataDir = mkdtempSync(join(tmpdir(), 'pa-probe-'));
const store = openStore(join(dataDir, 'settings.db'));
const settings = createSettingsService(store);
const started = await startBaseServer(token, undefined, undefined, {
  settings,
  snapshotDir: join(dataDir, 'snapshots'),
});
process.stdout.write(`PORT=${started.port}\n`);

process.on('SIGTERM', () => {
  process.exit(0);
});

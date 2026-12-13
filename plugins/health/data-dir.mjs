/** 数据目录读写探针：只碰插件自己的 dataDir，失败时把原始结果和后果话术分开返回。 */
import { join } from 'node:path';
import process from 'node:process';

import { dataDirFailureSummary } from './check.mjs';

function rawDetail(error) {
  return error instanceof Error ? error.message : String(error);
}

export function createDataDirProbe(ctx, resources) {
  const dataDir =
    typeof resources?.dataDir === 'string' && resources.dataDir !== '' ? resources.dataDir : null;
  return async () => {
    if (dataDir === null) {
      return {
        ok: false,
        detail: '体检没拿到数据目录路径',
        summary: '体检没拿到数据目录路径',
        unavailable: true,
      };
    }
    if (typeof ctx?.fs !== 'function') {
      return {
        ok: false,
        detail: '基座没给文件访问口',
        summary: '基座没给文件访问口',
        unavailable: true,
      };
    }
    const fs = ctx.fs();
    if (typeof fs?.writeText !== 'function' || typeof fs?.readText !== 'function') {
      return {
        ok: false,
        detail: '受控文件口不支持读写',
        summary: '受控文件口不支持读写',
        unavailable: true,
      };
    }
    const probePath = join(
      dataDir,
      '.health-probe-' + String(process.pid) + '-' + String(Date.now()) + '.tmp',
    );
    try {
      await fs.writeText(probePath, 'ok');
      if ((await fs.readText(probePath)) !== 'ok') {
        return { ok: false, detail: '写入后读回的内容不一致', summary: '写入后读回的内容不一致' };
      }
      return { ok: true, detail: '写读都通', path: dataDir };
    } catch (error) {
      return { ok: false, detail: rawDetail(error), summary: dataDirFailureSummary(error) };
    } finally {
      if (typeof fs.remove === 'function') {
        try {
          await fs.remove(probePath, { recursive: false, force: true });
        } catch {
          // 探针文件删不掉也不影响本次结论；文件名带 pid 和时间戳，不会覆盖数据。
        }
      }
    }
  };
}

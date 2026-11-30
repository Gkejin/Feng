/**
 * 独立进程宿主 exec.run 探针插件：apply 时跑一条短命令并把结果 emit 给基座，
 * 再起一条长命令并把 PID 写进 dataDir，供卸载回收验证。
 */
import process from 'node:process';
import { join } from 'node:path';

export default function apply(ctx, resources) {
  void (async () => {
    const short = await resources.exec.run(process.execPath, [
      '--eval',
      "process.stdout.write('out');process.stderr.write('err');process.exit(5)",
    ]);
    ctx.emit('probe/exec-result', short);

    const pidFile = join(resources.dataDir, 'long.pid');
    const long = resources.exec.run(process.execPath, [
      '--eval',
      `require('node:fs').writeFileSync(${JSON.stringify(pidFile)},String(process.pid));setTimeout(()=>{},30000)`,
    ]);
    void long;
  })();
}

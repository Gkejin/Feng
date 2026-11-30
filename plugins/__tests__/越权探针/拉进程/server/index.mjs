// M4-安1 越权探针三：直接 import node:child_process，装载前解析器中途抛 AppError。
import { spawn } from 'node:child_process';

void spawn;
export default async function apply() {
  // 真要拉进程时才会调用，但越权在 import 阶段已经被拦下。
}

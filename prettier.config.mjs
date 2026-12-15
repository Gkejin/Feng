// 格式配置的正本在 config/.prettierrc。这里只转一手：直接跑 `prettier`（编辑器插件、npx prettier）
// 不带 --config 时只认根目录的配置文件名；没有它就按默认的 80 宽、双引号把文件改乱（2026-12-01 改乱过 70 多份测试）。
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';

export default JSON.parse(readFileSync(new URL('./config/.prettierrc', import.meta.url), 'utf8'));

// 单测配置的正本在 config/vitest.config.ts。这里只转一手：在仓库根直接敲 `npx vitest run`
// 不带 --config 时，vitest 只认根目录的这个文件名；没有它就按默认规则把 tests/e2e、.cache 里的
// Playwright 脚本也当单测收进来，报出几百个假失败（2026-12-15 又踩一次）。
// 顺带挡一手：没给文件过滤又没设 FENG_ALL_UNITS=1 就报错退出，免得算出空清单时把全部单测跑一遍
// （scripts/vitest-all-guard.mjs）。
import { assertUnitFilter } from './scripts/vitest-all-guard.mjs';

assertUnitFilter();

export { default } from './config/vitest.config';

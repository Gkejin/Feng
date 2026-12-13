// M4-安1 越权探针二：ctx.db(scope) 未用本插件前缀，必须在装载阶段被拒。
export default async function apply(ctx) {
  ctx.db({ tablePrefix: 'shared_' });
}

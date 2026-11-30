// M4-安1 越权探针一：ctx.fs(scope) 解析到隔壁插件目录，必须在装载阶段被拒。
export default async function apply(ctx) {
  await ctx.fs().readText('../别的插件/secret.txt');
}

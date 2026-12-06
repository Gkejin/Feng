export interface MechanismNumber {
  name: string;
  value: number;
  file: string;
  line: number;
  comment: string;
  duration: boolean;
}

export interface MechanismNumberCheck {
  ok: boolean;
  expected: string;
  actual: string | null;
  message: string;
}

/** 生成结果在仓库里的位置。 */
export const OUT_FILE: string;

/** 取声明上方紧挨着的注释，只留第一句。lines 用零起算，index 是声明所在行。 */
export function firstCommentSentence(lines: readonly string[], index: number): string;

/** 只算 + - * / %、括号和数字字面量（含下划线、小数、科学计数法）；算不出或除零返回 null。 */
export function evaluateExpression(expression: string): number | null;

/** 名字或注释带 MS、TIMEOUT、TTL、INTERVAL 的就是毫秒数值。 */
export function isDurationName(name: string, comment: string): boolean;

/** 毫秒值换成秒、分钟、小时；普通数字按原值写。 */
export function formatHumanValue(value: number, duration: boolean): string;

/** 扫 apps/、plugins/、packages/ 下符合规则的大写常量，路径用正斜杠。 */
export function collectMechanismNumbers(repoRoot: string): MechanismNumber[];

/** 生成整份数值总表。 */
export function renderMechanismNumbers(repoRoot: string): string;

/** 写出数值总表，返回目标路径。 */
export function writeMechanismNumbers(repoRoot: string, outputPath?: string): string;

/** 对比仓库里的数值总表和当前生成结果；缺文件或内容不同都算不通过。 */
export function checkMechanismNumbers(repoRoot: string, outputPath?: string): MechanismNumberCheck;

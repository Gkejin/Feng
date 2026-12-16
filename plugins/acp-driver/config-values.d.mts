/** 下拉项的全部可选值；不是下拉或没报可选值回 null。 */
export function selectValuesOf(option: unknown): string[] | null;
/** 不是思考档或成员认得就原样回；思考档不认挑最接近的；挑不出来回 null。 */
export function fitConfigValue(configId: string, option: unknown, value: string): string | null;

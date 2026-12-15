/**
 * 成员问你问题（ACP 的 elicitation/create，表单写法照 MCP 的 requestedSchema）：
 * 把表单拆成签条上画得出来的几栏，再把你填的、选的核一遍，交回成员。驱动和界面用同一份。
 *
 * 认的写法：字符串（可带 enum / enumNames 当选项）、数字、整数、是非；字符串数组带 enum 当多选。
 * x-feng-other 为 true 时选项外还能自己写一句（Claude 的提问工具都带一个「其他」）。
 * x-feng-recommended 标推荐项：单个选项值或一组选项值；x-feng-descriptions 给每个选项一句说明。
 */

export interface QuestionOption {
  readonly value: string;
  readonly label: string;
  readonly description?: string;
  /** 成员推荐的选项，卡片上标「推荐」。 */
  readonly recommended?: boolean;
}

export interface QuestionField {
  /** 表单里的字段名，答案按它交回。 */
  readonly name: string;
  readonly title: string;
  readonly description?: string;
  readonly kind: 'text' | 'number' | 'integer' | 'boolean' | 'choice';
  readonly options?: readonly QuestionOption[];
  /** 多选：答案是一组选项。 */
  readonly multiple?: boolean;
  /** 选项外还能自己写一句。 */
  readonly allowOther?: boolean;
  readonly required: boolean;
  readonly defaultValue?: string | number | boolean | readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function optionsOf(
  source: Record<string, unknown>,
  recommended: ReadonlySet<string>,
): QuestionOption[] {
  const values = Array.isArray(source['enum']) ? source['enum'].map(String) : [];
  const names = Array.isArray(source['enumNames']) ? source['enumNames'].map(String) : [];
  const descriptions = Array.isArray(source['x-feng-descriptions'])
    ? source['x-feng-descriptions'].map(String)
    : [];
  return values.map((value, index) => ({
    value,
    label: names[index] ?? value,
    ...(descriptions[index] !== undefined && descriptions[index] !== ''
      ? { description: descriptions[index] }
      : {}),
    ...(recommended.has(value) ? { recommended: true } : {}),
  }));
}

/** 推荐项可以写在字段上，也可以写在多选的 items 上；一个值或一组值都认。 */
function recommendedOf(...sources: Record<string, unknown>[]): Set<string> {
  const picked = new Set<string>();
  for (const source of sources) {
    const raw = source['x-feng-recommended'];
    for (const value of Array.isArray(raw) ? raw : [raw]) {
      if (typeof value === 'string' || typeof value === 'number') picked.add(String(value));
    }
  }
  return picked;
}

/** 表单 → 签条上的几栏；看不懂的字段照文字框处理，不丢。 */
export function questionFieldsFrom(schema: unknown): QuestionField[] {
  const record = isRecord(schema) ? schema : {};
  const properties = isRecord(record['properties']) ? record['properties'] : {};
  const required = new Set(Array.isArray(record['required']) ? record['required'].map(String) : []);
  return Object.entries(properties).map(([name, raw]) => {
    const field = isRecord(raw) ? raw : {};
    const base = {
      name,
      title: text(field['title']) || name,
      ...(text(field['description']) === '' ? {} : { description: text(field['description']) }),
      required: required.has(name),
      ...(field['x-feng-other'] === true ? { allowOther: true } : {}),
    };
    const type = text(field['type']);
    const fallback = field['default'];
    if (type === 'array' && isRecord(field['items']) && Array.isArray(field['items']['enum'])) {
      return {
        ...base,
        kind: 'choice' as const,
        multiple: true,
        options: optionsOf(field['items'], recommendedOf(field, field['items'])),
        ...(Array.isArray(fallback) ? { defaultValue: fallback.map(String) } : {}),
      };
    }
    if (Array.isArray(field['enum'])) {
      return {
        ...base,
        kind: 'choice' as const,
        options: optionsOf(field, recommendedOf(field)),
        ...(typeof fallback === 'string' ? { defaultValue: fallback } : {}),
      };
    }
    if (type === 'boolean') {
      return {
        ...base,
        kind: 'boolean' as const,
        ...(typeof fallback === 'boolean' ? { defaultValue: fallback } : {}),
      };
    }
    if (type === 'number' || type === 'integer') {
      return {
        ...base,
        kind: type,
        ...(typeof fallback === 'number' ? { defaultValue: fallback } : {}),
      };
    }
    return {
      ...base,
      kind: 'text' as const,
      ...(typeof fallback === 'string' ? { defaultValue: fallback } : {}),
    };
  });
}

/**
 * 你填的答案按栏核一遍：必答的没答、数字写成字、选了表外的（又不许自己写）都算不对，给人话原因。
 * 没答的选答栏不交。
 */
export function questionAnswers(
  fields: readonly QuestionField[],
  answers: unknown,
):
  | { readonly ok: true; readonly content: Record<string, unknown> }
  | {
      readonly ok: false;
      readonly reason: string;
    } {
  const given = isRecord(answers) ? answers : {};
  const content: Record<string, unknown> = {};
  for (const field of fields) {
    const value = given[field.name];
    const empty =
      value === undefined ||
      value === null ||
      (typeof value === 'string' && value.trim() === '') ||
      (Array.isArray(value) && value.length === 0);
    if (empty) {
      if (field.required) return { ok: false, reason: `「${field.title}」还没答` };
      continue;
    }
    if (field.kind === 'boolean') {
      if (typeof value !== 'boolean')
        return { ok: false, reason: `「${field.title}」只能答是或否` };
      content[field.name] = value;
      continue;
    }
    if (field.kind === 'number' || field.kind === 'integer') {
      const number = typeof value === 'number' ? value : Number(answerText(value).trim());
      if (!Number.isFinite(number) || (field.kind === 'integer' && !Number.isInteger(number))) {
        return {
          ok: false,
          reason: `「${field.title}」要填${field.kind === 'integer' ? '整数' : '数字'}`,
        };
      }
      content[field.name] = number;
      continue;
    }
    if (field.kind === 'choice') {
      const allowed = new Set((field.options ?? []).map((option) => option.value));
      const picked = (Array.isArray(value) ? (value as unknown[]) : [value]).map((item) =>
        answerText(item).trim(),
      );
      const outside = picked.filter((item) => !allowed.has(item));
      if (outside.length > 0 && field.allowOther !== true) {
        return { ok: false, reason: `「${field.title}」只能从给的选项里挑` };
      }
      content[field.name] = field.multiple === true ? picked : picked[0];
      continue;
    }
    content[field.name] = answerText(value).trim();
  }
  return { ok: true, content };
}

/** 答案里的一个值转成文字：文字、数字、布尔照写，对象和数组算没答成文字，给空串。 */
function answerText(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? String(value)
    : '';
}

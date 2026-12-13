/** 成员回话出错话术的判断结果：model 指设置里的模型服务，quota 指等重置后再发。 */
export interface MemberErrorTextResult {
  text: string;
  model: boolean;
  quota: boolean;
}

export function memberErrorText(input?: unknown): MemberErrorTextResult;

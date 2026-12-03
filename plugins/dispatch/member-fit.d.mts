export const CODE_TASK_MEMBER_ID: string;
export const CODE_TASK_TYPES: readonly string[];
export function isCodeTask(
  task:
    | {
        readonly taskType?: string;
        readonly writeScope?: readonly string[];
        readonly readOnly?: boolean;
      }
    | undefined,
): boolean;
export function memberFitDuty(
  task:
    | {
        readonly taskType?: string;
        readonly writeScope?: readonly string[];
        readonly readOnly?: boolean;
      }
    | undefined,
  options?: {
    readonly memberId?: string;
    readonly memberIds?: readonly string[] | ReadonlySet<string>;
    readonly available?: readonly string[] | ReadonlySet<string> | null;
  },
): Record<string, boolean>;

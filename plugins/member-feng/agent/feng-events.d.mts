export interface FengTurnState {
  spoke: boolean;
  error: string;
  sessionId: string;
  size: number;
  /** 回包里最近写的模型名：换了才再报一次。 */
  model: string;
}

export function createTurnState(): FengTurnState;
export function toolKind(name: unknown): string;
export function toolTitle(name: unknown, rawInput: unknown): string;
export function toolLocations(rawInput: unknown): { readonly path: string }[];
export function translateFengEvent(
  event: unknown,
  turn: FengTurnState,
): { readonly updates: Record<string, unknown>[] };

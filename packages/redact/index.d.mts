export interface SecretRule {
  readonly id: string;
  readonly keywords: readonly string[];
  readonly regex: RegExp;
  readonly secretGroup?: number;
  readonly entropy?: number;
  readonly digitAndLetter?: boolean;
}

export interface SecretHit {
  readonly rule: string;
  readonly start: number;
  readonly end: number;
  readonly length: number;
}

export const RULES: readonly SecretRule[];
export function shannonEntropy(value: string): number;
export function findSecrets(text: string): SecretHit[];
export function redact(text: string): string;

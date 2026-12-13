declare module 'esbuild' {
  export interface BuildFailure {
    errors: {
      text: string;
      location?: { file: string; line: number; column: number };
    }[];
  }
}

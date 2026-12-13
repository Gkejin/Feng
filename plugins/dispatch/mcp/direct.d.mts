/** 风没开时的任务中心直写桥：连不上风时直接把改动写进任务库。 */
export declare function createDirectBridge(options: { dataDir: string }): {
  sendCommand: (command: unknown) => Promise<unknown>;
};

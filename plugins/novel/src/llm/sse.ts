/** 极简 SSE 解析：把字节流切成一条条 data。 */
export async function* readSse(
  body: ReadableStream<Uint8Array>,
  onChunk?: () => void,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  const reader = body.getReader();
  // 有的 fetch 实现中止后不会让正在等待的 read() 结束，这里主动取消。
  const onAbort = () => {
    reader.cancel(signal?.reason).catch(() => undefined);
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  const decoder = new TextDecoder();
  let buf = '';
  let data: string[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (signal?.aborted) throw signal.reason ?? new Error('aborted');
      if (done) break;
      onChunk?.();
      buf += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n')) !== -1) {
        let line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        if (line === '') {
          if (data.length) yield data.join('\n');
          data = [];
        } else if (line.startsWith('data:')) {
          data.push(line.slice(5).replace(/^ /, ''));
        }
        // 其它字段（event、id、注释行）忽略。
      }
    }
    buf += decoder.decode();
    if (buf.startsWith('data:')) data.push(buf.slice(5).replace(/^ /, '').replace(/\r$/, ''));
    if (data.length) yield data.join('\n');
  } finally {
    signal?.removeEventListener('abort', onAbort);
    reader.releaseLock();
  }
}

/**
 * 关停请求入口：入口还没接上时先记一次，接上后补跑；接上后直接跑，重复请求只跑一次。
 */
export interface StopRequest {
  /** 发出一次关停请求；真正执行了入口返回 true，仅记下或重复返回 false。 */
  request(): boolean;
  /** 接上关停入口；补跑了此前记下的请求返回 true，否则返回 false。 */
  attach(handler: () => void): boolean;
}

export function createStopRequest(): StopRequest {
  let handler: (() => void) | null = null;
  let pending = false;
  let fired = false;
  return {
    request() {
      if (fired) {
        return false;
      }
      if (handler === null) {
        pending = true;
        return false;
      }
      fired = true;
      handler();
      return true;
    },
    attach(next) {
      if (handler !== null || fired) {
        return false;
      }
      handler = next;
      if (!pending) {
        return false;
      }
      pending = false;
      fired = true;
      next();
      return true;
    },
  };
}

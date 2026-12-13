/*
 * 风 · Gemini 助手 —— 题目页「当作可见」
 *
 * 风的题目在后台标签页里跑（最小化的窗口、不抢焦点）。页面隐藏时浏览器不跑 requestAnimationFrame，
 * Gemini 靠它的发送和渲染会卡住（2026-12-09 实测：同样的流程有时发得出去，有时题一直停在输入框里）。
 * 这段脚本在页面自己的环境里（MAIN world）、页面脚本之前（document_start）跑，只管风开的题目页：
 * 地址是后台开页时现写的一次性串 #feng-job=<开页时间>-<32 位随机串>，只认十分钟内的串。
 * 用户在历史、补全、书签里翻出来的旧地址，串早过了时效，页面原样不动（t1876 复审）。
 * 只生效一次：扩展重载后这段脚本会在同一页上再跑一遍，见到 data-feng-visible 记号就退出，
 * 免得把「真隐藏」的读数也改掉、兜底从此失效（t1876 复审）。
 * 隐藏时动画回调和空闲回调改用定时器顶上；后台页的定时器被浏览器节流，实际帧率远不到每秒 60 次，
 * 只保证回调会来（t1876 复审）。转回可见或页面卸载时把这些定时器清掉，不留空转。
 */
(function () {
  'use strict';

  // 串的时效：开页到加载完通常几秒，十分钟够慢网，也不至于让历史里的旧地址长期有效。
  // 和 service-worker.js 的 JOB_TOKEN_TTL_MS 对上。
  const TOKEN_TTL_MS = 10 * 60 * 1000;
  const MARK = 'data-feng-visible';
  // 后台开页时现写的格式：<36 进制开页时间>-<32 位十六进制一次性串>，别的写法一律不认。
  const HASH_RE = /^#feng-job=([0-9a-z]{1,10})-([0-9a-f]{32})$/;

  const matched = HASH_RE.exec(String(location.hash || ''));
  if (!matched) return;
  const issuedAt = parseInt(matched[1], 36);
  if (!isFinite(issuedAt) || Math.abs(Date.now() - issuedAt) > TOKEN_TTL_MS) return;

  // 扩展重载后这段脚本会在这页上再跑一遍：已经装过就直接退出。
  try {
    if (document.documentElement && document.documentElement.getAttribute(MARK) === '1') return;
  } catch (e) {
    /* 根元素还没有就照常往下走，留记号那步会再试一次 */
  }

  const proto = Document.prototype;
  const NATIVE_KEY = Symbol.for('feng.pageVisible.native');

  /** 原生 getter 只存一份：重跑时再取，取回来的是上一遍改过的，「真隐藏」就永远读不出来了。 */
  function nativeDescriptor(name) {
    let saved = window[NATIVE_KEY];
    if (!saved) {
      saved = {};
      try {
        window[NATIVE_KEY] = saved;
      } catch (e) {
        /* 存不下就每次现取，下面还有兜底 */
      }
    }
    if (!(name in saved)) {
      try {
        saved[name] = Object.getOwnPropertyDescriptor(proto, name) || null;
      } catch (e) {
        saved[name] = null;
      }
    }
    return saved[name];
  }

  const hiddenDesc = nativeDescriptor('hidden');
  function reallyHidden() {
    try {
      return hiddenDesc && typeof hiddenDesc.get === 'function'
        ? hiddenDesc.get.call(document)
        : false;
    } catch (e) {
      return false;
    }
  }

  function always(name, value) {
    try {
      Object.defineProperty(proto, name, {
        configurable: true,
        get: function () {
          return value;
        },
      });
    } catch (e) {
      /* 改不了就照原样，题照样能跑，只是可能慢 */
    }
  }
  always('visibilityState', 'visible');
  always('hidden', false);
  always('webkitVisibilityState', 'visible');
  always('webkitHidden', false);

  // 后台窗口拿不到焦点：页面问「我有没有焦点」时一律答有，免得它因此不发送。
  try {
    proto.hasFocus = function () {
      return true;
    };
  } catch (e) {
    /* 改不了就照原样 */
  }

  // 兜底定时器：真隐藏时用它顶上动画帧和空闲回调。转回可见、页面卸载时清掉，不留着空转。
  const timers = new Map();
  const idleTimers = new Map();

  function clearFallback() {
    for (const id of timers.values()) clearTimeout(id);
    timers.clear();
    for (const id of idleTimers.values()) clearTimeout(id);
    idleTimers.clear();
  }

  // 页面收不到「切到后台」的通知，就不会因此暂停自己；真转回可见时兜底定时器没用了，清掉。
  document.addEventListener(
    'visibilitychange',
    function (event) {
      event.stopImmediatePropagation();
      if (!reallyHidden()) clearFallback();
    },
    true,
  );
  window.addEventListener('pagehide', clearFallback);

  // 在页面上留个记号（DOM 两边都看得见），内容脚本据此在流水里写明补丁生效了没有。
  try {
    document.documentElement.setAttribute(MARK, '1');
  } catch (e) {
    /* 根元素还没有就不留，流水里会显示「无」 */
  }

  const nativeRaf = window.requestAnimationFrame;
  const nativeCancel = window.cancelAnimationFrame;
  if (typeof nativeRaf !== 'function' || typeof nativeCancel !== 'function') return;
  let seq = 0;
  // 隐藏时用 16 毫秒一轮的定时器顶上，编号取负数，和浏览器自己的编号分开。
  // 后台页的定时器被节流，实际每秒远不到 60 次；这里只保证回调会来，不承诺帧率。
  window.requestAnimationFrame = function (callback) {
    if (!reallyHidden()) return nativeRaf.call(window, callback);
    seq += 1;
    const id = -seq;
    timers.set(
      id,
      setTimeout(function () {
        timers.delete(id);
        try {
          callback(performance.now());
        } catch (error) {
          // 只记日志：在定时器里再抛会变成页面级错误，落到 Gemini 自己的错误处理上。
          console.error('[feng] 动画回调报错', error);
        }
      }, 16),
    );
    return id;
  };
  window.cancelAnimationFrame = function (id) {
    if (timers.has(id)) {
      clearTimeout(timers.get(id));
      timers.delete(id);
      return undefined;
    }
    return nativeCancel.call(window, id);
  };

  // 空闲回调：隐藏的页面里浏览器很少给空闲时段，靠它排队的活会一直等；隐藏时也改用定时器顶上。
  // 一轮 50 毫秒（不是每 1 毫秒空转一次），余量按真跑掉的时间算，用完报 0，不谎报还剩多少。
  const nativeIdle = window.requestIdleCallback;
  const nativeCancelIdle = window.cancelIdleCallback;
  if (typeof nativeIdle !== 'function' || typeof nativeCancelIdle !== 'function') return;
  const IDLE_PERIOD_MS = 50;
  const IDLE_BUDGET_MS = 50;
  let idleSeq = 0;
  window.requestIdleCallback = function (callback, options) {
    if (!reallyHidden()) return nativeIdle.call(window, callback, options);
    idleSeq += 1;
    const id = -idleSeq;
    const requestedAt = performance.now();
    const timeout =
      options && typeof options.timeout === 'number' && isFinite(options.timeout)
        ? options.timeout
        : null;
    idleTimers.set(
      id,
      setTimeout(function () {
        idleTimers.delete(id);
        const started = performance.now();
        try {
          callback({
            didTimeout: timeout !== null && started - requestedAt >= timeout,
            timeRemaining: function () {
              const left = IDLE_BUDGET_MS - (performance.now() - started);
              return left > 0 ? left : 0;
            },
          });
        } catch (error) {
          console.error('[feng] 空闲回调报错', error);
        }
      }, IDLE_PERIOD_MS),
    );
    return id;
  };
  window.cancelIdleCallback = function (id) {
    if (idleTimers.has(id)) {
      clearTimeout(idleTimers.get(id));
      idleTimers.delete(id);
      return undefined;
    }
    return nativeCancelIdle.call(window, id);
  };
})();

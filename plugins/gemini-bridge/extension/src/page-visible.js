/*
 * 风 · Gemini 助手 —— 题目页「当作可见」
 *
 * 风的题目在后台标签页里跑（最小化的窗口、不抢焦点）。页面隐藏时浏览器不跑 requestAnimationFrame，
 * Gemini 靠它的发送和渲染会卡住（2026-12-09 实测：同样的流程有时发得出去，有时题一直停在输入框里）。
 * 这段脚本在页面自己的环境里（MAIN world）、页面脚本之前（document_start）跑，只管风开的题目页
 * （地址带 #feng-job）：页面读到的可见状态一直是「可见」，隐藏时 requestAnimationFrame 改用定时器顶上。
 * 用户自己打开的 Gemini 页面不带这个标记，原样不动。
 */
(function () {
  'use strict';

  if (String(location.hash || '').indexOf('feng-job') === -1) return;

  // 在页面上留个记号（DOM 两边都看得见），内容脚本据此在流水里写明补丁生效了没有。
  try {
    document.documentElement.setAttribute('data-feng-visible', '1');
  } catch (e) {
    /* 根元素还没有就不留，流水里会显示「无」 */
  }

  const proto = Document.prototype;
  const hiddenDesc = Object.getOwnPropertyDescriptor(proto, 'hidden');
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

  // 页面收不到「切到后台」的通知，就不会因此暂停自己。
  document.addEventListener(
    'visibilitychange',
    function (event) {
      event.stopImmediatePropagation();
    },
    true,
  );

  const nativeRaf = window.requestAnimationFrame;
  const nativeCancel = window.cancelAnimationFrame;
  if (typeof nativeRaf !== 'function' || typeof nativeCancel !== 'function') return;
  const timers = new Map();
  let seq = 0;
  // 隐藏时用定时器顶上（约 60 帧每秒），编号取负数，和浏览器自己的编号分开。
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
          setTimeout(function () {
            throw error;
          });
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
  const nativeIdle = window.requestIdleCallback;
  const nativeCancelIdle = window.cancelIdleCallback;
  if (typeof nativeIdle !== 'function' || typeof nativeCancelIdle !== 'function') return;
  const idleTimers = new Map();
  let idleSeq = 0;
  window.requestIdleCallback = function (callback, options) {
    if (!reallyHidden()) return nativeIdle.call(window, callback, options);
    idleSeq += 1;
    const id = -idleSeq;
    idleTimers.set(
      id,
      setTimeout(function () {
        idleTimers.delete(id);
        const started = performance.now();
        try {
          callback({
            didTimeout: false,
            timeRemaining: function () {
              return Math.max(0, 50 - (performance.now() - started));
            },
          });
        } catch (error) {
          setTimeout(function () {
            throw error;
          });
        }
      }, 1),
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

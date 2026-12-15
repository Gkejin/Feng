/*
 * 风 · Gemini 助手 —— 附件上传（页面内容脚本，Gemini 网页版和谷歌搜索 AI 模式共用）
 * manifest 里排在 content.js、ai-mode-content.js 前面装进页面，挂到 globalThis.FengAttach；
 * 同一扩展的内容脚本共用一个隔离环境，后装的脚本看得见它。
 * 流程：按段向后台要附件（后台只给这件自己开的标签页）→ 拼回文件 →
 * 依次试「页面已有的文件框」「粘贴」「拖放」三种交法，看附件卡片冒没冒出来 →
 * 等卡片上的转圈消失再回成功，期间页面报上传失败就当场判失败。
 * 不点「上传文件」按钮：那会弹系统的选文件窗口，后台标签页里没人能点。
 * 页面上附件卡片、转圈、报错的认法集中在下面的 ATTACH_SELECTORS，改版只改这一处；
 * 这些认法只在假页面上测过，真网页上的验证留给本机。
 */
(function () {
  'use strict';

  // 向后台要附件分段的消息类型：和 service-worker.js 的 FILE_CHUNK_REQUEST 同一个值。
  const FILE_CHUNK_REQUEST = 'ask-file-chunk';
  // 要一段最多等这么久：后台就在本机，正常一下就回。
  const CHUNK_REPLY_TIMEOUT_MS = 10000;
  // 一种交法交下去后，等附件卡片冒出来的时间；冒不出来换下一种。
  const ACCEPT_WAIT_MS = 8000;
  // 连接器没给上传时限时的兜底（正常都给，按文件大小算）。
  const DEFAULT_UPLOAD_TIMEOUT_MS = 120000;
  // 轮询间隔。
  const POLL_MS = 200;

  /* ===== 页面认法总表：每条注释说明它对应页面上的哪个东西 ===== */
  const ATTACH_SELECTORS = {
    // 输入框上方/里面的附件卡片：Gemini 的 uploader-file-preview、图片缩略图，AI 模式的附件块
    chip: [
      'uploader-file-preview',
      'uploader-file-preview-container .file-preview-container',
      '.file-preview-container',
      '[data-test-id="file-preview"]',
      '[data-test-id="uploaded-file"]',
      '[data-test-id="uploaded-img"]',
      '.attachment-preview',
      '[data-attachment-id]',
    ],
    // 卡片上的「移除附件」按钮：卡片认法对不上时，按这种按钮的个数算附件数
    removeButton: [
      'button[aria-label*="remove file" i]',
      'button[aria-label*="remove image" i]',
      'button[aria-label*="remove attachment" i]',
      'button[aria-label*="移除文件"]',
      'button[aria-label*="移除图片"]',
      'button[aria-label*="移除附件"]',
      'button[aria-label*="删除文件"]',
      'button[aria-label*="删除图片"]',
      'button[aria-label*="删除附件"]',
    ],
    // 卡片上「还在传」的标记：转圈、进度条、忙碌标记
    uploading: [
      'mat-progress-spinner',
      'mat-spinner',
      '[role="progressbar"]',
      '[aria-busy="true"]',
      '.loading',
      '.uploading',
    ],
    // 页面弹出的提示条：上传失败多半从这里报
    notice: ['mat-snack-bar-container', 'simple-snack-bar', '[role="alert"]', '[role="status"]'],
  };

  // 页面上「上传失败」的说法：卡片上或提示条里出现就当场判失败。
  const UPLOAD_ERROR_RE =
    /(上传失败|无法上传|未能上传|上传出错|不支持(此|该|这种|这个)?(文件|格式|类型)|文件(过大|太大)|超出(了)?(大小|文件大小)?(限制|上限)|upload(ing)?\s+failed|couldn['’]t\s+upload|can['’]t\s+upload|unable\s+to\s+upload|failed\s+to\s+upload|unsupported\s+file|file\s+type\s+(is\s+)?not\s+supported|(file|image)\s+is\s+too\s+large|too\s+large)/i;

  function sleep(ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, ms);
    });
  }

  function norm(s) {
    return String(s || '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function collect(selectors, root) {
    const scope = root || document;
    const out = [];
    for (const sel of selectors) {
      let list = [];
      try {
        list = scope.querySelectorAll(sel);
      } catch (e) {
        list = [];
      }
      for (const el of list) {
        if (el && el.isConnected !== false && out.indexOf(el) === -1) out.push(el);
      }
    }
    return out;
  }

  /** 卡片里套卡片（容器和它里面的卡片都被认出来）只算外层一个。 */
  function outermost(list) {
    return list.filter(function (el) {
      return !list.some(function (other) {
        return other !== el && typeof other.contains === 'function' && other.contains(el);
      });
    });
  }

  function chips() {
    return outermost(collect(ATTACH_SELECTORS.chip));
  }

  /** 页面上现在有几个附件：卡片数和「移除」按钮数取大的那个。 */
  function attachmentCount() {
    return Math.max(chips().length, collect(ATTACH_SELECTORS.removeButton).length);
  }

  /** 还有没有附件在传：卡片里有转圈/进度条/忙碌标记就算在传。 */
  function stillUploading() {
    for (const chip of chips()) {
      if (collect(ATTACH_SELECTORS.uploading, chip).length > 0) return true;
      if (chip.getAttribute && chip.getAttribute('aria-busy') === 'true') return true;
    }
    return false;
  }

  /** 页面报没报上传失败：卡片上和提示条里找失败的说法，命中回那段字，否则回空串。 */
  function uploadErrorText() {
    const places = chips().concat(collect(ATTACH_SELECTORS.notice));
    for (const el of places) {
      const text = norm(el.textContent);
      if (text !== '' && UPLOAD_ERROR_RE.test(text)) return text.slice(0, 60);
    }
    return '';
  }

  /** 向后台要一段：回 base64 串，要不到回 null。 */
  function requestChunk(id, file, seq) {
    return new Promise(function (resolve) {
      let settled = false;
      const done = function (value) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(function () {
        done(null);
      }, CHUNK_REPLY_TIMEOUT_MS);
      try {
        chrome.runtime.sendMessage(
          { type: FILE_CHUNK_REQUEST, id: id, file: file, seq: seq },
          function (resp) {
            // lastError 只在回调里有效：后台不在、没人回都算要不到。
            if (chrome.runtime.lastError) {
              done(null);
              return;
            }
            done(resp && resp.ok === true && typeof resp.data === 'string' ? resp.data : null);
          },
        );
      } catch (e) {
        done(null);
      }
    });
  }

  function decodeBase64(text) {
    const bin = atob(text);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  /** 按清单把附件一段段要回来拼成 File；回 { ok, files } 或 { ok:false, reason }。 */
  async function fetchFiles(id, list) {
    const out = [];
    for (let i = 0; i < list.length; i++) {
      const meta = list[i];
      const parts = [];
      let size = 0;
      for (let seq = 0; seq < meta.chunks; seq++) {
        const data = await requestChunk(id, i, seq);
        if (data === null) {
          return {
            ok: false,
            reason: 'attach-failed：没从扩展后台取到附件「' + meta.name + '」，这件没在跑',
          };
        }
        let bytes;
        try {
          bytes = decodeBase64(data);
        } catch (e) {
          return {
            ok: false,
            reason: 'attach-failed：附件「' + meta.name + '」内容坏了，这件没在跑',
          };
        }
        size += bytes.length;
        parts.push(bytes);
      }
      if (size !== meta.size) {
        return {
          ok: false,
          reason: 'attach-failed：附件「' + meta.name + '」拼回来大小对不上，这件没在跑',
        };
      }
      out.push(new File(parts, meta.name, { type: meta.mime || 'application/octet-stream' }));
    }
    return { ok: true, files: out };
  }

  function makeTransfer(files) {
    const dt = new DataTransfer();
    for (const file of files) dt.items.add(file);
    return dt;
  }

  /** 交法一：页面上已经有文件框（不点按钮）就直接塞进去，再报 change。 */
  function viaFileInput(files) {
    const input = document.querySelector('input[type="file"]');
    if (!input) return false;
    try {
      input.files = makeTransfer(files).files;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    } catch (e) {
      return false;
    }
  }

  /** 交法二：在输入框上粘贴，和用户 Ctrl+V 贴文件一样。 */
  function viaPaste(files, editor) {
    if (!editor) return false;
    try {
      if (typeof editor.focus === 'function') editor.focus();
      const event = new ClipboardEvent('paste', {
        clipboardData: makeTransfer(files),
        bubbles: true,
        cancelable: true,
      });
      editor.dispatchEvent(event);
      return true;
    } catch (e) {
      return false;
    }
  }

  /** 交法三：往输入框上拖放。 */
  function viaDrop(files, editor) {
    if (!editor) return false;
    try {
      const dt = makeTransfer(files);
      for (const type of ['dragenter', 'dragover', 'drop']) {
        editor.dispatchEvent(
          new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }),
        );
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * 等附件卡片冒出来：冒够了回 'all'，冒了一部分回 'some'，一个没冒回 'none'；
   * 期间页面报上传失败回 { error }。
   */
  async function waitAccepted(before, want, until) {
    while (Date.now() < until) {
      const error = uploadErrorText();
      if (error !== '') return { error: error };
      if (attachmentCount() >= before + want) return { state: 'all' };
      await sleep(POLL_MS);
    }
    const now = attachmentCount();
    if (now >= before + want) return { state: 'all' };
    return { state: now > before ? 'some' : 'none', got: Math.max(0, now - before) };
  }

  /**
   * 把附件交给页面并等传完。opts：{ id, files（清单）, uploadTimeoutMs, editor, trace, alive }。
   * alive() 回 false 表示页面已经不对（换站了），当场停。
   * 回 { ok:true } 或 { ok:false, reason }，reason 是「代码：中文说明」。
   */
  async function upload(opts) {
    const id = opts.id;
    const list = Array.isArray(opts.files) ? opts.files : [];
    const trace = typeof opts.trace === 'function' ? opts.trace : function () {};
    const alive =
      typeof opts.alive === 'function'
        ? opts.alive
        : function () {
            return true;
          };
    if (list.length === 0) return { ok: true };
    const limit =
      typeof opts.uploadTimeoutMs === 'number' && opts.uploadTimeoutMs > 0
        ? opts.uploadTimeoutMs
        : DEFAULT_UPLOAD_TIMEOUT_MS;
    const deadline = Date.now() + limit;
    const minutes = Math.max(1, Math.round(limit / 60000));

    const fetched = await fetchFiles(id, list);
    if (!fetched.ok) return fetched;
    trace(id, '附件取齐', '个数=' + fetched.files.length);

    const before = attachmentCount();
    const ways = [
      { name: '文件框', run: viaFileInput },
      { name: '粘贴', run: viaPaste },
      { name: '拖放', run: viaDrop },
    ];
    let accepted = false;
    for (const way of ways) {
      if (!alive()) return { ok: false, reason: 'page-changed' };
      if (!way.run(fetched.files, opts.editor)) continue;
      const result = await waitAccepted(
        before,
        fetched.files.length,
        Math.min(deadline, Date.now() + ACCEPT_WAIT_MS),
      );
      if (result.error) {
        return { ok: false, reason: 'attach-failed：页面提示附件上传失败（' + result.error + '）' };
      }
      trace(id, '交附件', '交法=' + way.name + ' 结果=' + result.state);
      if (result.state === 'all') {
        accepted = true;
        break;
      }
      if (result.state === 'some') {
        return {
          ok: false,
          reason:
            'attach-failed：页面只接住了 ' +
            result.got +
            '/' +
            fetched.files.length +
            ' 个附件，这件没在跑',
        };
      }
    }
    if (!accepted) {
      return {
        ok: false,
        reason: 'attach-unsupported：页面没接住附件（文件框、粘贴、拖放都试过），这件没在跑',
      };
    }

    // 卡片都冒出来了：等转圈消失。
    while (Date.now() < deadline) {
      if (!alive()) return { ok: false, reason: 'page-changed' };
      const error = uploadErrorText();
      if (error !== '') {
        return { ok: false, reason: 'attach-failed：页面提示附件上传失败（' + error + '）' };
      }
      if (attachmentCount() < before + fetched.files.length) {
        return { ok: false, reason: 'attach-failed：附件卡片传到一半没了，这件没在跑' };
      }
      if (!stillUploading()) {
        trace(id, '附件传完', '');
        return { ok: true };
      }
      await sleep(POLL_MS);
    }
    return { ok: false, reason: 'attach-timeout：附件 ' + minutes + ' 分钟没传完，这件没在跑' };
  }

  globalThis.FengAttach = {
    upload: upload,
    attachmentCount: attachmentCount,
    UPLOAD_ERROR_RE: UPLOAD_ERROR_RE,
  };
})();

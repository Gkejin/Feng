import { useCallback, useEffect, useRef, useState } from 'react';
import type { IframePanelDeclaration, ThemePackage } from '@feng/contracts';
import { createPluginBridge } from '../bridge';
import { createHiddenPanelRetainer } from '../panel-lifecycle';
import { applyResizeHeight, createResizeReporter, type ResizeSize } from '../plugin-sizing';
import { createThemeReporter, type InjectedTheme } from '../theme-injection';
import tokensCss from '../styles/tokens.css?raw';
import eyeCareCss from '../styles/themes/eye-care.css?raw';
import paperCss from '../styles/themes/paper.css?raw';
import inkCss from '../styles/themes/ink.css?raw';

const themeCss = [tokensCss, eyeCareCss, paperCss, inkCss].join('\n');

export const PLUGIN_FRAME_TIMEOUT_MS = 3000;
// sandbox 帧是 opaque origin，postMessage 的 targetOrigin 只能是 '*'；身份靠逐帧 nonce。
const SANDBOX_TARGET_ORIGIN = '*';

export interface FrameAttributes {
  readonly sandbox: 'allow-scripts';
  readonly title: string;
  readonly referrerPolicy: 'no-referrer';
  readonly src: string;
  readonly maxHeight: number;
}

export function frameAttributes(declaration: IframePanelDeclaration): FrameAttributes {
  return {
    sandbox: 'allow-scripts',
    title: declaration.a11yTitle,
    referrerPolicy: 'no-referrer',
    src: declaration.url,
    maxHeight: declaration.maxHeight,
  };
}

/**
 * 传话桥认的是哪一个画面：等太久显示出错时画面已经拆掉，空串表示没有可接的；
 * 点「重开」换上的是新画面（新的 contentWindow），桥得跟着重接，不然新画面发来的话全被当成来路不明拒掉。
 */
export function bridgeEpoch(blank: boolean, attempt: number): string {
  return blank ? '' : `frame-${String(attempt)}`;
}

/** 一个落点面板 = 一个独立 origin 的 iframe；宿主能力不进这个文档。 */
export function PluginFrame({
  declaration,
  theme = 'light',
  packageId = 'eye-care',
  overrides = '',
  visible = true,
  reloadKey = 0,
}: {
  declaration: IframePanelDeclaration;
  theme?: InjectedTheme;
  packageId?: ThemePackage;
  /** 设置里「实时改设计」的原文，跟主题一起发给插件。 */
  overrides?: string;
  visible?: boolean;
  reloadKey?: number;
}) {
  const attributes = frameAttributes(declaration);
  const [attempt, setAttempt] = useState(0);
  const [blank, setBlank] = useState(false);
  const [destroyed, setDestroyed] = useState(false);
  const [height, setHeight] = useState(0);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const nonce = useRef(crypto.randomUUID());

  const sendToFrame = useCallback((message: unknown): void => {
    frameRef.current?.contentWindow?.postMessage(message, SANDBOX_TARGET_ORIGIN);
  }, []);

  useEffect(() => {
    setBlank(false);
    timer.current = setTimeout(() => setBlank(true), PLUGIN_FRAME_TIMEOUT_MS);
    return () => {
      if (timer.current !== undefined) {
        clearTimeout(timer.current);
      }
    };
  }, [attributes.src, attempt, reloadKey]);

  useEffect(() => {
    createThemeReporter({
      pluginId: declaration.pluginId,
      tokensCss: themeCss,
      send: sendToFrame,
    })(theme, packageId, overrides);
  }, [declaration.pluginId, theme, packageId, overrides, attempt, sendToFrame]);

  // 画面换了（等太久后点「重开」）就重接传话桥：桥只认接上那一刻的那个画面。
  const epoch = bridgeEpoch(blank, attempt);
  useEffect(() => {
    if (epoch === '') return undefined;
    const bridge = createPluginBridge({
      pluginId: declaration.pluginId,
      contentWindow: frameRef.current?.contentWindow,
      nonce: nonce.current,
      targetOrigin: SANDBOX_TARGET_ORIGIN,
      send: sendToFrame,
      handler: (request) => {
        if (request.method === 'ui.resize') {
          const size = request.params as unknown as ResizeSize;
          setHeight((current) => applyResizeHeight(current, size, attributes.maxHeight));
        }
        return { ok: true };
      },
    });
    const onMessage = (event: MessageEvent): void => {
      void bridge.receive(event);
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      bridge.close();
    };
  }, [declaration.pluginId, attributes.maxHeight, sendToFrame, epoch]);

  const retainer = useRef<ReturnType<typeof createHiddenPanelRetainer> | null>(null);
  retainer.current ??= createHiddenPanelRetainer({
    destroy: () => setDestroyed(true),
  });

  useEffect(() => {
    if (visible) {
      retainer.current?.show();
      setDestroyed(false);
    } else {
      retainer.current?.hide();
    }
  }, [visible]);

  useEffect(() => () => retainer.current?.dispose(), []);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (wrap === null) {
      return;
    }
    const widthReporter = createResizeReporter({
      raf: (callback) => window.requestAnimationFrame(callback),
      send: ({ w }) => sendToFrame({ type: 'ui.width', width: w }),
    });
    const observer = new ResizeObserver((entries) => {
      widthReporter(entries[0]?.contentRect.width ?? 0, 0);
    });
    observer.observe(wrap);
    return () => observer.disconnect();
  }, [sendToFrame]);

  if (destroyed) {
    return (
      <div className="is-empty" role="status">
        <span className="state-reason">插件面板已回收，重开可再次加载</span>
        <button className="ctl" type="button" onClick={() => setAttempt((value) => value + 1)}>
          重开
        </button>
      </div>
    );
  }

  if (blank) {
    return (
      <div className="is-error" role="alert">
        <span className="state-reason">没能打开这个插件的界面：等了太久没显示出来</span>
        <button className="ctl" type="button" onClick={() => setAttempt((value) => value + 1)}>
          重开
        </button>
      </div>
    );
  }

  const separator = attributes.src.includes('?') ? '&' : '?';
  return (
    <div
      ref={wrapRef}
      style={{ maxHeight: attributes.maxHeight, visibility: visible ? 'visible' : 'hidden' }}
    >
      <iframe
        ref={frameRef}
        title={attributes.title}
        sandbox={attributes.sandbox}
        referrerPolicy={attributes.referrerPolicy}
        src={`${attributes.src}${separator}pa=${nonce.current}&v=${reloadKey}`}
        style={{ width: '100%', height: height > 0 ? `${height}px` : '100%', border: 0 }}
        onLoad={() => {
          if (timer.current !== undefined) {
            clearTimeout(timer.current);
          }
          createThemeReporter({
            pluginId: declaration.pluginId,
            tokensCss: themeCss,
            send: sendToFrame,
          })(theme, packageId, overrides);
        }}
      />
    </div>
  );
}

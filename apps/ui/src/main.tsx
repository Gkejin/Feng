import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles/tailwind.css';
import { discoverPlugins } from './host/discover';
import { framePanels } from './host/frames';
import { RootBoundary, RuntimeProvider } from './host/react';
import { createHostRuntime } from './host/runtime';
import { init as initReading } from './components/reading/reading';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('找不到界面挂载点');
}

// 界面插件在应用整个生命周期里都由宿主管：接在根上，不跟着哪个组件挂卸。
const bridge = window.fengApp;
const runtime = createHostRuntime({ bridge, plugins: [...discoverPlugins(), framePanels(bridge)] });
runtime.start();
initReading();

createRoot(rootElement).render(
  <StrictMode>
    <RootBoundary>
      <RuntimeProvider runtime={runtime}>
        <App />
      </RuntimeProvider>
    </RootBoundary>
  </StrictMode>,
);

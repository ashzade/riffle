import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import {EvalStudioApp} from './components/eval/EvalStudioApp.tsx';
import './index.css';
import {initGa} from './services/gaService';

const isEvalRoute =
  typeof window !== 'undefined' &&
  (window.location.pathname === '/eval' ||
    window.location.pathname.startsWith('/eval/') ||
    new URLSearchParams(window.location.search).get('view') === 'eval');

if (isEvalRoute) {
  document.body.className = 'bg-slate-50 text-slate-900 antialiased overflow-x-hidden';
} else {
  // ADR-0014: GA4 funnel mirroring, env-gated — a complete no-op unless
  // VITE_GA_MEASUREMENT_ID is set at build time.
  initGa();
}

createRoot(document.getElementById('root')!).render(isEvalRoute ? <EvalStudioApp /> : <App />);

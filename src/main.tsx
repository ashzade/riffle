import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import {initGa} from './services/gaService';

// ADR-0014: GA4 funnel mirroring, env-gated — a complete no-op unless
// VITE_GA_MEASUREMENT_ID is set at build time.
initGa();

createRoot(document.getElementById('root')!).render(<App />);

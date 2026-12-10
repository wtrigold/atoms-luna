import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import './styles.css';
import { ToastProvider } from './components/ui.tsx';
import Home from './pages/Home.tsx';

// The workspace pulls in markdown + syntax highlighting; load it on demand.
const Workspace = lazy(() => import('./pages/Workspace.tsx'));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ToastProvider>
      <BrowserRouter>
        <Suspense fallback={null}>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/project/:id" element={<Workspace />} />
          <Route path="*" element={<Home />} />
        </Routes>
        </Suspense>
      </BrowserRouter>
    </ToastProvider>
  </StrictMode>,
);

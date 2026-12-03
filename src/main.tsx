import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { ART_FRAMES } from './core/artwork.ts';
import './styles.css';

for (const [name, [width, height]] of Object.entries(ART_FRAMES)) {
  document.documentElement.style.setProperty(`--art-${name}-ratio`, String(width / height));
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);

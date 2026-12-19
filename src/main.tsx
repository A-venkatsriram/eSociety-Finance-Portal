import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import '@fontsource-variable/manrope';
import '@fontsource-variable/fraunces';
import './styles.css';
import { App } from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Progressive Web App: cache the application shell so the portal opens quickly
// on repeat visits. API calls are always NetworkOnly and never cached.
if (import.meta.env.PROD) {
  registerSW({ immediate: true });
}

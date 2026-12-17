import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import './index.css';
import App from './App';
import { AuthProvider } from './lib/auth';

window.addEventListener('error', (e) => console.error('[RentTrace] Uncaught error', e.error));
window.addEventListener('unhandledrejection', (e) => console.error('[RentTrace] Unhandled rejection', e.reason));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <App />
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
);

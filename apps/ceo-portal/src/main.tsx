import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { AuthProvider, ToastProvider, makePortalConfig } from '@mariox/ui';
import '@mariox/ui/styles.css';
import { App } from './App';

const config = makePortalConfig(
  'ceo',
  'CEO Portal',
  'Company-wide administration and oversight.',
  'ceo@example.com',
);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <ToastProvider>
        <AuthProvider config={config}>
          <App />
        </AuthProvider>
      </ToastProvider>
    </BrowserRouter>
  </StrictMode>,
);

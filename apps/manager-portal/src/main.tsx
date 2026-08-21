import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { AuthProvider, ToastProvider, makePortalConfig } from '@mariox/ui';
import '@mariox/ui/styles.css';
import { App } from './App';

const config = makePortalConfig(
  'manager',
  'Manager Portal',
  'Run your department: team, projects and tasks.',
  'sales.manager@example.com',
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

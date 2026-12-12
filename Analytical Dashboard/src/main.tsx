import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { installApiSecurityFetchPatch } from './lib/apiClient';
import './index.css';

installApiSecurityFetchPatch();

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Failed to find root element');
}

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <ErrorBoundary scopeLabel="GO Gas Executive Suite">
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);

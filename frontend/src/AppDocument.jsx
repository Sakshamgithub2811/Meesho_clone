import { StrictMode, useEffect } from 'react';
import { Provider } from 'react-redux';
import { Toaster } from 'sonner';
import App from './App.jsx';
import ErrorBoundary from './components/common/ErrorBoundary.jsx';

export default function AppDocument({ store, serverLocation, onReady, children }) {
  useEffect(() => { onReady?.(); }, [onReady]);
  return (
    <StrictMode>
      <ErrorBoundary>
        <Provider store={store}>
          {children ?? <><App serverLocation={serverLocation} /><Toaster richColors position="top-right" /></>}
        </Provider>
      </ErrorBoundary>
    </StrictMode>
  );
}

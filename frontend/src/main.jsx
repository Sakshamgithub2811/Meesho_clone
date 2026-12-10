import { createRoot, hydrateRoot } from 'react-dom/client';
import { PersistGate } from 'redux-persist/es/integration/react.js';
import { Toaster } from 'sonner';
import './index.css';
import App from './App.jsx';
import AppDocument from './AppDocument.jsx';
import { store, persistor } from './redux/store.js';

const root = document.getElementById('root');
if (root.dataset.ssr === 'true') {
  hydrateRoot(root, <AppDocument store={store} onReady={() => persistor.persist()} />);
} else {
  createRoot(root).render(
    <AppDocument store={store}>
      <PersistGate loading={null} persistor={persistor}>
        <App />
        <Toaster richColors position="top-right" />
      </PersistGate>
    </AppDocument>,
  );
}

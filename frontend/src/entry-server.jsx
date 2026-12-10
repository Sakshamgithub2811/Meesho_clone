import { Buffer } from 'node:buffer';
import { PassThrough } from 'node:stream';
import { renderToPipeableStream } from 'react-dom/server';
import AppDocument from './AppDocument.jsx';
import { createServerStore } from './redux/store.js';

export function renderDocument(location) {
  return new Promise((resolve, reject) => {
    const output = new PassThrough();
    const chunks = [];
    let renderError;
    const renderer = renderToPipeableStream(
      <AppDocument store={createServerStore()} serverLocation={location} />,
      {
        onAllReady() {
          if (renderError) {
            clearTimeout(timeout);
            reject(renderError);
            return;
          }
          renderer.pipe(output);
        },
        onError(error) { renderError = error; },
        onShellError(error) {
          clearTimeout(timeout);
          reject(error);
        },
      },
    );
    const timeout = setTimeout(() => {
      const error = new Error('Server render timed out');
      reject(error);
      renderer.abort();
      output.destroy();
    }, 2500);
    output.on('data', (chunk) => chunks.push(chunk));
    output.on('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    output.on('end', () => {
      clearTimeout(timeout);
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
  });
}

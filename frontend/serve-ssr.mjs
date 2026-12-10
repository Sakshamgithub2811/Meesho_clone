import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderDocument } from './server-dist/entry-server.js';

const dist = fileURLToPath(new URL('./dist/', import.meta.url));
const template = await readFile(new URL('./dist/index.html', import.meta.url), 'utf8');
const root = '<div id="root"></div>';
if (!template.includes(root)) throw new Error('The client build is missing its React root.');

// Authenticated screens resolve sessions in the browser. The renderer receives
// the location only, and never receives cookies or authorization headers.
const publicPages = new Set([
  '/', '/user-home', '/user/login', '/supplier', '/become-supplier',
  '/supplier/auth/login', '/supplier/auth/register', '/dropshipper',
  '/dropshipper-login', '/track', '/search', '/explorer',
  '/privacy-policy', '/terms-and-conditions', '/return-and-refund-policy', '/shipping-policy',
]);
const types = {
  '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.woff2': 'font/woff2',
  '.woff': 'font/woff', '.json': 'application/json', '.ico': 'image/x-icon',
};

const server = createServer(async (request, response) => {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  if (!['GET', 'HEAD'].includes(request.method)) {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  try {
    const url = new URL(request.url, 'http://renderer.invalid');
    const path = decodeURIComponent(url.pathname);
    const assetType = types[extname(path)];
    if (assetType && !path.split('/').some((segment) => segment.startsWith('.'))) {
      const file = resolve(dist, '.' + path);
      const info = file.startsWith(resolve(dist) + sep) ? await stat(file).catch(() => null) : null;
      if (info?.isFile()) {
        response.writeHead(200, { 'Content-Type': assetType, 'Content-Length': info.size });
        if (request.method === 'HEAD') response.end();
        else createReadStream(file).on('error', () => response.destroy()).pipe(response);
        return;
      }
      response.writeHead(404).end();
      return;
    }

    let html = template;
    let mode = 'client';
    if (publicPages.has(path.replace(/\/$/, '') || '/') || /^\/p\/[\w-]+$/.test(path)) {
      try {
        const markup = await renderDocument(url.pathname + url.search);
        html = template.replace(root, () => `<div id="root" data-ssr="true">${markup}</div>`);
        mode = 'rendered';
      } catch (error) {
        console.error('React server render failed for a public route:', error.message);
        mode = 'fallback';
      }
    }
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'X-React-SSR': mode,
    }).end(request.method === 'HEAD' ? undefined : html);
  } catch {
    response.writeHead(400).end();
  }
});

server.listen(Number(process.env.SSR_PORT || 4180), process.env.SSR_HOST || '127.0.0.1');

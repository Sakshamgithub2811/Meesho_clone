import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const storefront = `http://127.0.0.1:${process.env.SSR_PORT}`;
const debuggerUrl = `http://127.0.0.1:${process.env.STAGING_BROWSER_PORT}`;
const { roles, password } = JSON.parse(await readFile('browser-fixtures.json', 'utf8'));
const stagingApi = `http://127.0.0.1:${process.env.STAGING_API_PORT}/`;

async function connect() {
  const targets = await fetch(debuggerUrl + '/json/list').then((response) => response.json());
  const page = targets.find((target) => target.type === 'page');
  const socketUrl = new URL(page.webSocketDebuggerUrl);
  assert.equal(socketUrl.hostname, '127.0.0.1');
  const socket = new WebSocket(socketUrl);
  await once(socket, 'open', { signal: AbortSignal.timeout(5000) });
  let sequence = 0;
  const requests = new Map();
  const errors = [];
  let retryAt = 0;
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === 'Runtime.exceptionThrown') {
      errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    }
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      errors.push(message.params.args.map((arg) => arg.description || arg.value || '').join(' '));
    }
    if (message.method === 'Network.responseReceived') {
      const { url, status, headers } = message.params.response;
      if (status === 429 && url.startsWith(stagingApi)) {
        const retryAfter = Object.entries(headers).find(([key]) => key.toLowerCase() === 'retry-after')?.[1];
        const seconds = Number(retryAfter);
        if (seconds > 0 && seconds <= 60) retryAt = Date.now() + seconds * 1000;
      }
    }
    const pending = requests.get(message.id);
    if (!pending) return;
    requests.delete(message.id);
    if (message.error) pending.reject(new Error(message.error.message));
    else pending.resolve(message.result);
  });
  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      requests.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  return {
    send, errors, close: () => socket.close(),
    resetRetry: () => { retryAt = 0; },
    retryDelay: () => Math.max(0, retryAt - Date.now()),
  };
}

const browser = await connect();
async function evaluate(expression) {
  const { result, exceptionDetails } = await browser.send('Runtime.evaluate', { expression, returnByValue: true });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
  return result.value;
}

async function waitFor(expression, description, allowThrottle = false) {
  for (let i = 0; i < 40; i++) {
    try {
      const value = await evaluate(expression);
      if (value) return value;
    } catch {
      // Navigation can transiently remove the execution context.
    }
    if (allowThrottle && browser.retryDelay() > 0) return false;
    await delay(150);
  }
  throw new Error(description + ': ' + await evaluate('document.body.innerText.slice(0, 260)'));
}

async function signIn(role) {
  browser.resetRetry();
  await browser.send('Page.navigate', { url: 'about:blank' });
  await waitFor('location.href === "about:blank"', 'Could not reset the tab');
  await browser.send('Storage.clearDataForOrigin', { origin: storefront, storageTypes: 'all' });
  await browser.send('Page.navigate', { url: storefront + role.path });
  const selector = 'form:has(input[type=email]):has(input[type=password])';
  await waitFor(`document.querySelector(${JSON.stringify(selector)}) !== null`, `${role.name} login form unavailable`);
  await evaluate(`(() => {
    const form = document.querySelector(${JSON.stringify(selector)});
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    for (const [type, value] of Object.entries(${JSON.stringify({ email: role.email, password })})) {
      const input = form.querySelector('input[type=' + type + ']');
      setValue.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return form.checkValidity();
  })()`);
  await evaluate(`document.querySelector(${JSON.stringify(selector)}).querySelector('button[type=submit]').click()`);
  return waitFor(`new RegExp(${JSON.stringify(role.target)}).test(location.pathname) &&
    document.querySelector('#root')?.innerText.trim().length > 70`, `${role.name} dashboard did not open`, true);
}

async function checkRiderNavigation() {
  for (const label of ['Cash & Pay', 'Completed', 'Runsheet']) {
    await waitFor(`Array.from(document.querySelectorAll('button')).some(
      (button) => button.textContent.trim() === ${JSON.stringify(label)})`, `Missing rider tab ${label}`);
    await evaluate(`Array.from(document.querySelectorAll('button')).find(
      (button) => button.textContent.trim() === ${JSON.stringify(label)}).click()`);
    await waitFor(`Array.from(document.querySelectorAll('button')).some(
      (button) => button.textContent.trim() === ${JSON.stringify(label)} && button.classList.contains('text-white'))`,
      `Rider tab did not activate: ${label}`);
  }
  await evaluate('document.querySelector("button[title=Logout]").click()');
  await waitFor('location.pathname === "/rider/login"', 'Rider logout did not return to login');
  console.log('PASS Rider actions: cash, completed and runsheet tabs, then logout');
}

try {
  const response = await fetch(storefront);
  assert.equal(response.headers.get('x-react-ssr'), 'rendered');
  const html = await response.text();
  assert.match(html, /<div id="root" data-ssr="true">[\s\S]+<\/div>/);
  assert.match(html, /Search/);
  await browser.send('Page.navigate', { url: storefront });
  await waitFor('document.querySelector("#root[data-ssr=true] input") !== null', 'SSR storefront unavailable in browser');
  await delay(700);
  assert.deepEqual(browser.errors.filter((error) => /hydration|Minified React error #(?:418|423|425)/i.test(error)), []);
  await evaluate(`(() => {
    const button = document.querySelector('button[aria-label="Submit search"]');
    const input = button.form.querySelector('input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Staging Product');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    button.click();
  })()`);
  await waitFor('location.pathname === "/search" && decodeURIComponent(location.search).includes("Staging")',
    'Hydrated search did not navigate');
  console.log('PASS SSR: server HTML contains storefront content and Chrome hydrated it');

  const failed = [];
  for (const role of roles) {
    try {
      const signedIn = await signIn(role);
      if (!signedIn) {
        const wait = browser.retryDelay();
        console.log(`Staging rate limit reached during ${role.name} sign-in. Waiting ${Math.ceil(wait / 1000)} seconds before retrying.`);
        await delay(wait + 100);
        assert.ok(await signIn(role), `${role.name} sign-in hit the rate limit again`);
      }
      console.log(`PASS ${role.name}: Firebase sign-in through the browser form`);
      if (role.name === 'Rider') await checkRiderNavigation();
    } catch (error) {
      failed.push(role.name);
      console.error(`FAIL ${role.name}: ${error.message}`);
    }
  }
  assert.deepEqual(failed, []);
} finally {
  browser.close();
}

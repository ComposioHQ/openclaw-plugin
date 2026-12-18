import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

const manifest = JSON.parse(await readFile(new URL('../openclaw.plugin.json', import.meta.url)));
const { default: plugin } = await import(new URL('../' + manifest.controlUi.entry, import.meta.url));

// Exercise the public page contract without installing a browser or contacting Composio.
function fixture(t, connection, request, basePath = '/gateway') {
  class Element extends EventTarget {
    constructor(tag = '') { super(); this.tag = tag; }
    children = [];
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes; }
    set textContent(text) { this.replaceChildren(text); }
    get textContent() { return this.children.map(child => child.textContent ?? child).join(' '); }
  }
  globalThis.document = Object.assign(new EventTarget(), { createElement: tag => new Element(tag) });
  globalThis.window = new EventTarget();
  t.after(() => { delete globalThis.document; delete globalThis.window; });
  let page, navigation, refresh;
  const host = {
    pluginId: manifest.id, basePath, connection, request,
    ui: {
      registerPage(value) { page = value; return () => { page = undefined; }; },
      registerNavigation(value) { navigation = value; return () => { navigation = undefined; }; },
    },
    subscribe(fn) { refresh = fn; return () => { refresh = undefined; }; },
  };
  assert.equal(plugin.id, manifest.id);
  const deactivate = plugin.activate(host);
  assert.equal(navigation.page.id, page.id);
  const container = new Element();
  const lifetime = new AbortController();
  const view = page.mount(container, { host, presented: true, signal: lifetime.signal });
  t.after(() => {
    lifetime.abort();
    view.dispose();
    deactivate();
    assert.equal(refresh, undefined);
    assert.equal(page, undefined);
    assert.equal(navigation, undefined);
  });
  return { container, view, refresh, lifetime };
}

const settle = () => new Promise(resolve => setImmediate(resolve));
const admin = { canAdmin: true, connected: true };
const result = state => ({ mcpAuth: [{ serverName: 'composio', state }] });

test('reads only the Composio server and never treats a missing result as signed out', async t => {
  const calls = [];
  const replies = [{ mcpAuth: [{ serverName: 'other', state: 'authorized' }] }, result('unauthenticated'), result('authorized')];
  const { container, refresh } = fixture(t, admin, async (...args) => { calls.push(args); return replies.shift(); });
  await settle();
  assert.match(container.textContent, /Unavailable/);
  refresh(); await settle();
  assert.match(container.textContent, /Signed out/);
  const links = [];
  function visit(node) {
    if (node.href) links.push(node.href);
    node.children?.forEach(visit);
  }
  visit(container);
  assert.ok(links.includes('/gateway/settings/plugins/composio'));
  refresh(); await settle();
  assert.match(container.textContent, /Signed in/);
  assert.deepEqual(calls, Array(3).fill(['plugins.inspect', { pluginId: 'composio' }]));
});

test('viewers and disconnected gateways do not make admin requests', async t => {
  const connection = { canAdmin: false, connected: true };
  const request = t.mock.fn();
  const { container, refresh } = fixture(t, connection, request);
  await settle();
  assert.match(container.textContent, /Admins only/);
  const body = container.children[0].children[1];
  assert.deepEqual(body.children.map(child => child.tag), ['section']);
  Object.assign(connection, { canAdmin: true, connected: false });
  refresh(); await settle();
  assert.match(container.textContent, /Unavailable/);
  assert.deepEqual(body.children.map(child => child.tag), ['section']);
  assert.equal(request.mock.callCount(), 0);
});

test('normalizes trailing slashes on basePath in the account settings link', async t => {
  for (const [basePath, expected] of [
    ['/', '/settings/plugins/composio'],
    ['/gateway/', '/gateway/settings/plugins/composio'],
  ]) {
    const { container } = fixture(t, admin, async () => result('unauthenticated'), basePath);
    await settle();
    const links = [];
    (function visit(node) {
      if (node.href) links.push(node.href);
      node.children?.forEach(visit);
    })(container);
    assert.ok(links.includes(expected), `expected ${expected} for basePath=${basePath}, got ${links.join(', ')}`);
  }
});

test('late inspection results cannot overwrite a newer state or a disposed page', async t => {
  const pending = [];
  const { container, refresh, lifetime } = fixture(t, admin, () => new Promise(resolve => pending.push(resolve)));
  refresh();
  pending[1](result('authorized')); await settle();
  pending[0](result('unauthenticated')); await settle();
  assert.match(container.textContent, /Signed in/);
  refresh(); lifetime.abort(); pending[2](result('authorized')); await settle();
  assert.equal(container.textContent, '');
});

test('a paused page refreshes on return and can recover after an inspection failure', async t => {
  let attempts = 0;
  const { container, view, refresh } = fixture(t, admin, async () => {
    if (++attempts === 1) throw new Error('offline');
    return result('authorized');
  });
  await settle();
  assert.match(container.textContent, /Unavailable/);
  view.update({ presented: false });
  refresh();
  assert.equal(attempts, 1);
  view.update({ presented: true });
  await settle();
  assert.equal(attempts, 2);
  assert.match(container.textContent, /Signed in/);
});

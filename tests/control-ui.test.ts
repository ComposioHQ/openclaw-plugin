import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { type TestContext } from 'node:test';
import type {
  ControlUiConnection,
  ControlUiHost,
  ControlUiNavigationItem,
  ControlUiPage,
  ControlUiPlugin,
  ControlUiView,
  PluginInspectionResult,
} from '../src/control-ui/types.d.ts';

interface PluginManifest {
  readonly id: string;
  readonly controlUi: {
    readonly entry: string;
    readonly styles: readonly string[];
  };
}

class FakeElement extends EventTarget {
  readonly tag: string;
  children: (FakeElement | string)[] = [];
  href?: string;
  type?: string;
  disabled = false;
  className = '';
  alt = '';
  src = '';
  target = '';
  rel = '';

  constructor(tag = '') {
    super();
    this.tag = tag;
  }

  append(...nodes: (FakeElement | string)[]): void {
    this.children.push(...nodes);
  }

  replaceChildren(...nodes: (FakeElement | string)[]): void {
    this.children = nodes;
  }

  set textContent(text: string) {
    this.replaceChildren(text);
  }

  get textContent(): string {
    return this.children.map(child => (typeof child === 'string' ? child : child.textContent)).join(' ');
  }
}

const manifest = JSON.parse(
  await readFile(new URL('../openclaw.plugin.json', import.meta.url), 'utf8'),
) as PluginManifest;
const { default: plugin } = (await import(
  new URL('../' + manifest.controlUi.entry, import.meta.url).href,
)) as { default: ControlUiPlugin };

interface FixtureInput {
  readonly t: TestContext;
  readonly connection: ControlUiConnection;
  readonly request: ControlUiHost['request'];
  readonly basePath?: string;
}

interface FixtureHandle {
  readonly container: FakeElement;
  readonly view: ControlUiView;
  readonly refresh: () => void;
  readonly lifetime: AbortController;
}

// Exercise the public page contract without installing a browser or contacting Composio.
function fixture({ t, connection, request, basePath = '/gateway' }: FixtureInput): FixtureHandle {
  const fakeDocument = Object.assign(new EventTarget(), {
    hidden: false,
    createElement: (tag: string) => new FakeElement(tag),
  });
  Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: new EventTarget(), configurable: true, writable: true });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'document');
    Reflect.deleteProperty(globalThis, 'window');
  });

  let page: ControlUiPage | undefined;
  let navigation: ControlUiNavigationItem | undefined;
  let refresh: (() => void) | undefined;

  const host: ControlUiHost = {
    pluginId: manifest.id,
    basePath,
    connection,
    request,
    ui: {
      registerPage(value) {
        page = value;
        return () => {
          page = undefined;
        };
      },
      registerNavigation(value) {
        navigation = value;
        return () => {
          navigation = undefined;
        };
      },
    },
    subscribe(fn) {
      refresh = fn;
      return () => {
        refresh = undefined;
      };
    },
  };

  assert.equal(plugin.id, manifest.id);
  const deactivate = plugin.activate(host);
  assert.ok(page);
  assert.ok(navigation);
  assert.equal(navigation.page.id, page.id);

  const container = new FakeElement('div');
  const lifetime = new AbortController();
  const view = page.mount(container as unknown as HTMLElement, {
    host,
    presented: true,
    signal: lifetime.signal,
  });
  assert.ok(refresh);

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

function collectLinks(node: FakeElement | string, out: string[] = []): string[] {
  if (typeof node === 'string') return out;
  if (node.href) out.push(node.href);
  for (const child of node.children) collectLinks(child, out);
  return out;
}

const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));
const admin: ControlUiConnection = { canAdmin: true, connected: true };
const result = (state: string): PluginInspectionResult => ({
  mcpAuth: [{ serverName: 'composio', state }],
});

test('reads only the Composio server and never treats a missing result as signed out', async t => {
  const calls: [string, Record<string, unknown> | undefined][] = [];
  const replies: PluginInspectionResult[] = [
    { mcpAuth: [{ serverName: 'other', state: 'authorized' }] },
    result('unauthenticated'),
    result('authorized'),
  ];
  const { container, refresh } = fixture({
    t,
    connection: admin,
    request: async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
      calls.push([method, params]);
      return replies.shift() as T;
    },
  });

  await settle();
  assert.match(container.textContent, /Unavailable/);

  refresh();
  await settle();
  assert.match(container.textContent, /Signed out/);
  assert.ok(collectLinks(container).includes('/gateway/settings/plugins/composio'));

  refresh();
  await settle();
  assert.match(container.textContent, /Signed in/);
  assert.deepEqual(calls, Array(3).fill(['plugins.inspect', { pluginId: 'composio' }]));
});

test('viewers and disconnected gateways do not make admin requests', async t => {
  const connection = { canAdmin: false, connected: true };
  const request = t.mock.fn<ControlUiHost['request']>();
  const { container, refresh } = fixture({ t, connection, request });

  await settle();
  assert.match(container.textContent, /Admins only/);
  const root = container.children[0] as FakeElement;
  const body = root.children[1] as FakeElement;
  assert.deepEqual(
    body.children.map(child => (typeof child === 'string' ? '' : child.tag)),
    ['section'],
  );

  Object.assign(connection, { canAdmin: true, connected: false });
  refresh();
  await settle();
  assert.match(container.textContent, /Unavailable/);
  assert.deepEqual(
    body.children.map(child => (typeof child === 'string' ? '' : child.tag)),
    ['section'],
  );
  assert.equal(request.mock.callCount(), 0);
});

test('normalizes trailing slashes on basePath in the account settings link', async t => {
  for (const [basePath, expected] of [
    ['/', '/settings/plugins/composio'],
    ['/gateway/', '/gateway/settings/plugins/composio'],
  ] as const) {
    const { container } = fixture({
      t,
      connection: admin,
      basePath,
      request: async <T,>() => result('unauthenticated') as T,
    });
    await settle();
    const links = collectLinks(container);
    assert.ok(links.includes(expected), `expected ${expected} for basePath=${basePath}, got ${links.join(', ')}`);
  }
});

test('late inspection results cannot overwrite a newer state or a disposed page', async t => {
  const pending: ((value: PluginInspectionResult) => void)[] = [];
  const { container, refresh, lifetime } = fixture({
    t,
    connection: admin,
    request: <T,>() =>
      new Promise<T>(resolve => {
        pending.push(value => resolve(value as T));
      }),
  });

  refresh();
  pending[1]?.(result('authorized'));
  await settle();
  pending[0]?.(result('unauthenticated'));
  await settle();
  assert.match(container.textContent, /Signed in/);

  refresh();
  lifetime.abort();
  pending[2]?.(result('authorized'));
  await settle();
  assert.equal(container.textContent, '');
});

test('a paused page refreshes on return and can recover after an inspection failure', async t => {
  let attempts = 0;
  const { container, view, refresh } = fixture({
    t,
    connection: admin,
    request: async <T,>() => {
      if (++attempts === 1) throw new Error('offline');
      return result('authorized') as T;
    },
  });

  await settle();
  assert.match(container.textContent, /Unavailable/);
  view.update?.({ presented: false });
  refresh();
  assert.equal(attempts, 1);
  view.update?.({ presented: true });
  await settle();
  assert.equal(attempts, 2);
  assert.match(container.textContent, /Signed in/);
});

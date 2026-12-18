// Adapted from openclaw/composio-openclaw-plugin (ce706f7), MIT, © 2026 Composio.
// OpenClaw owns sign-in and all app actions.
import { readAccountState } from './account.js';
import { createLogo, el } from './dom.js';
import { renderOverview, STATUS_LABELS } from './overview.js';
import type { AccountState, ControlUiPlugin, ControlUiView, ControlUiViewContext } from './types.js';

function mount(container: HTMLElement, context: ControlUiViewContext): ControlUiView {
  const { host } = context;
  const lifetime = new AbortController();
  const { signal } = lifetime;

  const status = el('output', 'Checking…');
  const refreshButton = el('button', 'Refresh');
  refreshButton.type = 'button';

  const header = el('header', createLogo('composio'), el('h1', 'Composio'), status, refreshButton);
  const body = el('div');
  const root = el('section', header, body);
  root.className = 'composio-page';
  container.replaceChildren(root);

  let presented = context.presented;
  let generation = 0;
  let previousState: AccountState | undefined;

  async function refresh(): Promise<void> {
    if (signal.aborted || !presented || document.hidden) return;
    const ticket = ++generation;
    refreshButton.disabled = true;

    const state = await readAccountState(host);
    if (signal.aborted || ticket !== generation) return;

    refreshButton.disabled = false;
    if (state === previousState) return;
    previousState = state;

    status.textContent = STATUS_LABELS[state];
    body.replaceChildren(...renderOverview({ host, state }));
  }

  const unsubscribe = host.subscribe(() => {
    void refresh();
  });

  function dispose(): void {
    if (signal.aborted) return;
    lifetime.abort();
    unsubscribe();
    container.replaceChildren();
  }

  const triggerRefresh = (): void => {
    void refresh();
  };

  context.signal.addEventListener('abort', dispose, { once: true, signal });
  refreshButton.addEventListener('click', triggerRefresh, { signal });
  window.addEventListener('focus', triggerRefresh, { signal });
  document.addEventListener('visibilitychange', triggerRefresh, { signal });
  void refresh();

  return {
    update(next) {
      const resumed = !presented && next.presented;
      presented = next.presented;
      if (resumed) void refresh();
    },
    dispose,
  };
}

const plugin: ControlUiPlugin = {
  id: 'composio',
  activate(host) {
    const page = { id: 'composio', label: 'Composio' };
    const removePage = host.ui.registerPage({ ...page, mount });
    const removeNavigation = host.ui.registerNavigation({ ...page, page: { id: page.id } });
    return () => {
      removeNavigation();
      removePage();
    };
  },
};

export default plugin;

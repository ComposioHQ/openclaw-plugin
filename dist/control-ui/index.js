// Adapted from openclaw/composio-openclaw-plugin (ce706f7), MIT, © 2026 Composio.
// This browser module ships as written. OpenClaw owns sign-in and all app actions.
import { logos } from './logos.js';

const examples = [
  [['gmail', 'googlecalendar'], 'Gmail + Google Calendar', 'Find a time with Sam next week and draft the invitation.'],
  [['github', 'slack'], 'GitHub + Slack', 'Draft a Slack update about the pull requests we merged this week.'],
  [['slack', 'googlecalendar'], 'Slack + Google Calendar', 'Summarize the launch thread for my next team meeting.'],
  [['hubspot', 'gmail'], 'HubSpot + Gmail', 'Find the last email from Acme and draft a note for their deal.'],
];

async function readAccount(host) {
  if (!host.connection.canAdmin) return 'Admins only';
  if (!host.connection.connected) return 'Unavailable';
  try {
    const inspection = await host.request('plugins.inspect', { pluginId: host.pluginId });
    const server = inspection.mcpAuth?.find(entry => entry.serverName === 'composio');
    if (server?.state === 'authorized') return 'Signed in';
    if (server?.state === 'unauthenticated') return 'Signed out';
  } catch {
    // Do not guess the account state if the Gateway couldn't report it.
  }
  return 'Unavailable';
}

function el(tag, ...children) {
  const node = document.createElement(tag);
  node.append(...children);
  return node;
}

function logo(name) {
  const image = el('img');
  image.alt = '';
  image.src = logos[name];
  return image;
}

function link(label, href) {
  const anchor = el('a', label);
  anchor.href = href;
  return anchor;
}

function overview(host, state) {
  if (state === 'Admins only') {
    return [el('section', el('p', 'Ask a Gateway administrator to manage the shared Composio account.'))];
  }
  if (state === 'Unavailable') {
    return [el('section', el('p', 'Could not check the Composio sign-in. Check the Gateway connection and refresh.'))];
  }
  const signedIn = state === 'Signed in';
  const basePath = (host.basePath ?? '').replace(/\/+$/, '');
  const settings = link('Open account settings', `${basePath}/settings/plugins/composio`);
  const account = el('section',
    el('h2', signedIn ? 'Apps and connections' : 'Sign in to Composio'),
    el('p', signedIn
      ? 'Ask OpenClaw to use an app in chat. If the app needs its own authorization, you’ll be prompted to connect it.'
      : 'Open account settings and choose Sign in under Accounts. This connects one Composio account for the whole Gateway.'),
    settings,
  );
  const cards = el('div', ...examples.map(([apps, title, prompt]) =>
    el('article', el('div', ...apps.map(logo)), el('strong', title), el('p', `“${prompt}”`))));
  const browse = link('Browse all toolkits ↗', 'https://composio.dev/toolkits');
  browse.target = '_blank';
  browse.rel = 'noopener noreferrer';
  return [account, el('section', el('h2', signedIn ? 'What you can ask' : 'What you can ask once signed in'), cards, browse)];
}

function mount(container, context) {
  const { host } = context;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const status = el('output', 'Checking…');
  const button = el('button', 'Refresh');
  button.type = 'button';
  const header = el('header', logo('composio'), el('h1', 'Composio'), status, button);
  const body = el('div');
  const root = el('section', header, body);
  root.className = 'composio-page';
  container.replaceChildren(root);
  let presented = context.presented;
  let generation = 0;
  let previous;

  async function refresh() {
    if (signal.aborted || !presented || document.hidden) return;
    const ticket = ++generation;
    button.disabled = true;
    const state = await readAccount(host);
    if (signal.aborted || ticket !== generation) return;
    button.disabled = false;
    if (state === previous) return;
    previous = state;
    status.textContent = state;
    body.replaceChildren(...overview(host, state));
  }

  const unsubscribe = host.subscribe(refresh);
  function dispose() {
    if (signal.aborted) return;
    lifetime.abort();
    unsubscribe();
    container.replaceChildren();
  }
  context.signal.addEventListener('abort', dispose, { once: true, signal });
  button.addEventListener('click', refresh, { signal });
  window.addEventListener('focus', refresh, { signal });
  document.addEventListener('visibilitychange', refresh, { signal });
  refresh();
  return {
    update(next) {
      const resumed = !presented && next.presented;
      presented = next.presented;
      if (resumed) refresh();
    },
    dispose,
  };
}

export default {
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

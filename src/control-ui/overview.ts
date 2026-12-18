import { buildAccountSettingsHref } from './account.js';
import { createLink, createLogo, el } from './dom.js';
import type { AccountState, ControlUiHost, LogoName } from './types.js';

interface ExamplePrompt {
  readonly apps: readonly [LogoName, LogoName];
  readonly title: string;
  readonly prompt: string;
}

export const STATUS_LABELS: Readonly<Record<AccountState, string>> = {
  'admins-only': 'Admins only',
  unavailable: 'Unavailable',
  'signed-out': 'Signed out',
  'signed-in': 'Signed in',
};

const EXAMPLES: readonly ExamplePrompt[] = [
  {
    apps: ['gmail', 'googlecalendar'],
    title: 'Gmail + Google Calendar',
    prompt: 'Find a time with Sam next week and draft the invitation.',
  },
  {
    apps: ['github', 'slack'],
    title: 'GitHub + Slack',
    prompt: 'Draft a Slack update about the pull requests we merged this week.',
  },
  {
    apps: ['slack', 'googlecalendar'],
    title: 'Slack + Google Calendar',
    prompt: 'Summarize the launch thread for my next team meeting.',
  },
  {
    apps: ['hubspot', 'gmail'],
    title: 'HubSpot + Gmail',
    prompt: 'Find the last email from Acme and draft a note for their deal.',
  },
];

function renderExamplesSection(signedIn: boolean): HTMLElement {
  const cards = el(
    'div',
    ...EXAMPLES.map(({ apps, title, prompt }) =>
      el(
        'article',
        el('div', ...apps.map(createLogo)),
        el('strong', title),
        el('p', `“${prompt}”`),
      ),
    ),
  );

  const browse = createLink({
    label: 'Browse all toolkits ↗',
    href: 'https://composio.dev/toolkits',
    external: true,
  });

  return el(
    'section',
    el('h2', signedIn ? 'What you can ask' : 'What you can ask once signed in'),
    cards,
    browse,
  );
}

interface RenderOverviewInput {
  readonly host: ControlUiHost;
  readonly state: AccountState;
}

export function renderOverview({ host, state }: RenderOverviewInput): HTMLElement[] {
  switch (state) {
    case 'admins-only':
      return [
        el('section', el('p', 'Ask a Gateway administrator to manage the shared Composio account.')),
      ];
    case 'unavailable':
      return [
        el(
          'section',
          el('p', 'Could not check the Composio sign-in. Check the Gateway connection and refresh.'),
        ),
      ];
    case 'signed-in':
    case 'signed-out': {
      const signedIn = state === 'signed-in';
      const settings = createLink({
        label: 'Open account settings',
        href: buildAccountSettingsHref(host.basePath),
      });
      const account = el(
        'section',
        el('h2', signedIn ? 'Apps and connections' : 'Sign in to Composio'),
        el(
          'p',
          signedIn
            ? 'Ask OpenClaw to use an app in chat. If the app needs its own authorization, you’ll be prompted to connect it.'
            : 'Open account settings and choose Sign in under Accounts. This connects one Composio account for the whole Gateway.',
        ),
        settings,
      );
      return [account, renderExamplesSection(signedIn)];
    }
    default: {
      const exhaustive: never = state;
      return exhaustive;
    }
  }
}

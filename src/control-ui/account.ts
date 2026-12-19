import type { AccountState, ControlUiHost, McpAuthEntry } from './types.js';

const COMPOSIO_SERVER_NAME = 'composio';

function isMcpAuthEntry(value: unknown): value is McpAuthEntry {
  return typeof value === 'object' && value !== null;
}

function readMcpAuthEntries(inspection: unknown): readonly McpAuthEntry[] {
  if (typeof inspection !== 'object' || inspection === null || !('mcpAuth' in inspection)) {
    return [];
  }
  return Array.isArray(inspection.mcpAuth) ? inspection.mcpAuth.filter(isMcpAuthEntry) : [];
}

export function buildAccountSettingsHref(basePath: string | undefined): string {
  const normalizedBase = (basePath ?? '').replace(/\/+$/, '');
  return `${normalizedBase}/settings/plugins/composio`;
}

export async function readAccountState(host: ControlUiHost): Promise<AccountState> {
  if (!host.connection.canAdmin) return 'admins-only';
  if (!host.connection.connected) return 'unavailable';

  try {
    const inspection = await host.request('plugins.inspect', {
      pluginId: host.pluginId,
    });
    const server = readMcpAuthEntries(inspection).find(
      entry => entry.serverName === COMPOSIO_SERVER_NAME,
    );
    if (server?.state === 'authorized') return 'signed-in';
    if (server?.state === 'unauthenticated') return 'signed-out';
  } catch {
    // Do not guess the account state if the Gateway could not report it.
  }

  return 'unavailable';
}

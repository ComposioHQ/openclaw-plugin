import type { AccountState, ControlUiHost, PluginInspectionResult } from './types.js';

const COMPOSIO_SERVER_NAME = 'composio';

export function buildAccountSettingsHref(basePath: string | undefined): string {
  const normalizedBase = (basePath ?? '').replace(/\/+$/, '');
  return `${normalizedBase}/settings/plugins/composio`;
}

export async function readAccountState(host: ControlUiHost): Promise<AccountState> {
  if (!host.connection.canAdmin) return 'admins-only';
  if (!host.connection.connected) return 'unavailable';

  try {
    const inspection = await host.request<PluginInspectionResult>('plugins.inspect', {
      pluginId: host.pluginId,
    });
    const server = inspection?.mcpAuth?.find(entry => entry.serverName === COMPOSIO_SERVER_NAME);
    if (server?.state === 'authorized') return 'signed-in';
    if (server?.state === 'unauthenticated') return 'signed-out';
  } catch {
    // Do not guess the account state if the Gateway could not report it.
  }

  return 'unavailable';
}

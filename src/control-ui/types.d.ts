export type LogoName =
  | 'composio'
  | 'gmail'
  | 'googlecalendar'
  | 'hubspot'
  | 'slack'
  | 'github';

export type AccountState =
  | 'admins-only'
  | 'unavailable'
  | 'signed-out'
  | 'signed-in';

export interface McpAuthEntry {
  readonly serverName?: unknown;
  readonly state?: unknown;
}

export interface PluginInspectionResult {
  readonly mcpAuth?: readonly McpAuthEntry[];
}

export interface ControlUiConnection {
  readonly connected: boolean;
  readonly canAdmin: boolean;
}

export type ControlUiDisposer = () => void;

export interface ControlUiView {
  update?: (next: Pick<ControlUiViewContext, 'presented'>) => void;
  dispose: ControlUiDisposer;
}

export interface ControlUiViewContext {
  readonly host: ControlUiHost;
  readonly presented: boolean;
  readonly signal: AbortSignal;
}

export interface ControlUiPage {
  readonly id: string;
  readonly label: string;
  mount: (container: HTMLElement, context: ControlUiViewContext) => ControlUiView;
}

export interface ControlUiNavigationItem {
  readonly id: string;
  readonly label: string;
  readonly page: { readonly id: string };
}

export interface ControlUiHost {
  readonly pluginId: string;
  readonly basePath?: string;
  readonly connection: ControlUiConnection;
  request: <T = unknown>(method: string, params?: Record<string, unknown>) => Promise<T>;
  subscribe: (listener: () => void) => ControlUiDisposer;
  readonly ui: {
    registerPage: (page: ControlUiPage) => ControlUiDisposer;
    registerNavigation: (item: ControlUiNavigationItem) => ControlUiDisposer;
  };
}

export interface ControlUiPlugin {
  readonly id: string;
  activate: (host: ControlUiHost) => ControlUiDisposer;
}

export interface ExamplePrompt {
  readonly apps: readonly [LogoName, LogoName];
  readonly title: string;
  readonly prompt: string;
}

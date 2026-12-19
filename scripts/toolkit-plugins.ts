#!/usr/bin/env node
/**
 * Build and publish Composio's per-toolkit ClawHub plugins from toolkits/catalog.json.
 *
 * Each toolkit plugin is a code-free ClawHub bundle that declares one MCP server,
 * Composio's hosted endpoint scoped to that toolkit. Only the catalog and the
 * logos in toolkits/icons/ are committed; the plugin folders are rendered when
 * needed. A plugin's version comes from ClawHub: a plugin whose rendered files
 * differ from its latest published version gets the next patch version.
 *
 * Subcommands:
 *
 *   check                     check the catalog and icons
 *   examples                  rewrite the example plugins in toolkits/examples/
 *   sync [DATA]               add new toolkits from Composio's toolkit data to the catalog
 *   build --out DIR           render every plugin that differs from ClawHub into DIR
 *   validate --dir DIR ...    run ClawHub's validator on every plugin build wrote into DIR
 *   publish --dir DIR ...     upload every plugin build wrote into DIR, without waiting for ClawHub's scan
 *   verify ...                wait until every uploaded version is live on ClawHub
 */

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";

const execFileAsync = promisify(execFile);

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
export const TOOLKITS = path.join(REPO_ROOT, "toolkits");
export const CATALOG = path.join(TOOLKITS, "catalog.json");
export const EXCLUDED = path.join(TOOLKITS, "excluded.json");
export const ICONS = path.join(TOOLKITS, "icons");
// Committed renderings of one managed and one Instant plugin, so readers can see what is published.
export const EXAMPLES = path.join(TOOLKITS, "examples");
export const EXAMPLE_SLUGS = ["gmail", "tavily"] as const;
// Real versions come from ClawHub; the examples carry a placeholder and are never published.
export const EXAMPLE_VERSION = "0.0.0";
export const LICENSE = path.join(REPO_ROOT, "LICENSE");

export const PACKAGE_SCOPE = "@composio";
export const MCP_BASE_URL = "https://connect.composio.dev/mcp";
export const LOGO_BASE_URL = "https://logos.composio.dev/api";
export const REPOSITORY = "ComposioHQ/openclaw-plugin";
export const CLAWHUB_PACKAGES_API = "https://clawhub.ai/api/v1/packages";
// Composio's docs rebuild this from the toolkit catalog every few hours; it has descriptions,
// managed-auth schemes and Instant support for every toolkit.
export const COMPOSIO_TOOLKITS_URL = "https://docs.composio.dev/data/toolkits.json";
export const SLUG_PATTERN = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;
export const FIRST_VERSION = "0.1.0";
// ClawHub validations run this many at a time; each starts its own Plugin Inspector.
export const VALIDATE_CONCURRENCY = 4;
// Uploads take seconds, so publishing runs more at once; ClawHub scans each upload afterwards.
export const PUBLISH_CONCURRENCY = 16;
// ClawHub lookups run this many at a time; ClawHub resets connections under heavier load.
export const LOOKUP_CONCURRENCY = 8;
// A lookup that fails with a connection error, 429 or 5xx is retried after 1, 2 and 4 seconds.
export const LOOKUP_RETRY_DELAYS_SECONDS = [1, 2, 4] as const;

// ClawHub categories seen on published packages. Add one here once ClawHub accepts it.
export const CLAWHUB_CATEGORIES = new Set<string>([
  "agent-runtimes",
  "automation",
  "creative",
  "data-analytics",
  "developer-tools",
  "documents-files",
  "finance-payments",
  "inbox-collaboration",
  "infrastructure",
  "integrations",
  "media",
  "other",
  "productivity",
  "research",
  "sales-marketing",
  "scheduling",
  "tools",
  "web",
]);

// ClawHub category for each Composio category, for toolkits the catalog has not placed yet.
export const CLAWHUB_CATEGORY: Record<string, string> = {
  accounting: "finance-payments",
  "ads & conversion": "sales-marketing",
  "ai agents": "productivity",
  "ai assistants": "research",
  "ai content generation": "media",
  "ai meeting assistants": "productivity",
  "ai sales tools": "sales-marketing",
  "ai web scraping": "web",
  analytics: "data-analytics",
  "app builder": "developer-tools",
  "artificial intelligence": "research",
  "audio & speech": "media",
  "bookmark managers": "productivity",
  "business intelligence": "data-analytics",
  calendar: "scheduling",
  communication: "inbox-collaboration",
  "company data": "sales-marketing",
  crm: "sales-marketing",
  "customer support": "inbox-collaboration",
  databases: "data-analytics",
  "developer tools": "developer-tools",
  documents: "documents-files",
  "documents & ocr": "documents-files",
  ecommerce: "finance-payments",
  education: "productivity",
  email: "inbox-collaboration",
  "email newsletters": "sales-marketing",
  "event management": "scheduling",
  "file management & storage": "documents-files",
  "forms & surveys": "productivity",
  fundraising: "finance-payments",
  "hr talent & recruitment": "other",
  "human resources": "other",
  "images & design": "media",
  "legal & public records": "research",
  "lifestyle & entertainment": "other",
  "market data": "data-analytics",
  marketing: "sales-marketing",
  "marketing automation": "sales-marketing",
  "media generation": "media",
  notifications: "inbox-collaboration",
  "people & contact data": "sales-marketing",
  "phone & sms": "inbox-collaboration",
  "places & weather": "web",
  "product management": "productivity",
  productivity: "productivity",
  "project management": "productivity",
  "proposal & invoice management": "finance-payments",
  reviews: "data-analytics",
  "sales & crm": "sales-marketing",
  "scheduling & booking": "scheduling",
  "security & identity tools": "developer-tools",
  "seo & ai visibility": "sales-marketing",
  "server monitoring": "infrastructure",
  signatures: "documents-files",
  "social & creator data": "data-analytics",
  "social media accounts": "sales-marketing",
  spreadsheets: "documents-files",
  "task management": "productivity",
  "team chat": "inbox-collaboration",
  "team collaboration": "productivity",
  "time tracking software": "productivity",
  "url shortener": "sales-marketing",
  "video & audio": "media",
  "video conferencing": "scheduling",
  "web scraping & browser": "web",
  "web search & research": "research",
};

export const SAMPLE_DIFF_PATHS = [
  "README.md",
  "openclaw.plugin.json",
  "package.json",
  ".mcp.json",
  ".claude-plugin/plugin.json",
  "NOTICE",
  "LICENSE",
] as const;

export type AccessMode = "managed" | "instant";

export interface AccessCopy {
  readonly summary: string;
  readonly serverDescription: string;
  readonly pitch: string;
  readonly firstUse: string;
}

export interface CatalogEntry {
  slug: string;
  name: string;
  access: string;
  category: string;
  about: string;
  trademarkOwner?: string;
}

export interface ExcludedEntry {
  slug: string;
  reason: string;
}

export interface ComposioToolkitRecord {
  slug: string;
  name: string;
  category?: string;
  description?: string;
  managedAuth?: unknown;
  composioManagedAuthSchemes?: unknown[];
  instant?: { supported?: boolean } | null;
}

export interface PublishedPackageFiles {
  readonly version: string;
  readonly hashes: Record<string, string>;
}

export interface BuiltPlugin {
  readonly folder: string;
  readonly packageName: string;
  readonly version: string;
  readonly displayName: string;
  readonly categories: string[];
}

type CopyTemplateInput = {
  name: string;
  about: string;
};

// managed: the user connects their own account through Composio's managed OAuth.
// instant: Composio can run the toolkit's Instant tools on its own provider account, billed to the user's
//   credits; the user can still connect their own account, which then takes over.
const ACCESS_COPY: Record<AccessMode, (input: CopyTemplateInput) => AccessCopy> = {
  managed: ({ name, about }) => ({
    summary: `${about} Sign in with Composio to connect ${name} in OpenClaw.`,
    serverDescription: `Sign in to Composio, then connect your ${name} account the first time an agent needs it.`,
    pitch:
      `Composio handles the ${name} sign-in and keeps the connection, so there is no developer app, ` +
      "API key or token to set up.",
    firstUse:
      `Ask your agent to do something in ${name}. The first time, Composio gives you a link to connect ` +
      `your ${name} account.`,
  }),
  instant: ({ name, about }) => ({
    summary: `${about} Use ${name} in OpenClaw with Composio Instant, or connect your own account.`,
    serverDescription: `Sign in to Composio to use ${name} with Instant or your own ${name} account.`,
    pitch:
      `Start right away with Composio Instant: the ${name} tools it supports run on Composio's account, so ` +
      `there is no ${name} account or API key to set up. Instant calls are paid from your Composio credits ` +
      `at ${name}'s own prices, with no markup, and new Composio accounts include free starter credit.\n\n` +
      `To use the ${name} tools Instant doesn't cover, or your own ${name} plan, connect your ${name} account ` +
      `in Composio. Your agent then uses your account, and ${name} bills you as usual.`,
    firstUse:
      `Ask your agent to use ${name}. Instant tools work right away; for the others, Composio gives you a ` +
      `link to connect your ${name} account.`,
  }),
};

const VALID_ACCESS_MODES = Object.keys(ACCESS_COPY) as AccessMode[];

function isAccessMode(value: string): value is AccessMode {
  return Object.prototype.hasOwnProperty.call(ACCESS_COPY, value);
}

export interface ToolkitInput {
  slug: string;
  name: string;
  access: string;
  category: string;
  about: string;
  trademarkOwner: string | null;
}

/** One catalog entry: a Composio toolkit published as its own ClawHub plugin. */
export class Toolkit {
  readonly slug: string;
  readonly name: string;
  readonly access: string;
  readonly category: string;
  readonly about: string;
  readonly trademarkOwner: string | null;

  constructor({ slug, name, access, category, about, trademarkOwner }: ToolkitInput) {
    this.slug = slug;
    this.name = name;
    this.access = access;
    this.category = category;
    this.about = about;
    this.trademarkOwner = trademarkOwner;
  }

  get packageName(): string {
    return `${PACKAGE_SCOPE}/${this.slug}`;
  }

  get pluginId(): string {
    return `composio-${this.slug.replaceAll("_", "-")}`;
  }

  get displayName(): string {
    return `${this.name} (powered by Composio)`;
  }

  get mcpUrl(): string {
    return `${MCP_BASE_URL}/${this.slug}`;
  }

  get logoUrl(): string {
    return logoUrl(this.slug);
  }

  /** This toolkit's copy, with its name and summary filled in. */
  get copy(): AccessCopy {
    if (!isAccessMode(this.access)) {
      throw new Error(`Unknown access mode: ${this.access}`);
    }
    return ACCESS_COPY[this.access]({
      name: this.name,
      about: firstSentence(this.about),
    });
  }
}

/** A plugin whose rendered files differ from ClawHub's latest version, or that ClawHub doesn't have. */
export class Release {
  readonly toolkit: Toolkit;
  readonly liveVersion: string | null;

  constructor(toolkit: Toolkit, liveVersion: string | null) {
    this.toolkit = toolkit;
    this.liveVersion = liveVersion;
  }

  get version(): string {
    return this.liveVersion === null ? FIRST_VERSION : nextPatch(this.liveVersion);
  }
}

export function logoUrl(slug: string): string {
  return `${LOGO_BASE_URL}/${slug}`;
}

export function readJson<T>(filePath: string): T {
  return JSON.parse(readFileSync(filePath, "utf-8")) as T;
}

export function toolkitFromEntry(entry: CatalogEntry): Toolkit {
  return new Toolkit({
    slug: entry.slug,
    name: entry.name,
    access: entry.access,
    category: entry.category,
    about: entry.about,
    trademarkOwner: entry.trademarkOwner ?? null,
  });
}

export function loadEntries(catalogPath: string = CATALOG): CatalogEntry[] {
  return readJson<CatalogEntry[]>(catalogPath);
}

export function loadCatalog(catalogPath: string = CATALOG): Toolkit[] {
  return loadEntries(catalogPath).map(toolkitFromEntry);
}

export function loadExcluded(excludedPath: string = EXCLUDED): Record<string, string> {
  const result: Record<string, string> = {};
  for (const entry of readJson<ExcludedEntry[]>(excludedPath)) {
    result[entry.slug] = entry.reason;
  }
  return result;
}

let cachedLicenseText: string | undefined;

export function licenseText(): string {
  cachedLicenseText ??= readFileSync(LICENSE, "utf-8");
  return cachedLicenseText;
}

export function jsonText(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** Composio's toolkit descriptions often stop without a full stop; the README needs one. */
export function sentence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) {
    return trimmed;
  }
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/** First sentence of a toolkit description, for compact plugin manifest summaries. */
export function firstSentence(text: string): string {
  const normalized = sentence(text);
  const match = /(?<!\be\.g)(?<!\bi\.e)[.!?](?:\s+|$)/.exec(normalized);
  return match ? normalized.slice(0, match.index + 1) : normalized;
}

export function readme(toolkit: Toolkit): string {
  return `# ${toolkit.displayName}

${toolkit.about}

${toolkit.copy.pitch}

## Get started

1. Install the plugin:

   \`\`\`bash
   openclaw plugins install clawhub:${toolkit.packageName}
   \`\`\`

2. In OpenClaw, open **${toolkit.displayName}** under **Plugins** and select **Sign in** under **Accounts** to sign in to Composio.
3. ${toolkit.copy.firstUse}

## Details

- Package: \`${toolkit.packageName}\`
- Plugin and MCP server ID: \`${toolkit.pluginId}\`
- MCP server: \`${toolkit.mcpUrl}\` (Streamable HTTP, OAuth)
- Source: [${REPOSITORY}](https://github.com/${REPOSITORY})

The ${toolkit.name} logo belongs to its owner; see [NOTICE](NOTICE).
`;
}

export function notice(toolkit: Toolkit): string {
  const owner = toolkit.trademarkOwner ?? "its respective owner";
  const endorser = toolkit.trademarkOwner ?? "its owner";
  return (
    `assets/icon.source.svg is the ${toolkit.name} logo as served by Composio at ${toolkit.logoUrl}, ` +
    `and assets/icon.png is rendered from it. ${toolkit.name} is a trademark of ${owner}. The MIT ` +
    "license in LICENSE covers this plugin's manifests and documentation, not the logo or marks, " +
    `and no endorsement by ${endorser} is implied.\n\n` +
    `Composio's hosted service and ${toolkit.name} are subject to their own terms.\n`
  );
}

/** Every file of one plugin folder at a version, keyed by its path in the folder. */
export function renderedFiles(toolkit: Toolkit, version: string): Record<string, Buffer> {
  const summary = toolkit.copy.summary;
  // OpenClaw's manifest and the Claude-compatible .mcp.json describe the same server.
  const server = {
    url: toolkit.mcpUrl,
    description: toolkit.copy.serverDescription,
    auth: "oauth",
  };
  const texts: Record<string, string> = {
    "openclaw.plugin.json": jsonText({
      id: toolkit.pluginId,
      name: toolkit.displayName,
      version,
      description: summary,
      categories: [toolkit.category],
      configSchema: { type: "object", additionalProperties: false, properties: {} },
      mcpServers: { [toolkit.pluginId]: { ...server, transport: "streamable-http" } },
    }),
    ".mcp.json": jsonText({
      mcpServers: { [toolkit.pluginId]: { ...server, type: "http" } },
    }),
    ".claude-plugin/plugin.json": jsonText({
      name: toolkit.pluginId,
      version,
      description: summary,
      mcpServers: "./.mcp.json",
    }),
    "package.json": jsonText({
      name: toolkit.packageName,
      version,
      description: summary,
      license: "MIT",
      repository: {
        type: "git",
        url: `git+https://github.com/${REPOSITORY}.git`,
        directory: "toolkits",
      },
    }),
    "README.md": readme(toolkit),
    NOTICE: notice(toolkit),
    LICENSE: licenseText(),
  };

  const files: Record<string, Buffer> = {};
  for (const [relativePath, text] of Object.entries(texts)) {
    files[relativePath] = Buffer.from(text, "utf-8");
  }
  files["assets/icon.png"] = readFileSync(path.join(ICONS, `${toolkit.slug}.png`));
  files["assets/icon.source.svg"] = readFileSync(path.join(ICONS, `${toolkit.slug}.svg`));
  return files;
}

function isFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function catalogProblems(catalog: Toolkit[], excluded: Record<string, string>): string[] {
  const problems: string[] = [];
  const slugs = catalog.map((toolkit) => toolkit.slug);
  const sortedSlugs = [...slugs].sort();
  if (slugs.some((slug, index) => slug !== sortedSlugs[index])) {
    problems.push("catalog.json is not sorted by slug");
  }
  const slugSet = new Set(slugs);
  if (slugs.length !== slugSet.size) {
    problems.push("catalog.json lists a slug twice");
  }
  for (const toolkit of catalog) {
    if (!SLUG_PATTERN.test(toolkit.slug)) {
      problems.push(`${toolkit.slug}: not a lowercase toolkit slug`);
    }
    if (Object.prototype.hasOwnProperty.call(excluded, toolkit.slug)) {
      problems.push(`${toolkit.slug}: both published and excluded`);
    }
    if (!isAccessMode(toolkit.access)) {
      problems.push(`${toolkit.slug}: access must be one of ${VALID_ACCESS_MODES.join(", ")}`);
    }
    if (!CLAWHUB_CATEGORIES.has(toolkit.category)) {
      problems.push(`${toolkit.slug}: unknown ClawHub category '${toolkit.category}'`);
    }
    if (!toolkit.about.trim()) {
      problems.push(`${toolkit.slug}: about is empty`);
    }
    for (const suffix of [".png", ".svg"]) {
      if (!isFile(path.join(ICONS, `${toolkit.slug}${suffix}`))) {
        problems.push(`${toolkit.slug}: missing toolkits/icons/${toolkit.slug}${suffix}`);
      }
    }
  }
  if (existsSync(ICONS)) {
    const iconSlugs = new Set<string>();
    for (const name of readdirSync(ICONS)) {
      iconSlugs.add(path.parse(name).name);
    }
    const orphanSlugs = [...iconSlugs].filter((slug) => !slugSet.has(slug)).sort();
    for (const slug of orphanSlugs) {
      problems.push(`toolkits/icons/${slug}.*: no catalog entry`);
    }
  }
  return problems;
}

/** Every file of the example plugins, keyed by its POSIX path under toolkits/examples/. */
export function exampleFiles(): Record<string, Buffer> {
  const bySlug = new Map(loadCatalog().map((toolkit) => [toolkit.slug, toolkit]));
  const result: Record<string, Buffer> = {};
  for (const slug of EXAMPLE_SLUGS) {
    const toolkit = bySlug.get(slug);
    if (!toolkit) {
      throw new Error(`Example slug missing from catalog: ${slug}`);
    }
    for (const [relativePath, content] of Object.entries(renderedFiles(toolkit, EXAMPLE_VERSION))) {
      result[`${slug}/${relativePath}`] = content;
    }
  }
  return result;
}

export function writeFiles(root: string, files: Record<string, Buffer>): void {
  for (const [relativePath, content] of Object.entries(files)) {
    const fullPath = path.join(root, relativePath);
    mkdirSync(path.dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content);
  }
}

/** Make toolkits/examples/ exactly what the templates render, removing anything they no longer do. */
export function writeExamples(): number {
  rmSync(EXAMPLES, { recursive: true, force: true });
  writeFiles(EXAMPLES, exampleFiles());
  return 0;
}

/** Print the catalog's problems; nonzero when there are any. */
export function check(catalog?: Toolkit[]): number {
  const problems = catalogProblems(catalog ?? loadCatalog(), loadExcluded());
  for (const problem of problems) {
    console.error(problem);
  }
  return problems.length > 0 ? 1 : 0;
}

/** Composio's toolkit data, from a downloaded copy or else from the docs site. */
export async function composioToolkits(dataPath?: string): Promise<ComposioToolkitRecord[]> {
  if (dataPath !== undefined) {
    return readJson<ComposioToolkitRecord[]>(dataPath);
  }
  const response = await fetch(COMPOSIO_TOOLKITS_URL, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) {
    throw new Error(`Failed to fetch ${COMPOSIO_TOOLKITS_URL}: HTTP ${response.status}`);
  }
  return (await response.json()) as ComposioToolkitRecord[];
}

export interface SyncInput {
  toolkits: ComposioToolkitRecord[];
  catalogPath?: string;
  excludedPath?: string;
}

/** Add each Composio toolkit with managed auth or Instant access that the catalog lacks. */
export function sync({ toolkits, catalogPath = CATALOG, excludedPath = EXCLUDED }: SyncInput): number {
  const bySlug = new Map(toolkits.map((entry) => [entry.slug, entry]));
  const entries = loadEntries(catalogPath);
  const cataloged = new Set(entries.map((entry) => entry.slug));
  const excluded = loadExcluded(excludedPath);
  const known = new Set([...cataloged, ...Object.keys(excluded)]);

  const added: string[] = [];
  for (const slug of [...bySlug.keys()].sort()) {
    const entry = bySlug.get(slug);
    if (!entry) {
      continue;
    }
    const instant = Boolean(entry.instant?.supported);
    const managed = Boolean(
      entry.managedAuth || (entry.composioManagedAuthSchemes && entry.composioManagedAuthSchemes.length > 0),
    );
    if (known.has(slug) || !(instant || managed)) {
      continue;
    }
    entries.push({
      slug,
      name: entry.name,
      access: managed ? "managed" : "instant",
      category: CLAWHUB_CATEGORY[entry.category ?? ""] ?? "other",
      about: sentence(entry.description ?? ""),
    });
    added.push(slug);
  }

  entries.sort((left, right) => (left.slug < right.slug ? -1 : left.slug > right.slug ? 1 : 0));
  writeFileSync(catalogPath, jsonText(entries), "utf-8");
  console.log(`Added ${added.length}: ${added.length > 0 ? added.join(", ") : "none"}`);
  const gone = [...cataloged].filter((slug) => !bySlug.has(slug)).sort();
  if (gone.length > 0) {
    console.log(`In the catalog but no longer in Composio's data: ${gone.join(", ")}`);
  }
  return 0;
}

export function nextPatch(version: string): string {
  const parts = version.split(".").map((part) => Number.parseInt(part, 10));
  const [major, minor, patch] = parts;
  if (major === undefined || minor === undefined || patch === undefined || parts.some(Number.isNaN)) {
    throw new Error(`Invalid semver version: ${version}`);
  }
  return `${major}.${minor}.${patch + 1}`;
}

export interface ClawhubGetInput {
  packageName: string;
  subPath?: string;
  query?: Record<string, string>;
}

/** GET a package's ClawHub API resource; null when it does not exist. */
export async function clawhubGet({ packageName, subPath = "", query }: ClawhubGetInput): Promise<Buffer | null> {
  const search = query ? `?${new URLSearchParams(query).toString()}` : "";
  const url = `${CLAWHUB_PACKAGES_API}/${encodeURIComponent(packageName)}${subPath}${search}`;
  const retryDelays: Array<number | null> = [...LOOKUP_RETRY_DELAYS_SECONDS, null];

  for (const retrySeconds of retryDelays) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (response.status === 404) {
        return null;
      }
      if (!response.ok) {
        const retryable = response.status === 429 || response.status >= 500;
        if (retrySeconds === null || !retryable) {
          throw new Error(`ClawHub GET ${url} failed with HTTP ${response.status}`);
        }
      } else {
        return Buffer.from(await response.arrayBuffer());
      }
    } catch (error) {
      if (retrySeconds === null) {
        throw error;
      }
    }
    await delay(retrySeconds * 1000);
  }
  throw new Error("unreachable");
}

interface ClawhubPackageResponse {
  package: { latestVersion: string };
}

interface ClawhubVersionResponse {
  version: { files: Array<{ path: string; sha256: string }> };
}

export async function latestVersion(packageName: string): Promise<string | null> {
  const summary = await clawhubGet({ packageName });
  if (summary === null) {
    return null;
  }
  const parsed = JSON.parse(summary.toString("utf-8")) as ClawhubPackageResponse;
  return parsed.package.latestVersion;
}

/** ClawHub's latest version of a package and each of its files' SHA-256, or null if unpublished. */
export async function publishedFiles(packageName: string): Promise<PublishedPackageFiles | null> {
  const version = await latestVersion(packageName);
  if (version === null) {
    return null;
  }
  const payload = await clawhubGet({
    packageName,
    subPath: `/versions/${encodeURIComponent(version)}`,
  });
  if (payload === null) {
    return null;
  }
  const parsed = JSON.parse(payload.toString("utf-8")) as ClawhubVersionResponse;
  const hashes: Record<string, string> = {};
  for (const file of parsed.version.files) {
    hashes[file.path] = file.sha256;
  }
  return { version, hashes };
}

export function sha256s(files: Record<string, Buffer>): Record<string, string> {
  const hashes: Record<string, string> = {};
  for (const [relativePath, content] of Object.entries(files)) {
    hashes[relativePath] = createHash("sha256").update(content).digest("hex");
  }
  return hashes;
}

function hashesEqual(left: Record<string, string>, right: Record<string, string>): boolean {
  const leftKeys = Object.keys(left);
  if (leftKeys.length !== Object.keys(right).length) {
    return false;
  }
  return leftKeys.every((key) => left[key] === right[key]);
}

/** The release a toolkit needs, or null when ClawHub already has exactly what it renders to. */
export function releaseFor(toolkit: Toolkit, published: PublishedPackageFiles | null): Release | null {
  if (published === null) {
    return new Release(toolkit, null);
  }
  if (hashesEqual(sha256s(renderedFiles(toolkit, published.version)), published.hashes)) {
    return null;
  }
  return new Release(toolkit, published.version);
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      const item = items[index];
      if (item !== undefined) {
        results[index] = await worker(item);
      }
    }
  }

  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

export async function plan(catalog: Toolkit[]): Promise<Release[]> {
  const published = await mapWithConcurrency(catalog, LOOKUP_CONCURRENCY, (toolkit) =>
    publishedFiles(toolkit.packageName),
  );
  const releases: Release[] = [];
  for (const [index, toolkit] of catalog.entries()) {
    const release = releaseFor(toolkit, published[index] ?? null);
    if (release !== null) {
      releases.push(release);
    }
  }
  return releases;
}

export async function publishedText(packageName: string, version: string, filePath: string): Promise<string> {
  const content = await clawhubGet({
    packageName,
    subPath: "/file",
    query: { path: filePath, version },
  });
  if (content === null) {
    throw new Error(`Published file not found: ${packageName}@${version}/${filePath}`);
  }
  return content.toString("utf-8");
}

interface DiffOp {
  type: "equal" | "delete" | "insert";
  line: string;
}

export interface UnifiedDiffInput {
  before: string;
  after: string;
  fromLabel: string;
  toLabel: string;
  contextLines?: number;
}

/** Produce a standard unified diff for two multi-line strings. */
export function unifiedDiff({ before, after, fromLabel, toLabel, contextLines = 3 }: UnifiedDiffInput): string {
  const a = splitLines(before);
  const b = splitLines(after);
  const ops = diffLines(a, b);

  // Locate contiguous ranges of changed operations.
  const changeIndices: number[] = [];
  for (const [index, op] of ops.entries()) {
    if (op.type !== "equal") {
      changeIndices.push(index);
    }
  }
  if (changeIndices.length === 0) {
    return "";
  }

  const hunks: Array<{ start: number; end: number }> = [];
  for (const index of changeIndices) {
    const start = Math.max(0, index - contextLines);
    const end = Math.min(ops.length, index + contextLines + 1);
    const previous = hunks.at(-1);
    if (previous && start <= previous.end) {
      previous.end = Math.max(previous.end, end);
    } else {
      hunks.push({ start, end });
    }
  }

  // Track 1-based line numbers in `a` and `b` at each op index.
  const aLineAt = new Array<number>(ops.length + 1);
  const bLineAt = new Array<number>(ops.length + 1);
  let aLine = 1;
  let bLine = 1;
  for (const [index, op] of ops.entries()) {
    aLineAt[index] = aLine;
    bLineAt[index] = bLine;
    if (op.type !== "insert") {
      aLine += 1;
    }
    if (op.type !== "delete") {
      bLine += 1;
    }
  }
  aLineAt[ops.length] = aLine;
  bLineAt[ops.length] = bLine;

  const out = [`--- ${fromLabel}`, `+++ ${toLabel}`];
  for (const hunk of hunks) {
    const slice = ops.slice(hunk.start, hunk.end);
    let aCount = 0;
    let bCount = 0;
    for (const op of slice) {
      if (op.type !== "insert") {
        aCount += 1;
      }
      if (op.type !== "delete") {
        bCount += 1;
      }
    }
    const baseA = aLineAt[hunk.start] ?? 1;
    const baseB = bLineAt[hunk.start] ?? 1;
    const aStart = aCount === 0 ? baseA - 1 : baseA;
    const bStart = bCount === 0 ? baseB - 1 : baseB;
    out.push(`@@ -${aStart},${aCount} +${bStart},${bCount} @@`);
    for (const op of slice) {
      const prefix = op.type === "equal" ? " " : op.type === "delete" ? "-" : "+";
      out.push(`${prefix}${op.line}`);
    }
  }
  return out.join("\n");
}

function splitLines(text: string): string[] {
  if (!text) {
    return [];
  }
  const normalized = text.endsWith("\n") ? text.slice(0, -1) : text;
  return normalized.split("\n");
}

function diffLines(a: string[], b: string[]): DiffOp[] {
  const m = a.length;
  const n = b.length;
  const width = n + 1;
  const dp = new Int32Array((m + 1) * width);
  const at = (i: number, j: number): number => dp[i * width + j] ?? 0;

  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i * width + j] = a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }

  const ops: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    const lineA = a[i] ?? "";
    const lineB = b[j] ?? "";
    if (lineA === lineB) {
      ops.push({ type: "equal", line: lineA });
      i += 1;
      j += 1;
    } else if (at(i + 1, j) >= at(i, j + 1)) {
      ops.push({ type: "delete", line: lineA });
      i += 1;
    } else {
      ops.push({ type: "insert", line: lineB });
      j += 1;
    }
  }
  while (i < m) {
    ops.push({ type: "delete", line: a[i] ?? "" });
    i += 1;
  }
  while (j < n) {
    ops.push({ type: "insert", line: b[j] ?? "" });
    j += 1;
  }
  return ops;
}

export type FetchPublishedText = (packageName: string, version: string, filePath: string) => Promise<string> | string;

export interface SummaryMarkdownInput {
  releases: Release[];
  total: number;
  fetchText?: FetchPublishedText;
}

/** What a merge would publish, with one changed-file diff as a sample of what changes. */
export async function summaryMarkdown({
  releases,
  total,
  fetchText = publishedText,
}: SummaryMarkdownInput): Promise<string> {
  const added = releases.filter((release) => release.liveVersion === null);
  const updated = releases.filter((release) => release.liveVersion !== null);
  const lines = [
    "## Toolkit plugins",
    "",
    `Merging publishes ${releases.length} of ${total} plugins: ${added.length} new and ${updated.length} updated.`,
  ];
  if (releases.length > 0) {
    lines.push(
      "",
      "<details><summary>Plugins to publish</summary>",
      "",
      "| Package | ClawHub now | Publishes |",
      "|---|---|---|",
      ...releases.map(
        (release) =>
          `| \`${release.toolkit.packageName}\` | ${release.liveVersion ?? "not published"} | ${release.version} |`,
      ),
      "",
      "</details>",
    );
  }
  const sample = updated[0];
  if (sample !== undefined) {
    const liveVersion = sample.liveVersion;
    if (liveVersion === null) {
      throw new Error("Expected updated release to have a live version");
    }
    const sameVersionFiles = renderedFiles(sample.toolkit, liveVersion);
    const nextVersionFiles = renderedFiles(sample.toolkit, sample.version);
    for (const filePath of SAMPLE_DIFF_PATHS) {
      const sameFile = sameVersionFiles[filePath];
      const nextFile = nextVersionFiles[filePath];
      if (!sameFile || !nextFile) {
        continue;
      }
      const before = await fetchText(sample.toolkit.packageName, liveVersion, filePath);
      if (before === sameFile.toString("utf-8")) {
        continue;
      }
      const after = nextFile.toString("utf-8");
      const diff = unifiedDiff({
        before,
        after,
        fromLabel: `${sample.toolkit.packageName}@${liveVersion}/${filePath}`,
        toLabel: `${sample.toolkit.packageName}@${sample.version}/${filePath}`,
      });
      lines.push(
        "",
        `Sample: \`${filePath}\` of \`${sample.toolkit.packageName}\`.`,
        "",
        "```diff",
        diff.trimEnd(),
        "```",
      );
      break;
    }
  }
  return `${lines.join("\n")}\n`;
}

/** Set a step output when running in GitHub Actions. */
export function writeGithubOutput(name: string, value: string): void {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (outputPath) {
    appendFileSync(outputPath, `${name}=${value}\n`, "utf-8");
  }
}

export interface BuildInput {
  outDir: string;
  summaryPath?: string | undefined;
}

/** Render every plugin that differs from ClawHub into outDir, one folder each. */
export async function build({ outDir, summaryPath }: BuildInput): Promise<number> {
  const catalog = loadCatalog();
  if (check(catalog) !== 0) {
    return 1;
  }
  const releases = await plan(catalog);
  for (const release of releases) {
    writeFiles(path.join(outDir, release.toolkit.slug), renderedFiles(release.toolkit, release.version));
  }
  const report = await summaryMarkdown({ releases, total: catalog.length });
  if (summaryPath) {
    appendFileSync(summaryPath, report, "utf-8");
  }
  // Lets a workflow skip validating or publishing when nothing changed.
  writeGithubOutput("count", String(releases.length));
  console.log(report);
  return 0;
}

interface PackageManifest {
  name: string;
  version: string;
}

interface OpenClawManifest {
  name: string;
  categories: string[];
}

export function builtPlugins(outDir: string): BuiltPlugin[] {
  const entries = readdirSync(outDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));

  return entries.map((entry) => {
    const folder = path.join(outDir, entry.name);
    const pkg = readJson<PackageManifest>(path.join(folder, "package.json"));
    const manifest = readJson<OpenClawManifest>(path.join(folder, "openclaw.plugin.json"));
    return {
      folder,
      packageName: pkg.name,
      version: pkg.version,
      displayName: manifest.name,
      categories: manifest.categories,
    };
  });
}

interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

async function runCommand(args: string[]): Promise<CommandResult> {
  const [executable, ...rest] = args;
  if (!executable) {
    throw new Error("Command cannot be empty");
  }
  try {
    const { stdout, stderr } = await execFileAsync(executable, rest, {
      cwd: REPO_ROOT,
      maxBuffer: 10 * 1024 * 1024,
    });
    return { exitCode: 0, stdout, stderr };
  } catch (error) {
    const execError = error as NodeJS.ErrnoException & {
      code?: number | string;
      stdout?: string;
      stderr?: string;
    };
    return {
      exitCode: typeof execError.code === "number" ? execError.code : 1,
      stdout: execError.stdout ?? "",
      stderr: execError.stderr ?? execError.message,
    };
  }
}

interface RunEachInput {
  plugins: BuiltPlugin[];
  command: (plugin: BuiltPlugin) => string[];
  action: string;
  concurrency: number;
}

/** Run one ClawHub CLI command per plugin, a few at a time; return the plugins it failed for. */
async function runEach({ plugins, command, action, concurrency }: RunEachInput): Promise<BuiltPlugin[]> {
  const results = await mapWithConcurrency(plugins, concurrency, (plugin) => runCommand(command(plugin)));
  const failed: BuiltPlugin[] = [];
  for (const [index, plugin] of plugins.entries()) {
    const result = results[index];
    if (!result) {
      continue;
    }
    console.log(`::group::${action} ${plugin.packageName} ${plugin.version}`);
    console.log(result.stdout + result.stderr);
    console.log("::endgroup::");
    if (result.exitCode !== 0) {
      failed.push(plugin);
      console.log(`::error::${action} ${plugin.packageName} ${plugin.version} failed.`);
    }
  }
  console.log(`${action}: ${plugins.length - failed.length} of ${plugins.length} succeeded.`);
  return failed;
}

export interface ValidateInput {
  dir: string;
  clawhub: string;
  openclawVersion: string;
}

export async function validate({ dir, clawhub, openclawVersion }: ValidateInput): Promise<number> {
  const reportsDir = mkdtempSync(path.join(os.tmpdir(), "toolkit-plugins-validate-"));
  try {
    const failed = await runEach({
      plugins: builtPlugins(dir),
      command: (plugin) => [
        clawhub,
        "package",
        "validate",
        plugin.folder,
        "--out",
        path.join(reportsDir, path.basename(plugin.folder)),
        "--openclaw-version",
        openclawVersion,
        "--json",
      ],
      action: "Validate",
      concurrency: VALIDATE_CONCURRENCY,
    });
    return failed.length > 0 ? 1 : 0;
  } finally {
    rmSync(reportsDir, { recursive: true, force: true });
  }
}

export interface PublishInput {
  dir: string;
  clawhub: string;
  changelog: string;
  sourceRepo: string;
  sourceCommit: string;
  sourceRef: string;
  manualOverrideReason: string;
}

export async function publish({
  dir,
  clawhub,
  changelog,
  sourceRepo,
  sourceCommit,
  sourceRef,
  manualOverrideReason,
}: PublishInput): Promise<number> {
  const plugins = builtPlugins(dir);
  const failed = await runEach({
    plugins,
    command: (plugin) => {
      const args = [
        clawhub,
        "package",
        "publish",
        plugin.folder,
        "--family",
        "bundle-plugin",
        "--name",
        plugin.packageName,
        "--display-name",
        plugin.displayName,
        "--owner",
        "composio",
        "--version",
        plugin.version,
        "--changelog",
        changelog || `Release ${plugin.version}`,
        "--tags",
        "latest",
        "--categories",
        plugin.categories.join(","),
        "--source-repo",
        sourceRepo,
        "--source-commit",
        sourceCommit,
        "--source-ref",
        sourceRef,
        "--source-path",
        "toolkits",
        "--json",
      ];
      if (manualOverrideReason) {
        args.push("--manual-override-reason", manualOverrideReason);
      }
      return args;
    },
    action: "Publish",
    concurrency: PUBLISH_CONCURRENCY,
  });

  const failedSet = new Set(failed);
  const uploaded = plugins
    .filter((plugin) => !failedSet.has(plugin))
    .map((plugin) => ({ package: plugin.packageName, version: plugin.version }));
  // Hands the uploads to the job that waits for them to go live.
  writeGithubOutput("uploaded", JSON.stringify(uploaded));
  return failed.length > 0 ? 1 : 0;
}

export interface VerifyInput {
  uploadedJson: string;
  clawhub: string;
  timeoutMinutes: number;
  intervalSeconds: number;
}

interface UploadedEntry {
  package: string;
  version: string;
}

/** Wait until each uploaded version is ClawHub's latest; then name any that never went live. */
export async function verify({ uploadedJson, clawhub, timeoutMinutes, intervalSeconds }: VerifyInput): Promise<number> {
  const uploads = JSON.parse(uploadedJson) as UploadedEntry[];
  let waiting = new Map<string, string>(uploads.map((upload) => [upload.package, upload.version]));
  const total = waiting.size;
  const deadlineMs = performance.now() + timeoutMinutes * 60_000;

  while (waiting.size > 0) {
    // ClawHub scans each upload for several minutes, so look only after a wait.
    await delay(intervalSeconds * 1000);
    const pendingEntries = [...waiting.entries()];
    const liveVersions = await mapWithConcurrency(pendingEntries, LOOKUP_CONCURRENCY, ([pkg]) => latestVersion(pkg));
    const stillWaiting = new Map<string, string>();
    for (const [index, [pkg, expectedVersion]] of pendingEntries.entries()) {
      if (liveVersions[index] !== expectedVersion) {
        stillWaiting.set(pkg, expectedVersion);
      }
    }
    waiting = stillWaiting;
    console.log(`${total - waiting.size} of ${total} live on ClawHub.`);
    if (performance.now() >= deadlineMs) {
      break;
    }
  }

  for (const [pkg, version] of [...waiting.entries()].sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  )) {
    const status = await runCommand([clawhub, "package", "moderation-status", pkg, "--json"]);
    console.log(`::error::${pkg} ${version} is not live after ${timeoutMinutes} minutes.`);
    console.log(`::group::ClawHub moderation status for ${pkg}`);
    console.log(status.stdout + status.stderr);
    console.log("::endgroup::");
  }
  return waiting.size > 0 ? 1 : 0;
}

function requireOption(value: string | undefined, flag: string): string {
  if (!value) {
    throw new Error(`Missing required option --${flag}`);
  }
  return value;
}

function parsePositiveInt(value: string | undefined, fallback: number, flag: string): number {
  if (value === undefined) {
    return fallback;
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Invalid integer for --${flag}: ${value}`);
  }
  return parsed;
}

const USAGE = `Usage: node scripts/toolkit-plugins.ts <command> [options]

Commands:
  check                     check the catalog and icons
  examples                  rewrite the example plugins in toolkits/examples/
  sync [DATA]               add new toolkits from Composio's toolkit data to the catalog
  build --out DIR           render every plugin that differs from ClawHub into DIR
  validate --dir DIR ...    run ClawHub's validator on every plugin build wrote into DIR
  publish --dir DIR ...     upload every plugin build wrote into DIR, without waiting for ClawHub's scan
  verify ...                wait until every uploaded version is live on ClawHub
`;

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const [command, ...rest] = argv;
  if (!command || command === "-h" || command === "--help") {
    console.log(USAGE);
    return command ? 0 : 2;
  }

  if (command === "check") {
    return check();
  }
  if (command === "examples") {
    return writeExamples();
  }
  if (command === "sync") {
    const { positionals } = parseArgs({ args: rest, allowPositionals: true });
    return sync({ toolkits: await composioToolkits(positionals[0]) });
  }
  if (command === "build") {
    const { values } = parseArgs({
      args: rest,
      options: {
        out: { type: "string" },
        summary: { type: "string" },
      },
    });
    return build({
      outDir: path.resolve(requireOption(values.out, "out")),
      summaryPath: values.summary ? path.resolve(values.summary) : undefined,
    });
  }
  if (command === "validate") {
    const { values } = parseArgs({
      args: rest,
      options: {
        dir: { type: "string" },
        clawhub: { type: "string" },
        "openclaw-version": { type: "string" },
      },
    });
    return validate({
      dir: path.resolve(requireOption(values.dir, "dir")),
      clawhub: requireOption(values.clawhub, "clawhub"),
      openclawVersion: requireOption(values["openclaw-version"], "openclaw-version"),
    });
  }
  if (command === "publish") {
    const { values } = parseArgs({
      args: rest,
      options: {
        dir: { type: "string" },
        clawhub: { type: "string" },
        changelog: { type: "string" },
        "source-repo": { type: "string" },
        "source-commit": { type: "string" },
        "source-ref": { type: "string" },
        "manual-override-reason": { type: "string" },
      },
    });
    return publish({
      dir: path.resolve(requireOption(values.dir, "dir")),
      clawhub: requireOption(values.clawhub, "clawhub"),
      changelog: values.changelog ?? "",
      sourceRepo: requireOption(values["source-repo"], "source-repo"),
      sourceCommit: requireOption(values["source-commit"], "source-commit"),
      sourceRef: requireOption(values["source-ref"], "source-ref"),
      manualOverrideReason: values["manual-override-reason"] ?? "",
    });
  }
  if (command === "verify") {
    const { values } = parseArgs({
      args: rest,
      options: {
        uploaded: { type: "string" },
        clawhub: { type: "string" },
        "timeout-minutes": { type: "string" },
        "interval-seconds": { type: "string" },
      },
    });
    return verify({
      uploadedJson: requireOption(values.uploaded, "uploaded"),
      clawhub: requireOption(values.clawhub, "clawhub"),
      timeoutMinutes: parsePositiveInt(values["timeout-minutes"], 60, "timeout-minutes"),
      intervalSeconds: parsePositiveInt(values["interval-seconds"], 60, "interval-seconds"),
    });
  }

  console.error(`Unknown command: ${command}\n\n${USAGE}`);
  return 2;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      console.error(error);
      process.exitCode = 1;
    });
}

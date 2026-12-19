import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  EXAMPLES,
  Release,
  Toolkit,
  catalogProblems,
  exampleFiles,
  firstSentence,
  jsonText,
  loadCatalog,
  loadExcluded,
  releaseFor,
  renderedFiles,
  sha256s,
  summaryMarkdown,
  sync,
} from "../scripts/toolkit-plugins.ts";

function rendered(toolkit: Toolkit, version = "1.2.3"): Record<string, Buffer> {
  return renderedFiles(toolkit, version);
}

function renderedText(toolkit: Toolkit, filePath: string, version = "1.2.3"): string {
  const content = rendered(toolkit, version)[filePath];
  assert.ok(content, `Missing rendered file: ${filePath}`);
  return content.toString("utf-8");
}

function renderedJson<T = Record<string, unknown>>(toolkit: Toolkit, filePath: string): T {
  return JSON.parse(renderedText(toolkit, filePath)) as T;
}

function walkFiles(root: string, prefix = ""): Record<string, Buffer> {
  const result: Record<string, Buffer> = {};
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      Object.assign(result, walkFiles(full, relative));
    } else if (entry.isFile()) {
      result[relative] = readFileSync(full);
    }
  }
  return result;
}

describe("CatalogTests", () => {
  it("catalog and icons pass the check", () => {
    const problems = catalogProblems(loadCatalog(), loadExcluded());
    assert.deepEqual(problems, []);
  });

  it("committed examples are what the templates render", () => {
    const expected = exampleFiles();
    const committed = walkFiles(EXAMPLES);
    const fix = "run: node scripts/toolkit-plugins.ts examples";

    assert.deepEqual(Object.keys(committed).sort(), Object.keys(expected).sort(), fix);
    for (const [relativePath, content] of Object.entries(expected)) {
      assert.deepEqual(committed[relativePath], content, `${relativePath}: ${fix}`);
    }
  });

  it("each plugin serves its own toolkit from Composio", () => {
    for (const toolkit of loadCatalog()) {
      const manifest = renderedJson<{
        id: string;
        name: string;
        version: string;
        mcpServers: Record<string, { url: string; auth: string; transport: string }>;
      }>(toolkit, "openclaw.plugin.json");
      const pkg = renderedJson<{ name: string; version: string }>(toolkit, "package.json");
      const pluginId = `composio-${toolkit.slug.replaceAll("_", "-")}`;

      assert.equal(pkg.name, `@composio/${toolkit.slug}`);
      assert.equal(pkg.version, "1.2.3");
      assert.equal(manifest.id, pluginId);
      assert.equal(manifest.name, `${toolkit.name} (powered by Composio)`);
      assert.equal(manifest.version, "1.2.3");
      assert.deepEqual(Object.keys(manifest.mcpServers), [pluginId]);

      const server = manifest.mcpServers[pluginId];
      assert.ok(server, `Missing server ${pluginId}`);
      assert.equal(server.url, `https://connect.composio.dev/mcp/${toolkit.slug}`);
      assert.equal(server.auth, "oauth");
      assert.equal(server.transport, "streamable-http");

      const bundle = renderedJson<{ mcpServers: Record<string, { url: string }> }>(toolkit, ".mcp.json").mcpServers[
        pluginId
      ];
      assert.ok(bundle, `Missing bundle server ${pluginId}`);
      assert.equal(bundle.url, server.url);
    }
  });

  it("instant plugins offer Instant and the user's own account", () => {
    for (const toolkit of loadCatalog()) {
      const readmeText = renderedText(toolkit, "README.md");
      assert.ok(readmeText.includes(`connect your ${toolkit.name} account`), toolkit.slug);
      if (toolkit.access === "instant") {
        assert.ok(readmeText.includes(`there is no ${toolkit.name} account or API key to set up`), toolkit.slug);
        assert.ok(readmeText.includes("Composio credits"), toolkit.slug);
      } else {
        assert.ok(!readmeText.includes("credits"), toolkit.slug);
      }
    }
  });

  it("each plugin manifest includes its catalog description and name", () => {
    for (const toolkit of loadCatalog()) {
      const expectedLead = firstSentence(toolkit.about);
      const manifestDesc = renderedJson<{ description: string }>(toolkit, "openclaw.plugin.json").description;
      const packageDesc = renderedJson<{ description: string }>(toolkit, "package.json").description;
      const claudeDesc = renderedJson<{ description: string }>(toolkit, ".claude-plugin/plugin.json").description;

      assert.equal(manifestDesc, packageDesc);
      assert.equal(manifestDesc, claudeDesc);
      assert.ok(manifestDesc.startsWith(expectedLead), manifestDesc);
      assert.ok(manifestDesc.includes(toolkit.name), manifestDesc);
      assert.ok(manifestDesc.includes("Composio"), manifestDesc);
      assert.ok(manifestDesc.includes("OpenClaw"), manifestDesc);

      // Multi-sentence catalog entries stay concise in manifests while keeping full text in README.
      if (expectedLead !== toolkit.about) {
        assert.ok(!manifestDesc.includes(toolkit.about), manifestDesc);
        assert.ok(renderedText(toolkit, "README.md").includes(toolkit.about), toolkit.slug);
      }
    }
  });

  it("firstSentence and summary handle domains, abbreviations, and braces", () => {
    assert.equal(
      firstSentence("PDF.co handles files, e.g. invoices. Extra details follow."),
      "PDF.co handles files, e.g. invoices.",
    );
    assert.equal(
      firstSentence("akta.pro provides data, i.e. signals. Second paragraph."),
      "akta.pro provides data, i.e. signals.",
    );

    const custom = new Toolkit({
      slug: "demo",
      name: "Demo",
      access: "managed",
      category: "tools",
      about: "Run templates like {foo} cleanly. Extra details.",
      trademarkOwner: null,
    });
    assert.ok(custom.copy.summary.startsWith("Run templates like {foo} cleanly."));
    assert.ok(custom.copy.summary.includes("Demo"));
  });
});

describe("ReleaseTests", () => {
  const firstToolkit = loadCatalog()[0];
  if (!firstToolkit) {
    throw new Error("Catalog is unexpectedly empty");
  }
  const toolkit = firstToolkit;

  it("an unpublished plugin starts at the first version", () => {
    const release = releaseFor(toolkit, null);
    assert.ok(release !== null);
    assert.equal(release.liveVersion, null);
    assert.equal(release.version, "0.1.0");
  });

  it("a plugin ClawHub already has is not released again", () => {
    const live = sha256s(rendered(toolkit, "0.4.2"));
    assert.equal(releaseFor(toolkit, { version: "0.4.2", hashes: live }), null);
  });

  it("a changed plugin gets the next patch version", () => {
    const live = sha256s(rendered(toolkit, "0.4.2"));
    live["README.md"] = "0".repeat(64);
    const release = releaseFor(toolkit, { version: "0.4.2", hashes: live });
    assert.ok(release !== null);
    assert.equal(release.liveVersion, "0.4.2");
    assert.equal(release.version, "0.4.3");
  });

  it("summaryMarkdown diffs changed manifest when README is unchanged", async () => {
    const release = new Release(toolkit, "0.1.0");
    const oldManifest = JSON.parse(renderedText(toolkit, "openclaw.plugin.json", "0.1.0")) as Record<string, unknown>;
    oldManifest.description = "Old boilerplate description.";
    const published: Record<string, string> = {
      "README.md": renderedText(toolkit, "README.md", "0.1.0"),
      "openclaw.plugin.json": jsonText(oldManifest),
    };

    const summary = await summaryMarkdown({
      releases: [release],
      total: 1,
      fetchText: (_pkg, _ver, filePath) => {
        const text = published[filePath];
        assert.ok(text !== undefined, `Unexpected fetchText path: ${filePath}`);
        return text;
      },
    });

    assert.ok(summary.includes("openclaw.plugin.json"), summary);
    assert.ok(summary.includes('-  "description": "Old boilerplate description.",'), summary);
    assert.ok(summary.includes(`+  "description": "${toolkit.copy.summary}",`), summary);
  });
});

describe("SyncTests", () => {
  it("sync adds new managed and instant toolkits only", () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), "toolkit-plugins-sync-"));
    try {
      const catalogPath = path.join(tempDir, "catalog.json");
      const excludedPath = path.join(tempDir, "excluded.json");
      writeFileSync(
        catalogPath,
        JSON.stringify([
          {
            slug: "gmail",
            name: "Gmail",
            access: "managed",
            category: "inbox-collaboration",
            about: "Email.",
          },
        ]),
        "utf-8",
      );
      writeFileSync(excludedPath, JSON.stringify([{ slug: "notion", reason: "OpenClaw has one." }]), "utf-8");

      const toolkits = [
        {
          slug: "gmail",
          name: "Gmail",
          category: "email",
          description: "Email",
          composioManagedAuthSchemes: ["OAUTH2"],
        },
        {
          slug: "notion",
          name: "Notion",
          category: "documents",
          description: "Docs",
          composioManagedAuthSchemes: ["OAUTH2"],
        },
        {
          slug: "tavily",
          name: "Tavily",
          category: "web search & research",
          description: "Search the web",
          instant: { supported: true },
        },
        {
          slug: "pipedrive",
          name: "Pipedrive",
          category: "crm",
          description: "CRM.",
          managedAuth: true,
        },
        {
          slug: "weatherbit",
          name: "Weatherbit",
          category: "places & weather",
          description: "Weather.",
        },
      ];

      const originalLog = console.log;
      console.log = () => {};
      try {
        sync({ toolkits, catalogPath, excludedPath });
      } finally {
        console.log = originalLog;
      }

      const parsed = JSON.parse(readFileSync(catalogPath, "utf-8")) as Array<Record<string, string>>;
      const entries = Object.fromEntries(parsed.map((entry) => [entry.slug, entry]));
      assert.deepEqual(Object.keys(entries).sort(), ["gmail", "pipedrive", "tavily"]);
      assert.equal(entries.gmail.about, "Email.");
      assert.equal(entries.tavily.access, "instant");
      assert.equal(entries.tavily.category, "research");
      assert.equal(entries.tavily.about, "Search the web.");
      assert.equal(entries.pipedrive.access, "managed");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

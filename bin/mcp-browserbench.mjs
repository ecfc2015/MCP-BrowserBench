#!/usr/bin/env node
/**
 * MCP-BrowserBench v1.0.0 — Open, Neutral, Zero-Dependency MCP Browser Benchmark Harness
 *
 * Benchmarks ANY Model Context Protocol (MCP) browser server side-by-side on identical live URLs:
 *   - Real UTF-8 response bytes & LLM token estimates (both chars/4 and BPE-style)
 *   - Cold startup latency & per-page wall-clock latency (ms)
 *   - Honest process-tree Peak RAM (MB)
 *   - Generates Terminal summary + Copy-Paste Markdown report + Interactive HTML visual scorecard
 *
 * License: MIT (© 2026 Mahmud Hamam / Hamam Tech)
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { StdioMcpClient, sampleProcessTreeRamMb } from "../lib/mcp-client.mjs";
import { extractMcpContentText, measurePayload } from "../lib/tokenizers.mjs";
import { writeReports } from "../lib/reporters.mjs";

const VERSION = "1.0.0";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const presetsPath = path.join(__dirname, "..", "presets", "servers.json");
const presets = JSON.parse(fs.readFileSync(presetsPath, "utf8"));

function parseCli(argv) {
  const opts = {
    targets: ["hamam-markdown", "hamam-dom", "hamam-batch"],
    customServers: [],
    urls: presets.defaultUrls,
    outDir: path.join(process.cwd(), "results"),
    withBaseline: true,
    list: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") opts.help = true;
    else if (a === "--list") opts.list = true;
    else if (a === "--no-baseline") opts.withBaseline = false;
    else if (a.startsWith("--targets=")) {
      opts.targets = a.slice(10).split(",").map((s) => s.trim()).filter(Boolean);
    } else if (a.startsWith("--out=")) {
      opts.outDir = path.resolve(a.slice(6));
    } else if (a.startsWith("--urls=")) {
      const raw = a.slice(7).split(",").map((s) => s.trim()).filter(Boolean);
      opts.urls = raw.map((u) => {
        try {
          return { label: new URL(u).hostname, url: u };
        } catch {
          return { label: u, url: u };
        }
      });
    } else if (a.startsWith("--custom=")) {
      // Format: --custom="Name|command|arg1 arg2 ..."
      const parts = a.slice(9).split("|");
      if (parts.length >= 2) {
        opts.customServers.push({
          id: `custom-${opts.customServers.length + 1}`,
          name: parts[0].trim(),
          command: parts[1].trim(),
          args: parts[2] ? parts[2].trim().split(/\s+/).filter(Boolean) : [],
          strategy: "auto",
        });
      }
    }
  }
  return opts;
}

function showHelp() {
  console.log(`MCP-BrowserBench v${VERSION} — Open, Neutral MCP Browser Benchmark Harness (MIT)

Usage:
  npx mcp-browserbench [options]
  node bin/mcp-browserbench.mjs [options]

Options:
  --targets=LIST        Comma-separated server presets (default: hamam-markdown,hamam-dom,hamam-batch)
                        Available presets: ${Object.keys(presets.servers).join(", ")}
  --custom="N|CMD|ARGS" Add any custom stdio MCP browser server to benchmark side-by-side
  --urls=U1,U2,...      Override default test URLs (Wikipedia, Hacker News, GitHub)
  --out=DIR             Output directory for scorecard.html, benchmark-report.md & results.json
  --no-baseline         Skip raw rendered DOM (outerHTML) baseline measurement
  --list                List built-in server presets
  --help                Show this help

Examples:
  node bin/mcp-browserbench.mjs --targets=hamam-markdown,playwright-mcp
  node bin/mcp-browserbench.mjs --targets=hamam-markdown,chrome-devtools-mcp
  node bin/mcp-browserbench.mjs --targets=hamam-markdown --custom="My MCP|node|./my-mcp.mjs"
`);
}

function pickTool(tools, candidates) {
  const names = tools.map((t) => t.name);
  for (const c of candidates) {
    if (names.includes(c)) return c;
  }
  return null;
}

async function runPageForServer(client, serverDef, tools, url) {
  const strategy = serverDef.strategy || "auto";

  if (strategy === "hamam-single-call-markdown") {
    const r = await client.callTool("browser_navigate", {
      url,
      turbo: true,
      waitMs: 350,
      include_markdown: true,
    });
    const text = extractMcpContentText(r.result);
    let mdText = text;
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed.markdown === "string") mdText = parsed.markdown;
    } catch {}
    return { latencyMs: r.elapsedMs, payloadText: mdText, mcpCalls: 1 };
  }

  if (strategy === "hamam-single-call-dom") {
    const r = await client.callTool("browser_navigate", {
      url,
      turbo: true,
      waitMs: 350,
      include_dom_map: true,
    });
    const text = extractMcpContentText(r.result);
    let domText = text;
    try {
      const parsed = JSON.parse(text);
      if (parsed && parsed.dom_map !== undefined) {
        domText = typeof parsed.dom_map === "string" ? parsed.dom_map : JSON.stringify(parsed.dom_map);
      }
    } catch {}
    return { latencyMs: r.elapsedMs, payloadText: domText, mcpCalls: 1 };
  }

  if (strategy === "hamam-batch") {
    const r = await client.callTool("browser_batch", {
      steps: [
        { action: "navigate", url, turbo: true, waitMs: 350 },
        { action: "get_markdown" },
        { action: "get_dom_map" },
      ],
    });
    return { latencyMs: r.elapsedMs, payloadText: extractMcpContentText(r.result), mcpCalls: 1 };
  }

  // Generic Auto-Discovery Strategy (works with @playwright/mcp, chrome-devtools-mcp, puppeteer-mcp, etc.)
  const navTool = pickTool(tools, [
    "browser_navigate",
    "navigate_page",
    "playwright_navigate",
    "puppeteer_navigate",
    "navigate",
    "open_url",
  ]);
  const readTool = pickTool(tools, [
    "browser_snapshot",
    "take_snapshot",
    "browser_get_markdown",
    "get_markdown",
    "page_snapshot",
    "browser_get_dom_map",
    "get_page_content",
  ]);

  if (!navTool) {
    throw new Error(`Could not auto-detect navigate tool from [${tools.map((t) => t.name).join(", ")}]`);
  }

  let totalMs = 0;
  let calls = 0;
  const navRes = await client.callTool(navTool, { url });
  totalMs += navRes.elapsedMs;
  calls += 1;
  let payloadText = extractMcpContentText(navRes.result);

  // If the navigate tool itself returned only a short status message and a dedicated snapshot/read tool exists, call it
  if (readTool && payloadText.length < 600) {
    const readRes = await client.callTool(readTool, {});
    totalMs += readRes.elapsedMs;
    calls += 1;
    payloadText = extractMcpContentText(readRes.result);
  }

  return { latencyMs: totalMs, payloadText, mcpCalls: calls };
}

async function captureRenderedDomBaseline(urls) {
  // Uses Hamam Browser's /api/eval on a clean headless session if installed, measuring real rendered outerHTML
  const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const candidates = [
    path.join(localApp, "HamamBrowser", "App", "HamamBrowser.exe"),
    path.join(os.homedir(), ".hamam-browser", "app", "HamamBrowser.exe"),
    "/usr/bin/hamam-browser",
  ];
  const exe = candidates.find((p) => fs.existsSync(p));
  if (!exe) return null;

  const { spawn } = await import("node:child_process");
  const net = await import("node:net");
  const crypto = await import("node:crypto");
  const port = 19459;
  const token = crypto.randomBytes(10).toString("hex");

  const reqJson = (method, urlPath, bodyObj = null) =>
    new Promise((resolve, reject) => {
      const payload = bodyObj ? Buffer.from(JSON.stringify(bodyObj), "utf8") : Buffer.alloc(0);
      const lines = [
        `${method} ${urlPath} HTTP/1.1`,
        `Host: 127.0.0.1:${port}`,
        `X-Hamam-Token: ${token}`,
        `Connection: close`,
      ];
      if (payload.length) {
        lines.push("Content-Type: application/json; charset=utf-8");
        lines.push(`Content-Length: ${payload.length}`);
      }
      const sock = net.createConnection({ host: "127.0.0.1", port });
      const chunks = [];
      let done = false;
      const finish = (e, v) => {
        if (done) return;
        done = true;
        sock.destroy();
        e ? reject(e) : resolve(v);
      };
      sock.setTimeout(25000, () => finish(new Error("Baseline HTTP timeout")));
      sock.on("error", finish);
      sock.on("connect", () => {
        sock.write(Buffer.from(lines.join("\r\n") + "\r\n\r\n", "ascii"));
        if (payload.length) sock.write(payload);
      });
      sock.on("data", (c) => chunks.push(c));
      sock.on("end", () => {
        const full = Buffer.concat(chunks);
        const sep = full.indexOf("\r\n\r\n");
        if (sep < 0) return finish(new Error("Empty baseline HTTP"));
        try {
          finish(null, JSON.parse(full.subarray(sep + 4).toString("utf8").trim()));
        } catch (err) {
          finish(err);
        }
      });
    });

  const child = spawn(
    exe,
    ["--new-window", "--mcp", `--api-port=${port}`, `--api-token=${token}`, "--headless", "--turbo", "--clean-session"],
    { stdio: "ignore", windowsHide: true }
  );

  try {
    let ready = false;
    for (let i = 0; i < 45; i++) {
      try {
        const st = await reqJson("GET", "/api/status");
        if (st?.ok) {
          ready = true;
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!ready) return null;

    let totalBytes = 0;
    let totalTokensChars4 = 0;
    let totalTokensBpe = 0;
    const pages = [];

    for (const u of urls) {
      await reqJson("POST", "/api/navigate", { url: u.url, waitMs: 350, turbo: true });
      const ev = await reqJson("POST", "/api/eval", {
        script: "document.documentElement ? document.documentElement.outerHTML : ''",
      });
      const html = typeof ev?.result === "string" ? ev.result : "";
      const m = measurePayload(html);
      totalBytes += m.bytes;
      totalTokensChars4 += m.tokensChars4;
      totalTokensBpe += m.tokensBpe;
      pages.push({ label: u.label, url: u.url, ...m });
    }
    return { totalBytes, totalTokensChars4, totalTokensBpe, pages };
  } finally {
    try {
      child.kill();
    } catch {}
  }
}

async function benchmarkServer(serverDef, urls) {
  console.log(`\n▶ Benchmarking: ${serverDef.name}`);
  console.log(`  Command: ${serverDef.command} ${serverDef.args.join(" ")}`);

  const client = new StdioMcpClient(serverDef.command, serverDef.args);
  let peakRamMb = 0;

  try {
    const info = await client.start(45000);
    peakRamMb = Math.max(peakRamMb, sampleProcessTreeRamMb(client.pid));
    console.log(`  Ready in ${info.startupMs} ms (${info.tools.length} tools exposed)`);

    const pages = [];
    let totalBytes = 0;
    let totalTokensChars4 = 0;
    let totalTokensBpe = 0;
    let totalLatencyMs = 0;

    for (const target of urls) {
      process.stdout.write(`  • ${target.label}... `);
      const res = await runPageForServer(client, serverDef, info.tools, target.url);
      const m = measurePayload(res.payloadText);
      const ramNow = sampleProcessTreeRamMb(client.pid);
      peakRamMb = Math.max(peakRamMb, ramNow);

      totalBytes += m.bytes;
      totalTokensChars4 += m.tokensChars4;
      totalTokensBpe += m.tokensBpe;
      totalLatencyMs += res.latencyMs;

      pages.push({
        label: target.label,
        url: target.url,
        bytes: m.bytes,
        chars: m.chars,
        tokensChars4: m.tokensChars4,
        tokensBpe: m.tokensBpe,
        latencyMs: res.latencyMs,
        mcpCalls: res.mcpCalls,
      });

      console.log(`${m.tokensBpe.toLocaleString()} BPE tok (${(m.bytes / 1024).toFixed(1)} KB) in ${res.latencyMs} ms`);
    }

    return {
      id: serverDef.id,
      name: serverDef.name,
      commandLine: `${serverDef.command} ${serverDef.args.join(" ")}`,
      toolCount: info.tools.length,
      startupMs: info.startupMs,
      totalBytes,
      totalTokensChars4,
      totalTokensBpe,
      avgLatencyMs: Math.round(totalLatencyMs / Math.max(1, pages.length)),
      peakRamMb,
      pages,
    };
  } catch (err) {
    console.error(`  ❌ Failed: ${err.message}`);
    return {
      id: serverDef.id,
      name: serverDef.name,
      commandLine: `${serverDef.command} ${serverDef.args.join(" ")}`,
      error: err.message,
    };
  } finally {
    await client.close();
  }
}

async function main() {
  const opts = parseCli(process.argv.slice(2));
  if (opts.help) return showHelp();
  if (opts.list) {
    console.log("Available MCP-BrowserBench presets:");
    for (const [id, s] of Object.entries(presets.servers)) {
      console.log(`  - ${id.padEnd(20)} ${s.name} (${s.command} ${s.args.join(" ")})`);
    }
    return;
  }

  const queue = [];
  for (const id of opts.targets) {
    if (!presets.servers[id]) {
      console.error(`Unknown preset '${id}'. Use --list to see available presets.`);
      process.exit(1);
    }
    queue.push({ id, ...presets.servers[id] });
  }
  queue.push(...opts.customServers);

  console.log(`🔬 MCP-BrowserBench v${VERSION} — Testing ${queue.length} target(s) across ${opts.urls.length} live URLs`);

  let baseline = null;
  if (opts.withBaseline) {
    process.stdout.write("\n▶ Capturing Live Rendered DOM Baseline (outerHTML)... ");
    baseline = await captureRenderedDomBaseline(opts.urls);
    if (baseline) {
      console.log(
        `done (${(baseline.totalBytes / 1024).toFixed(1)} KB · ${baseline.totalTokensBpe.toLocaleString()} BPE tok)`
      );
    } else {
      console.log("skipped (no local baseline runner found)");
    }
  }

  const results = [];
  for (const srv of queue) {
    results.push(await benchmarkServer(srv, opts.urls));
  }

  const report = {
    toolVersion: VERSION,
    timestampUtc: new Date().toISOString(),
    env: {
      os: `${os.type()} ${os.release()} (${os.arch()})`,
      cpu: os.cpus()[0]?.model?.trim() || "Unknown CPU",
      node: process.version,
    },
    reproduceCommand: `node bin/mcp-browserbench.mjs --targets=${opts.targets.join(",")}`,
    urls: opts.urls,
    baseline,
    results,
  };

  const out = writeReports(opts.outDir, report);
  console.log("\n" + out.md);
  console.log(`\n✅ Reports written:`);
  console.log(`   • HTML Scorecard : ${out.htmlPath}`);
  console.log(`   • Markdown Report: ${out.mdPath}`);
  console.log(`   • Raw JSON Data  : ${out.jsonPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

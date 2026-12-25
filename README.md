# 🔬 MCP-BrowserBench v1.0.0

**Open, neutral, zero-dependency benchmark harness for Model Context Protocol (MCP) browser servers.**

Plug in **any** stdio MCP browser server (`hamam-browser-mcp`, `@playwright/mcp`, `chrome-devtools-mcp`, `@modelcontextprotocol/server-puppeteer`, or your own custom MCP server) and benchmark them **side-by-side on identical live URLs**.

Measures:
- **Exact UTF-8 Response Bytes** returned to the LLM client
- **Estimated LLM Tokens** using **both** `chars / 4` and a BPE-style word/punctuation/HTML-tag tokenizer
- **Cold Startup Time (`ms`)** & **Per-Page Wall-Clock Latency (`ms`)**
- **Honest Full Process-Tree Peak RAM (`MB`)** (walks all child browser/WebView/Chromium renderers — never hides renderer RAM!)
- **3 Automatic Outputs:** Terminal table + Copy-paste **Markdown report** (`benchmark-report.md`) + Interactive **HTML Visual Scorecard** (`scorecard.html`) + Raw JSON (`results.json`).

---

## ⚡ Quickstart (Zero Dependencies · Node.js 18+)

```bash
git clone https://github.com/ecfc2015/MCP-BrowserBench.git
cd MCP-BrowserBench

# 1. Benchmark Hamam Browser MCP modes vs. live rendered DOM baseline
node bin/mcp-browserbench.mjs --targets=hamam-markdown,hamam-dom,hamam-batch

# 2. Head-to-head: Hamam Browser MCP vs. Playwright MCP
node bin/mcp-browserbench.mjs --targets=hamam-markdown,playwright-mcp

# 3. Head-to-head: Hamam Browser MCP vs. Chrome DevTools MCP
node bin/mcp-browserbench.mjs --targets=hamam-markdown,chrome-devtools-mcp

# 4. Plug in ANY custom stdio MCP server & custom URLs
node bin/mcp-browserbench.mjs \
  --targets=hamam-markdown \
  --custom="My Browser MCP|npx|-y my-browser-mcp --headless" \
  --urls="https://example.com,https://news.ycombinator.com/"
```

---

## 📊 Real Sample Results (Windows 11 · AMD Ryzen 7 5700U · Node v22.17.0)

Tested across 3 live public pages (**Wikipedia — Model Context Protocol**, **Hacker News**, and **GitHub Repo**):

| Target / MCP Server | Tools | Total Payload | Est. Tokens (`chars/4`) | Est. Tokens (`BPE`) | vs Live DOM | Avg Latency / Page | Peak Tree RAM |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Baseline: Live Rendered DOM (`outerHTML`)** | — | `636.7 KB` | `162,764` | `296,794` | *baseline* | — | — |
| **Hamam Browser MCP (`Markdown · 1-Call`)** | `16` | `57.0 KB` | **`14,544`** | **`20,050`** | **`-93.2%`** | `1,906 ms` | `359.3 MB` |
| **Hamam Browser MCP (`Compact DOM Map`)** | `16` | `50.9 KB` | **`13,012`** | **`28,277`** | **`-90.5%`** | `1,999 ms` | `359.9 MB` |
| **Hamam Browser MCP (`Local Batch · MD+DOM`)** | `16` | `118.7 KB` | **`30,305`** | **`58,905`** | **`-80.2%`** | **`1,526 ms`** | `358.5 MB` |

*(Open `results/scorecard.html` after running to view interactive token/latency bar charts and copy the Markdown report in 1 click!)*

---

## 🧪 Methodology & Neutrality
1. **Identical Live Pages:** Every MCP server navigates to the exact same URLs in the exact same order.
2. **Standard JSON-RPC 2.0 MCP Protocol:** Speaks standard `initialize` → `notifications/initialized` → `tools/list` → `tools/call` over stdio (supporting both newline-delimited JSON and `Content-Length` framing).
3. **Full Process-Tree Memory Sampling:** On Windows, walks `Win32_Process` parent→child trees via CIM; on Linux/macOS, walks `ps` `ppid→pid` trees so child browser renderer processes are always counted fairly.
4. **100% Open Source (MIT):** Zero telemetry, zero external dependencies, inspect every line in `lib/` and `bin/`.

## 📄 License
MIT © 2026 Mahmud Hamam (Hamam Tech) — https://hamam.shiklikofficial.com/

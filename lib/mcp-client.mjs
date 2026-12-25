/**
 * Universal Zero-Dependency MCP JSON-RPC 2.0 Stdio Client + Honest Process-Tree RAM Sampler.
 * Supports both newline-delimited JSON-RPC and Content-Length framing, and walks the full
 * OS process tree so child browser/WebView/Chromium renderers are always counted honestly.
 */

import { spawn, execFileSync } from "node:child_process";

export function sampleProcessTreeRamMb(rootPid) {
  if (!rootPid) return 0;
  try {
    if (process.platform === "win32") {
      // Walk all descendants of rootPid + sum WorkingSetSize (private+shared) / PageFileUsage (private commit)
      const ps = `
$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, WorkingSetSize
$byParent = @{}
foreach ($p in $all) {
  $pp = [int]$p.ParentProcessId
  if (-not $byParent.ContainsKey($pp)) { $byParent[$pp] = New-Object System.Collections.ArrayList }
  $null = $byParent[$pp].Add($p)
}
$byId = @{}
foreach ($p in $all) { $byId[[int]$p.ProcessId] = $p }
$q = New-Object System.Collections.Queue
$seen = New-Object 'System.Collections.Generic.HashSet[int]'
$q.Enqueue(${Number(rootPid)})
$null = $seen.Add(${Number(rootPid)})
$sum = [int64]0
while ($q.Count -gt 0) {
  $cur = $q.Dequeue()
  if ($byId.ContainsKey($cur)) { $sum += [int64]$byId[$cur].WorkingSetSize }
  if ($byParent.ContainsKey($cur)) {
    foreach ($ch in $byParent[$cur]) {
      $cid = [int]$ch.ProcessId
      if ($seen.Add($cid)) { $q.Enqueue($cid) }
    }
  }
}
[math]::Round($sum / 1MB, 1)
`;
      const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], {
        encoding: "utf8",
        timeout: 6000,
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      const val = Number(out.split(/\r?\n/).pop());
      return Number.isFinite(val) ? val : 0;
    } else {
      // Linux/macOS fallback via ps
      const out = execFileSync("ps", ["-eo", "pid=,ppid=,rss="], {
        encoding: "utf8",
        timeout: 4000,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const rows = out
        .trim()
        .split(/\r?\n/)
        .map((l) => l.trim().split(/\s+/).map(Number))
        .filter((r) => r.length >= 3);
      const seen = new Set([rootPid]);
      let changed = true;
      while (changed) {
        changed = false;
        for (const [pid, ppid] of rows) {
          if (seen.has(ppid) && !seen.has(pid)) {
            seen.add(pid);
            changed = true;
          }
        }
      }
      let rssKb = 0;
      for (const [pid, , rss] of rows) {
        if (seen.has(pid)) rssKb += rss;
      }
      return Math.round((rssKb / 1024) * 10) / 10;
    }
  } catch {
    return 0;
  }
}

export function killProcessTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === "win32") {
      execFileSync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        timeout: 5000,
      });
    } else {
      process.kill(-pid, "SIGTERM");
    }
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
}

export class StdioMcpClient {
  constructor(command, args = [], env = {}) {
    this.command = command;
    this.args = args;
    this.env = env;
    this.child = null;
    this.nextId = 1;
    this.pending = new Map();
    this.rawBuf = Buffer.alloc(0);
    this.stderrLog = "";
  }

  async start(timeoutMs = 35000) {
    const t0 = performance.now();
    const isWin = process.platform === "win32";
    const spawnCmd = isWin && (this.command === "npx" || this.command === "npm") ? `${this.command}.cmd` : this.command;

    this.child = spawn(spawnCmd, this.args, {
      stdio: ["pipe", "pipe", "pipe"],
      shell: isWin && spawnCmd.endsWith(".cmd"),
      windowsHide: true,
      env: { ...process.env, ...this.env },
    });

    this.child.stdout.on("data", (chunk) => this._onData(chunk));
    this.child.stderr.on("data", (chunk) => {
      this.stderrLog += chunk.toString("utf8");
      if (this.stderrLog.length > 8000) this.stderrLog = this.stderrLog.slice(-8000);
    });
    this.child.on("exit", (code) => {
      for (const [, p] of this.pending) {
        p.reject(new Error(`MCP process exited unexpectedly (code=${code}). stderr: ${this.stderrLog.slice(-300)}`));
      }
      this.pending.clear();
    });

    const initRes = await this.request(
      "initialize",
      {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "mcp-browserbench", version: "1.0.0" },
      },
      timeoutMs
    );

    this.notify("notifications/initialized", {});
    const toolsRes = await this.request("tools/list", {}, timeoutMs);
    const startupMs = Math.round(performance.now() - t0);

    return {
      startupMs,
      serverInfo: initRes?.serverInfo || {},
      tools: Array.isArray(toolsRes?.tools) ? toolsRes.tools : [],
    };
  }

  get pid() {
    return this.child?.pid || 0;
  }

  notify(method, params) {
    if (!this.child?.stdin?.writable) return;
    const line = JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n";
    this.child.stdin.write(line, "utf8");
  }

  request(method, params, timeoutMs = 45000) {
    return new Promise((resolve, reject) => {
      if (!this.child?.stdin?.writable) {
        return reject(new Error("MCP stdin is not writable."));
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP request timeout (${timeoutMs}ms) on ${method}`));
      }, timeoutMs);

      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });

      const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
      this.child.stdin.write(payload, "utf8");
    });
  }

  async callTool(name, args = {}, timeoutMs = 45000) {
    const t0 = performance.now();
    const res = await this.request("tools/call", { name, arguments: args }, timeoutMs);
    const elapsedMs = Math.round(performance.now() - t0);
    return { elapsedMs, result: res };
  }

  _onData(chunk) {
    this.rawBuf = Buffer.concat([this.rawBuf, chunk]);
    while (this.rawBuf.length > 0) {
      const headPreview = this.rawBuf.subarray(0, Math.min(64, this.rawBuf.length)).toString("ascii");
      if (/^Content-Length:\s*\d+/i.test(headPreview)) {
        const sep = this.rawBuf.indexOf("\r\n\r\n");
        if (sep < 0) break;
        const headers = this.rawBuf.subarray(0, sep).toString("ascii");
        const m = /Content-Length:\s*(\d+)/i.exec(headers);
        if (!m) break;
        const len = parseInt(m[1], 10);
        if (this.rawBuf.length < sep + 4 + len) break;
        const body = this.rawBuf.subarray(sep + 4, sep + 4 + len).toString("utf8");
        this.rawBuf = this.rawBuf.subarray(sep + 4 + len);
        this._dispatch(body);
      } else {
        const nl = this.rawBuf.indexOf(0x0a);
        if (nl < 0) break;
        const line = this.rawBuf.subarray(0, nl).toString("utf8").trim();
        this.rawBuf = this.rawBuf.subarray(nl + 1);
        if (line.startsWith("{")) this._dispatch(line);
      }
    }
  }

  _dispatch(jsonText) {
    let msg;
    try {
      msg = JSON.parse(jsonText);
    } catch {
      return;
    }
    if (msg.id === undefined || msg.id === null) return;
    const waiter = this.pending.get(msg.id);
    if (!waiter) return;
    this.pending.delete(msg.id);
    if (msg.error) {
      waiter.reject(new Error(`MCP error ${msg.error.code}: ${msg.error.message}`));
    } else {
      waiter.resolve(msg.result);
    }
  }

  async close() {
    const pid = this.pid;
    try {
      this.child?.stdin?.end();
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
    if (pid) killProcessTree(pid);
    this.child = null;
  }
}

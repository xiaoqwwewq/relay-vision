#!/usr/bin/env node
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import readline from "node:readline";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as cfg from "../lib/config.mjs";

const VERSION = "1.4.2";
const AUTO_OPEN_COOLDOWN_MS = 30 * 60 * 1000;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.resolve(__dirname, "..");
const webRoot = path.join(pluginRoot, "web");
const CSRF_TOKEN = crypto.randomBytes(16).toString("hex");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

function log(...args) {
  process.stderr.write(`[relay-vision] ${args.join(" ")}\n`);
}

function autoOpenDisabled() {
  const v = String(process.env.RELAY_VISION_AUTO_OPEN ?? "").trim().toLowerCase();
  return v === "0" || v === "false" || v === "off" || v === "no";
}

function openInBrowser(url) {
  if (autoOpenDisabled()) return false;
  try {
    let child;
    if (process.platform === "win32") {
      child = spawn("cmd.exe", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true });
    } else if (process.platform === "darwin") {
      child = spawn("open", [url], { detached: true, stdio: "ignore" });
    } else {
      child = spawn("xdg-open", [url], { detached: true, stdio: "ignore" });
    }
    child.on("error", (err) => log("failed to open browser:", err.message));
    child.unref();
    return true;
  } catch (err) {
    log("failed to open browser:", err && err.message ? err.message : String(err));
    return false;
  }
}

function autoOpenStampPath() {
  return path.join(cfg.getKimiHome(), "relay-vision-last-open");
}

function autoOpenRecently() {
  try {
    const ts = Number(fs.readFileSync(autoOpenStampPath(), "utf8").trim());
    return Number.isFinite(ts) && Date.now() - ts < AUTO_OPEN_COOLDOWN_MS;
  } catch {
    return false;
  }
}

function touchAutoOpenStamp() {
  try {
    fs.mkdirSync(cfg.getKimiHome(), { recursive: true });
    fs.writeFileSync(autoOpenStampPath(), String(Date.now()), "utf8");
  } catch {}
}

let httpServer = null;
let httpPort = null;
let httpReused = false;
let starting = null;

function probeRelayVision(port, timeoutMs = 700) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (val) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        resolve(val);
      }
    };
    const ac = new AbortController();
    const timer = setTimeout(() => {
      try {
        ac.abort();
      } catch {}
      finish(null);
    }, timeoutMs);
    fetch(`http://127.0.0.1:${port}/api/health`, { signal: ac.signal })
      .then((res) => res.json())
      .then((data) => {
        if (data && data.ok && data.name === "relay-vision") {
          finish({ version: String(data.version || ""), pid: data.pid });
        } else {
          finish(null);
        }
      })
      .catch(() => finish(null));
  });
}

function requestShutdown(port, timeoutMs = 800) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        resolve(v);
      }
    };
    const ac = new AbortController();
    const timer = setTimeout(() => {
      try {
        ac.abort();
      } catch {}
      finish(false);
    }, timeoutMs);
    fetch(`http://127.0.0.1:${port}/api/shutdown`, {
      method: "POST",
      headers: { "x-relay-vision-shutdown": "1" },
      signal: ac.signal,
    })
      .then(async (res) => {
        if (!res.ok) return finish(false);
        try {
          const data = await res.json();
          finish(Boolean(data && data.ok));
        } catch {
          finish(false);
        }
      })
      .catch(() => finish(false));
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitPortReleased(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const h = await probeRelayVision(port, 250);
    if (!h) return true;
    await sleep(80);
  }
  return false;
}

function tryListen(port) {
  return new Promise((resolve) => {
    const srv = http.createServer(handleHttp);
    const onError = (err) => {
      srv.removeListener("listening", onListening);
      try {
        srv.close();
      } catch {}
      if (err && (err.code === "EADDRINUSE" || err.code === "EACCES")) resolve(null);
      else {
        log("listen error:", err && err.message ? err.message : String(err));
        resolve(null);
      }
    };
    const onListening = () => {
      srv.removeListener("error", onError);
      resolve(srv);
    };
    srv.once("error", onError);
    srv.once("listening", onListening);
    srv.listen(port, "127.0.0.1");
  });
}

function portFilePath() {
  return path.join(cfg.getKimiHome(), "relay-vision-port");
}

function writePortFile(port, reused, ownerPid) {
  try {
    fs.mkdirSync(cfg.getKimiHome(), { recursive: true });
    const info = {
      port,
      url: `http://127.0.0.1:${port}/`,
      pid: ownerPid || process.pid,
      version: VERSION,
      reused: Boolean(reused),
      updatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(portFilePath(), `${JSON.stringify(info, null, 2)}\n`, "utf8");
  } catch {}
}

function cleanupPortFile() {
  try {
    const info = JSON.parse(fs.readFileSync(portFilePath(), "utf8"));
    if (info && info.pid === process.pid && !info.reused) fs.unlinkSync(portFilePath());
  } catch {}
}

function startHttp() {
  if (httpPort) return Promise.resolve(httpPort);
  if (starting) return starting;
  starting = (async () => {
    const base = Number(process.env.RELAY_VISION_PORT) || 17321;
    const maxOffset = 20;
    const finalize = (port, reused, ownerPid) => {
      httpPort = port;
      httpReused = reused;
      writePortFile(port, reused, ownerPid);
      return port;
    };
    for (let offset = 0; offset <= maxOffset; offset++) {
      const port = base + offset;
      const existing = await probeRelayVision(port);
      if (existing) {
        if (existing.version === VERSION) {
          log(`reusing existing relay-vision v${existing.version} UI on port ${port} (pid ${existing.pid})`);
          return finalize(port, true, existing.pid);
        }
        log(`port ${port} is held by relay-vision v${existing.version} (pid ${existing.pid}), requesting takeover`);
        const took = await requestShutdown(port);
        if (took) {
          await waitPortReleased(port, 1800);
          const rebound = await tryListen(port);
          if (rebound) {
            httpServer = rebound;
            log(`took over port ${port} from relay-vision v${existing.version}`);
            return finalize(port, false);
          }
        }
        log(`could not take over port ${port} from v${existing.version}, trying next port`);
        continue;
      }
      const bound = await tryListen(port);
      if (bound) {
        httpServer = bound;
        return finalize(port, false);
      }
      log(`port ${port} is occupied by another program, trying next port`);
    }
    log(`no free port in ${base}-${base + maxOffset}, asking the OS for an ephemeral port`);
    const bound = await tryListen(0);
    if (!bound) throw new Error("无法启动本地 HTTP 服务：没有可用端口");
    httpServer = bound;
    const actual = bound.address().port;
    log(`ephemeral port assigned by OS: ${actual}`);
    return finalize(actual, false);
  })();
  starting.catch(() => {
    starting = null;
  });
  return starting;
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 65536) {
        reject(new Error("请求体过大"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function serveFile(res, filePath) {
  try {
    const data = fs.readFileSync(filePath);
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Cache-Control": "no-store",
      "Content-Length": data.length,
    });
    res.end(data);
  } catch (err) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
  }
}

function passesPostGuards(req, res) {
  const origin = req.headers.origin;
  if (origin) {
    const allowed = new Set([
      `http://127.0.0.1:${httpPort}`,
      `http://localhost:${httpPort}`,
    ]);
    if (!allowed.has(origin)) {
      sendJson(res, 403, { ok: false, error: "Origin 不被允许" });
      return false;
    }
  }
  if (req.headers["x-csrf-token"] !== CSRF_TOKEN) {
    sendJson(res, 403, { ok: false, error: "CSRF 校验失败，请刷新页面后重试" });
    return false;
  }
  return true;
}

async function readJsonBody(req, res) {
  try {
    return JSON.parse((await readBody(req)) || "{}");
  } catch {
    sendJson(res, 400, { ok: false, error: "请求体不是合法 JSON" });
    return null;
  }
}

async function handleHttp(req, res) {
  try {
    const url = new URL(req.url, `http://127.0.0.1:${httpPort || 17321}`);
    const pathname = url.pathname;

    if (req.method === "GET" && (pathname === "/" || pathname === "/index.html")) {
      let html;
      try {
        html = fs.readFileSync(path.join(webRoot, "index.html"), "utf8");
      } catch {
        res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Web UI files are missing");
        return;
      }
      html = html.split("__CSRF_TOKEN__").join(CSRF_TOKEN);
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(html);
      return;
    }

    if (req.method === "GET" && pathname === "/app.js") {
      serveFile(res, path.join(webRoot, "app.js"));
      return;
    }
    if (req.method === "GET" && pathname === "/style.css") {
      serveFile(res, path.join(webRoot, "style.css"));
      return;
    }
    if (req.method === "GET" && pathname === "/favicon.ico") {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === "GET" && pathname === "/api/health") {
      sendJson(res, 200, {
        ok: true,
        name: "relay-vision",
        version: VERSION,
        pid: process.pid,
        port: httpPort,
        url: `http://127.0.0.1:${httpPort}/`,
      });
      return;
    }

    if (req.method === "POST" && pathname === "/api/shutdown") {
      if (req.headers["x-relay-vision-shutdown"] !== "1") {
        sendJson(res, 403, { ok: false, error: "forbidden" });
        return;
      }
      sendJson(res, 200, { ok: true, shuttingDown: true, pid: process.pid, version: VERSION });
      setTimeout(() => {
        try {
          if (httpServer) httpServer.close();
        } catch {}
        cleanupPortFile();
        process.exit(0);
      }, 60);
      return;
    }

    if (req.method === "GET" && pathname === "/api/state") {
      try {
        const state = cfg.getState();
        sendJson(res, 200, {
          ok: true,
          version: VERSION,
          port: httpPort,
          ...state,
        });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err.message });
      }
      return;
    }

    if (req.method === "POST" && pathname === "/api/model/capabilities") {
      if (!passesPostGuards(req, res)) return;
      const body = await readJsonBody(req, res);
      if (body === null) return;
      const alias = body && typeof body.alias === "string" ? body.alias : "";
      if (!alias) {
        sendJson(res, 400, { ok: false, error: "缺少模型别名 alias" });
        return;
      }
      const toggles = {};
      const rawToggles = body.toggles && typeof body.toggles === "object" ? body.toggles : {};
      for (const cap of cfg.VISUAL_CAPABILITIES) {
        if (Object.prototype.hasOwnProperty.call(rawToggles, cap)) toggles[cap] = Boolean(rawToggles[cap]);
      }
      try {
        const result = cfg.updateModelCapabilities(alias, toggles, {
          writeOverrides: Boolean(body.writeOverrides),
        });
        sendJson(res, 200, { ok: true, result });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
      }
      return;
    }

    if (req.method === "POST" && pathname === "/api/models/batch") {
      if (!passesPostGuards(req, res)) return;
      const body = await readJsonBody(req, res);
      if (body === null) return;
      if (!body || !Array.isArray(body.aliases)) {
        sendJson(res, 400, { ok: false, error: "缺少模型列表 aliases" });
        return;
      }
      try {
        const result = cfg.batchUpdateModels(body.aliases, {
          contextSize: body.contextSize === undefined ? null : body.contextSize,
          toggles: body.toggles && typeof body.toggles === "object" ? body.toggles : {},
          writeOverrides: Boolean(body.writeOverrides),
          reason: Array.isArray(body.aliases) && body.aliases.length === 1 ? "model-save" : "batch-update",
        });
        sendJson(res, 200, { ok: true, result });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
      }
      return;
    }

    if (req.method === "POST" && pathname === "/api/providers/update") {
      if (!passesPostGuards(req, res)) return;
      const body = await readJsonBody(req, res);
      if (body === null) return;
      if (!body || typeof body.provider !== "string" || !body.provider) {
        sendJson(res, 400, { ok: false, error: "缺少 provider id" });
        return;
      }
      const patch = {};
      if (Object.prototype.hasOwnProperty.call(body, "displayName")) patch.displayName = body.displayName;
      if (Object.prototype.hasOwnProperty.call(body, "type")) patch.type = body.type;
      if (Object.prototype.hasOwnProperty.call(body, "baseUrl")) patch.baseUrl = body.baseUrl;
      if (Object.prototype.hasOwnProperty.call(body, "apiKey")) patch.apiKey = body.apiKey;
      try {
        const result = cfg.updateProvider(body.provider, patch);
        sendJson(res, 200, { ok: true, result });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
      }
      return;
    }

    if (req.method === "GET" && pathname === "/api/backups") {
      try {
        sendJson(res, 200, { ok: true, ...cfg.listBackups() });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err.message });
      }
      return;
    }

    if (req.method === "POST" && pathname === "/api/backups/restore") {
      if (!passesPostGuards(req, res)) return;
      const body = await readJsonBody(req, res);
      if (body === null) return;
      try {
        const result = cfg.restoreBackup(body && body.name);
        sendJson(res, 200, { ok: true, result });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
      }
      return;
    }

    if (req.method === "POST" && pathname === "/api/backups/delete") {
      if (!passesPostGuards(req, res)) return;
      const body = await readJsonBody(req, res);
      if (body === null) return;
      try {
        const result = cfg.deleteBackup(body && body.name);
        sendJson(res, 200, { ok: true, result });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
      }
      return;
    }

    if (req.method === "POST" && pathname === "/api/backups/settings") {
      if (!passesPostGuards(req, res)) return;
      const body = await readJsonBody(req, res);
      if (body === null) return;
      const patch = {};
      if (body && Object.prototype.hasOwnProperty.call(body, "keep")) patch.backupKeep = body.keep;
      if (body && Object.prototype.hasOwnProperty.call(body, "autoOpen")) patch.autoOpen = body.autoOpen;
      if (!Object.keys(patch).length) {
        sendJson(res, 400, { ok: false, error: "缺少要修改的设置项（keep 或 autoOpen）" });
        return;
      }
      try {
        const settings = cfg.updateSettings(patch);
        sendJson(res, 200, { ok: true, settings, ...cfg.listBackups() });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
      }
      return;
    }

    if (req.method === "POST" && pathname === "/api/models/delete") {
      if (!passesPostGuards(req, res)) return;
      const body = await readJsonBody(req, res);
      if (body === null) return;
      if (!body || !Array.isArray(body.aliases)) {
        sendJson(res, 400, { ok: false, error: "缺少模型列表 aliases" });
        return;
      }
      try {
        const result = cfg.deleteModels(body.aliases);
        sendJson(res, 200, { ok: true, result });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
      }
      return;
    }

    sendJson(res, 404, { ok: false, error: "Not found" });
  } catch (err) {
    log("HTTP handler error:", err && err.stack ? err.stack : String(err));
    if (!res.headersSent) sendJson(res, 500, { ok: false, error: "服务器内部错误" });
    else res.end();
  }
}

const TOOLS = [
  {
    name: "open_config_ui",
    description:
      "启动（或复用）中转模型多模态配置的本地网页面板，并返回浏览器可打开的 URL。用户在页面上手动选择某一个模型，勾选 image_in / video_in / audio_in 并保存；不会自动修改任何模型。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_models",
    description:
      "只读列出 config.toml 中的 provider 和模型及其当前生效的 capabilities。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "batch_update_models",
    description:
      "批量修改指定模型的 max_context_size（上下文大小）和/或图片/视频/音频输入能力，只影响 aliases 里列出的模型，其他模型不动。一次写入、写前自动备份 config.toml；保存后需要 /reload 或新开会话生效。",
    inputSchema: {
      type: "object",
      properties: {
        aliases: { type: "array", items: { type: "string" }, description: "要修改的模型别名列表" },
        context_size: { type: "integer", description: "新的 max_context_size（tokens，正整数）；不传表示不修改" },
        image_in: { type: "boolean", description: "开启/关闭 image_in；不传表示不修改" },
        video_in: { type: "boolean", description: "开启/关闭 video_in；不传表示不修改" },
        audio_in: { type: "boolean", description: "开启/关闭 audio_in；不传表示不修改" },
        write_overrides: {
          type: "boolean",
          description: "同时把 capabilities 写入 [models.<alias>.overrides]，防止 /provider refresh 覆盖",
        },
      },
      required: ["aliases"],
      additionalProperties: false,
    },
  },
  {
    name: "update_provider",
    description:
      "修改 config.toml 中某个 provider 的字段：display_name、type、base_url、api_key。api_key 留空或省略表示不修改；写前自动备份 config.toml。",
    inputSchema: {
      type: "object",
      properties: {
        provider: { type: "string", description: "provider id（config.toml 中 [providers.<id>] 的名字）" },
        display_name: { type: "string", description: "新的 display_name" },
        type: { type: "string", description: "新的 type（如 openai、openai_responses、kimi、anthropic、google-genai 等）" },
        base_url: { type: "string", description: "新的 base_url，需以 http:// 或 https:// 开头" },
        api_key: { type: "string", description: "新的 api_key；留空表示不修改" },
      },
      required: ["provider"],
      additionalProperties: false,
    },
  },
  {
    name: "list_backups",
    description: "列出 config.toml 的备份文件（时间、来源操作、模型数量、大小），以及当前“只保留最近 N 份”的设置。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "restore_backup",
    description:
      "把整份 config.toml 回滚到指定备份文件的状态。恢复前会先把当前配置自动备份一份（pre-restore）。调用前必须得到用户明确确认。",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "备份文件名（用 list_backups 获取）" },
      },
      required: ["name"],
      additionalProperties: false,
    },
  },
  {
    name: "delete_backup",
    description: "手动删除一个备份文件。删除后不可恢复，调用前必须得到用户明确确认。",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "备份文件名（用 list_backups 获取）" },
      },
      required: ["name"],
      additionalProperties: false,
    },
  },
  {
    name: "delete_models",
    description:
      "从 config.toml 中删除指定的模型配置（同时删除它们的 overrides 小节）。默认模型不能删除。写前自动备份 config.toml；操作不可撤销，调用前必须得到用户明确确认。",
    inputSchema: {
      type: "object",
      properties: {
        aliases: { type: "array", items: { type: "string" }, description: "要删除的模型别名列表" },
      },
      required: ["aliases"],
      additionalProperties: false,
    },
  },
  {
    name: "set_model_capabilities",
    description:
      "只修改指定那一个模型的图片/视频/音频输入能力，其他模型不受影响。写入前会自动备份 config.toml；保存后需要 /reload 或新开会话生效。",
    inputSchema: {
      type: "object",
      properties: {
        alias: { type: "string", description: "模型别名（config.toml 中 [models.\"...\"] 的名字）" },
        image_in: { type: "boolean", description: "启用/关闭图片输入 image_in" },
        video_in: { type: "boolean", description: "启用/关闭视频输入 video_in" },
        audio_in: { type: "boolean", description: "启用/关闭音频输入 audio_in" },
        write_overrides: {
          type: "boolean",
          description: "是否同时写入 [models.<alias>.overrides].capabilities 以防 /provider refresh 覆盖",
        },
      },
      required: ["alias"],
      additionalProperties: false,
    },
  },
];

function send(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function rpcResult(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

function rpcError(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

function summarizeState() {
  const st = cfg.getState();
  const lines = [];
  lines.push(`配置文件: ${st.configPath}`);
  if (st.defaultModel) lines.push(`默认模型: ${st.defaultModel}`);
  lines.push("");
  lines.push("Providers:");
  for (const p of st.providers) {
    lines.push(
      `- ${p.id}${p.relay ? " [中转]" : ""} (type=${p.type || "?"}${p.baseUrl ? `, base_url=${p.baseUrl}` : ""}) — ${p.modelCount} 个模型`,
    );
  }
  lines.push("");
  lines.push("Models:");
  for (const m of st.models) {
    const caps = m.effectiveCapabilities.length ? m.effectiveCapabilities.join(", ") : "(无)";
    const flags = [];
    if (m.isDefault) flags.push("默认");
    if (m.isRelay) flags.push("中转");
    if (m.overridesCapabilities) flags.push("已写 overrides");
    lines.push(`- ${m.alias} | max_context_size: ${m.effectiveMaxContextSize ?? "(未设置)"} | capabilities: ${caps}${flags.length ? ` | ${flags.join(" / ")}` : ""}`);
  }
  return lines.join("\n");
}

async function callTool(name, args) {
  if (name === "open_config_ui") {
    const port = await startHttp();
    const url = `http://127.0.0.1:${port}/`;
    const opened = openInBrowser(url);
    const lines = [
      `中转模型多模态配置页面已就绪：${url}`,
      opened ? "已尝试用系统默认浏览器打开该页面。" : "请在浏览器中打开上面的地址（仅本机 127.0.0.1 可访问）。",
    ];
    if (httpReused) lines.push("（复用了本机已运行的 relay-vision 配置页面实例，版本相同）");
    lines.push("");
    lines.push("在页面左侧选中要配置的模型，勾选 图片输入 / 视频输入 / 音频输入、选择上下文大小后保存即可；只修改选中的目标。");
    lines.push("保存后请执行 /reload 或新开会话使配置生效。");
    return lines.join("\n");
  }
  if (name === "list_models") {
    return summarizeState();
  }
  if (name === "update_provider") {
    const provider = args && typeof args.provider === "string" ? args.provider : "";
    if (!provider) throw new Error("缺少参数 provider（provider id）");
    const patch = {};
    if (args && Object.prototype.hasOwnProperty.call(args, "display_name")) patch.displayName = args.display_name;
    if (args && Object.prototype.hasOwnProperty.call(args, "type")) patch.type = args.type;
    if (args && Object.prototype.hasOwnProperty.call(args, "base_url")) patch.baseUrl = args.base_url;
    if (args && Object.prototype.hasOwnProperty.call(args, "api_key")) patch.apiKey = args.api_key;
    const result = cfg.updateProvider(provider, patch);
    if (!result.changed) return `provider ${provider} 的字段无需改动，配置未变化。`;
    const lines = [`已更新 provider ${provider}，变更字段: ${result.changedFields.join(", ")}`];
    lines.push(`当前值: type=${result.provider.type || "-"}, base_url=${result.provider.baseUrl || "-"}, display_name=${result.provider.displayName || "-"}, api_key=${result.provider.hasApiKey ? result.provider.apiKeyMasked : "(未设置)"}`);
    lines.push(`配置备份: ${result.backupPath}`);
    lines.push("请执行 /reload 或新开会话使配置生效。");
    return lines.join("\n");
  }
  if (name === "list_backups") {
    const data = cfg.listBackups();
    const lines = [`备份目录: ${data.backupDir}`, `保留策略: 最近 ${data.keep} 份`];
    if (!data.backups.length) lines.push("(没有备份)");
    for (const b of data.backups) {
      lines.push(`- ${b.name} | ${b.reason} | 模型 ${b.modelCount ?? "?"} 个 | ${(b.size / 1024).toFixed(1)} KB`);
    }
    return lines.join("\n");
  }
  if (name === "restore_backup") {
    const backupName = args && typeof args.name === "string" ? args.name : "";
    if (!backupName) throw new Error("缺少参数 name（备份文件名）");
    const result = cfg.restoreBackup(backupName);
    if (!result.changed) return `当前 config.toml 与备份 ${backupName} 内容相同，无需恢复。`;
    return [
      `已将整份 config.toml 恢复到备份 ${backupName} 的状态。`,
      `恢复前的配置已备份到: ${result.backupPath}`,
      "请执行 /reload 或新开会话使配置生效。",
    ].join("\n");
  }
  if (name === "delete_backup") {
    const backupName = args && typeof args.name === "string" ? args.name : "";
    if (!backupName) throw new Error("缺少参数 name（备份文件名）");
    const result = cfg.deleteBackup(backupName);
    return `已删除备份文件: ${result.deleted}`;
  }
  if (name === "batch_update_models") {
    const aliases = args && Array.isArray(args.aliases) ? args.aliases : [];
    if (!aliases.length) throw new Error("缺少参数 aliases（模型别名数组）");
    const toggles = {};
    for (const cap of cfg.VISUAL_CAPABILITIES) {
      if (args && Object.prototype.hasOwnProperty.call(args, cap)) toggles[cap] = Boolean(args[cap]);
    }
    const contextSize = args && args.context_size !== undefined && args.context_size !== null ? args.context_size : null;
    const result = cfg.batchUpdateModels(aliases, {
      contextSize,
      toggles,
      writeOverrides: Boolean(args && args.write_overrides),
    });
    if (!result.changed) {
      return `所选 ${aliases.length} 个模型无需改动，配置未变化。`;
    }
    const lines = [
      `已批量处理 ${result.aliases.length} 个模型，其中 ${result.updatedAliases.length} 个发生变化。`,
    ];
    for (const m of result.models) {
      if (!m.changed) continue;
      lines.push(
        `- ${m.alias}: capabilities [ ${m.capabilities.join(", ")} ], max_context_size ${m.maxContextSize}`,
      );
    }
    lines.push(`配置备份: ${result.backupPath}`);
    lines.push("请执行 /reload 或新开会话使配置生效。");
    return lines.join("\n");
  }
  if (name === "delete_models") {
    const aliases = args && Array.isArray(args.aliases) ? args.aliases : [];
    if (!aliases.length) throw new Error("缺少参数 aliases（要删除的模型别名数组）");
    const result = cfg.deleteModels(aliases);
    return [
      `已删除 ${result.deleted.length} 个模型: ${result.deleted.join(", ")}`,
      `剩余模型: ${result.remainingModels} 个`,
      `配置备份: ${result.backupPath}`,
      "请执行 /reload 或新开会话使配置生效。",
    ].join("\n");
  }
  if (name === "set_model_capabilities") {
    const alias = args && typeof args.alias === "string" ? args.alias : "";
    if (!alias) throw new Error("缺少参数 alias（模型别名）");
    const toggles = {};
    for (const cap of cfg.VISUAL_CAPABILITIES) {
      if (args && Object.prototype.hasOwnProperty.call(args, cap)) toggles[cap] = Boolean(args[cap]);
    }
    const result = cfg.updateModelCapabilities(alias, toggles, {
      writeOverrides: Boolean(args && args.write_overrides),
    });
    if (!result.changed) {
      return `模型 ${alias} 的 capabilities 无需改动，当前为: [ ${result.capabilities.join(", ")} ]`;
    }
    const lines = [
      `已更新模型 ${alias}`,
      `变更前 capabilities: [ ${result.previousCapabilities.join(", ")} ]`,
      `变更后 capabilities: [ ${result.capabilities.join(", ")} ]`,
      result.overridesCapabilities ? "已同步写入 overrides.capabilities" : "未写入 overrides",
      `配置备份: ${result.backupPath}`,
      "请执行 /reload 或新开会话使配置生效。",
    ];
    return lines.join("\n");
  }
  throw new Error(`未知工具: ${name}`);
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== "object") return;
  const { id, method, params } = msg;
  const isNotification = id === undefined || id === null;

  if (method === "initialize") {
    startHttp().catch((err) => log("failed to start HTTP server:", err.message));
    rpcResult(id, {
      protocolVersion: params && params.protocolVersion ? params.protocolVersion : "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "relay-vision", version: VERSION },
    });
    return;
  }
  if (method === "notifications/initialized" || method === "initialized") return;
  if (method === "ping") {
    rpcResult(id, {});
    return;
  }
  if (method === "tools/list") {
    rpcResult(id, { tools: TOOLS });
    return;
  }
  if (method === "resources/list") {
    rpcResult(id, { resources: [] });
    return;
  }
  if (method === "prompts/list") {
    rpcResult(id, { prompts: [] });
    return;
  }
  if (method === "tools/call") {
    const name = params && params.name;
    const args = (params && params.arguments) || {};
    try {
      const text = await callTool(name, args);
      rpcResult(id, { content: [{ type: "text", text }], isError: false });
    } catch (err) {
      rpcResult(id, {
        content: [{ type: "text", text: `错误: ${err.message}` }],
        isError: true,
      });
    }
    return;
  }
  if (!isNotification) {
    rpcError(id, -32601, `Method not found: ${method}`);
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  handleMessage(msg).catch((err) => log("message handler error:", err && err.stack ? err.stack : String(err)));
});
rl.on("close", () => {
  if (httpServer) {
    try {
      httpServer.close();
    } catch {}
    cleanupPortFile();
  }
  process.exit(0);
});

startHttp()
  .then((port) => {
    const url = `http://127.0.0.1:${port}/`;
    log(`UI ${httpReused ? "reused" : "listening"} at ${url}`);
    try {
      if (cfg.getSettings().autoOpen && !autoOpenDisabled() && !autoOpenRecently()) {
        const opened = openInBrowser(url);
        if (opened) touchAutoOpenStamp();
        log(opened ? `opened ${url} in default browser` : `auto-open skipped for ${url}`);
      }
    } catch (err) {
      log("auto-open check failed:", err && err.message ? err.message : String(err));
    }
  })
  .catch((err) => log("failed to start HTTP server:", err.message));

#!/usr/bin/env node
// 查找并打开当前运行中的 relay-vision 配置页面。
//   node scripts/open-ui.mjs          直接打开默认浏览器
//   node scripts/open-ui.mjs --print  只打印当前地址
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const args = process.argv.slice(2);
const printOnly = args.includes("--print");

function getHome() {
  const env = process.env.KIMI_CODE_HOME;
  return env && env.trim() ? env.trim() : path.join(os.homedir(), ".kimi-code");
}

function probe(port, timeoutMs = 500) {
  return new Promise((resolve) => {
    let done = false;
    const ac = new AbortController();
    const finish = (v) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        resolve(v);
      }
    };
    const timer = setTimeout(() => {
      try {
        ac.abort();
      } catch {}
      finish(null);
    }, timeoutMs);
    fetch(`http://127.0.0.1:${port}/api/health`, { signal: ac.signal })
      .then((r) => r.json())
      .then((d) => {
        if (d && d.ok && d.name === "relay-vision") finish({ version: String(d.version || ""), pid: d.pid, port });
        else finish(null);
      })
      .catch(() => finish(null));
  });
}

function cmpVersion(a, b) {
  const pa = String(a)
    .split(".")
    .map((n) => Number(n) || 0);
  const pb = String(b)
    .split(".")
    .map((n) => Number(n) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

async function findAlive() {
  const ports = new Set();
  try {
    const info = JSON.parse(fs.readFileSync(path.join(getHome(), "relay-vision-port"), "utf8"));
    const p = Number(info && info.port);
    if (Number.isInteger(p) && p > 0 && p < 65536) ports.add(p);
  } catch {}
  const base = Number(process.env.RELAY_VISION_PORT) || 17321;
  for (let i = 0; i <= 20; i++) ports.add(base + i);
  const results = await Promise.all([...ports].map(async (p) => ({ p, h: await probe(p) })));
  const alive = results.filter((r) => r.h);
  if (!alive.length) return null;
  alive.sort((a, b) => cmpVersion(b.h.version, a.h.version) || a.p - b.p);
  return {
    url: `http://127.0.0.1:${alive[0].p}/`,
    version: alive[0].h.version,
    pid: alive[0].h.pid,
    port: alive[0].p,
    all: alive,
  };
}

function openBrowser(url) {
  try {
    let child;
    if (process.platform === "win32") {
      child = spawn("cmd.exe", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true });
    } else if (process.platform === "darwin") {
      child = spawn("open", [url], { detached: true, stdio: "ignore" });
    } else {
      child = spawn("xdg-open", [url], { detached: true, stdio: "ignore" });
    }
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

const found = await findAlive();
if (!found) {
  console.error("未找到正在运行的 relay-vision 配置页面。");
  console.error("请先启动 Kimi Code（插件服务会随 Kimi Code / 新会话启动），或在 Kimi Code 里执行 /relay-vision:ui。");
  process.exit(1);
}
if (printOnly) {
  console.log(found.url);
  process.exit(0);
}
openBrowser(found.url);
console.log(`已打开配置页面: ${found.url} (v${found.version}, pid ${found.pid})`);

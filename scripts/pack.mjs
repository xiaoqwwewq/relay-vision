#!/usr/bin/env node
// 打包插件为可分发 zip：node scripts/pack.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "kimi.plugin.json"), "utf8"));
const version = manifest.version || "0.0.0";
const name = manifest.name || "plugin";

const INCLUDE = [
  "kimi.plugin.json",
  "package.json",
  "README.md",
  "LICENSE",
  "locales",
  "skills",
  "commands",
  "mcp",
  "lib",
  "web",
  "scripts",
  "open-ui.cmd",
  "open-ui.sh",
];

function copyRecursive(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      if (entry === "dist" || entry === "node_modules" || entry === ".git") continue;
      copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
  } else if (stat.isFile()) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

const distDir = path.join(root, "dist");
fs.mkdirSync(distDir, { recursive: true });
const zipName = `${name}-${version}.zip`;
const zipPath = path.join(distDir, zipName);
if (fs.existsSync(zipPath)) fs.rmSync(zipPath, { force: true });

const staging = fs.mkdtempSync(path.join(os.tmpdir(), `${name}-pack-`));
try {
  for (const item of INCLUDE) {
    const src = path.join(root, item);
    if (!fs.existsSync(src)) continue;
    copyRecursive(src, path.join(staging, item));
  }

  if (process.platform === "win32") {
    const ps = `Compress-Archive -Path '${staging.replace(/'/g, "''")}\\*' -DestinationPath '${zipPath.replace(/'/g, "''")}' -Force`;
    execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], {
      stdio: "inherit",
    });
  } else {
    try {
      execFileSync("zip", ["-r", "-q", zipPath, "."], { cwd: staging, stdio: "inherit" });
    } catch (err) {
      if (err && err.code === "ENOENT") {
        throw new Error("未找到 zip 命令，请先安装 zip，或在 Windows 上运行本脚本。");
      }
      throw err;
    }
  }
  const size = fs.statSync(zipPath).size;
  console.log(`已生成: ${zipPath} (${(size / 1024).toFixed(1)} KB)`);
} finally {
  fs.rmSync(staging, { recursive: true, force: true });
}

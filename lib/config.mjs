import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const VISUAL_CAPABILITIES = ["image_in", "video_in", "audio_in"];
const RELAY_EXCLUDED_TYPES = new Set(["kimi", "anthropic", "google-genai", "vertexai", "bedrock"]);
const MAX_CONTEXT_UPPER_BOUND = 1_000_000_000;
const BACKUP_RE = /^config\.toml\..+\.bak$/;
const BACKUP_REASONS = new Set(["model-save", "batch-update", "delete", "pre-restore", "provider-edit"]);
const DEFAULT_BACKUP_KEEP = 20;
const MAX_BACKUP_KEEP = 500;

export function getKimiHome() {
  const env = process.env.KIMI_CODE_HOME;
  if (env && env.trim()) return env.trim();
  return path.join(os.homedir(), ".kimi-code");
}

export function getConfigPath() {
  return path.join(getKimiHome(), "config.toml");
}

export function getBackupsDir() {
  return path.join(getKimiHome(), "backups");
}

export function isRelayProvider(id, provider) {
  if (!provider) return false;
  if (String(id).startsWith("managed:")) return false;
  return !RELAY_EXCLUDED_TYPES.has(provider.type);
}

function readConfigFile(configPath) {
  try {
    return fs.readFileSync(configPath, "utf8");
  } catch (err) {
    throw new Error(`无法读取配置文件 ${configPath}: ${err.message}`);
  }
}

function atomicWrite(configPath, text) {
  const tmp = `${configPath}.relay-vision.tmp`;
  fs.writeFileSync(tmp, text, "utf8");
  try {
    fs.renameSync(tmp, configPath);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {}
    throw new Error(`写入配置文件失败: ${err.message}`);
  }
}

function maskApiKey(key) {
  if (!key) return "";
  const s = String(key);
  if (s.length <= 8) return "••••••";
  return `${s.slice(0, 3)}…${s.slice(-4)}`;
}

/* ================= settings ================= */

function getSettingsPath() {
  return path.join(getKimiHome(), "relay-vision-settings.json");
}

export function getSettings() {
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(getSettingsPath(), "utf8"));
  } catch {}
  let keep = Number(raw && raw.backupKeep);
  if (!Number.isInteger(keep) || keep < 1 || keep > MAX_BACKUP_KEEP) keep = DEFAULT_BACKUP_KEEP;
  const autoOpen = raw && typeof raw.autoOpen === "boolean" ? raw.autoOpen : false;
  return { backupKeep: keep, autoOpen };
}

export function updateSettings(patch = {}) {
  const next = { ...getSettings() };
  let prune = false;
  if (Object.prototype.hasOwnProperty.call(patch, "backupKeep") && patch.backupKeep !== undefined) {
    if (!Number.isInteger(patch.backupKeep) || patch.backupKeep < 1 || patch.backupKeep > MAX_BACKUP_KEEP) {
      throw new Error(`备份保留数量必须是 1 ~ ${MAX_BACKUP_KEEP} 之间的整数`);
    }
    next.backupKeep = patch.backupKeep;
    prune = true;
  }
  if (Object.prototype.hasOwnProperty.call(patch, "autoOpen") && patch.autoOpen !== undefined) {
    if (typeof patch.autoOpen !== "boolean") throw new Error("autoOpen 必须是布尔值");
    next.autoOpen = patch.autoOpen;
  }
  fs.mkdirSync(getKimiHome(), { recursive: true });
  const file = getSettingsPath();
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, file);
  if (prune) pruneBackups();
  return next;
}

/* ================= backups ================= */

function listBackupFiles() {
  const dir = getBackupsDir();
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    if (!BACKUP_RE.test(name)) continue;
    const full = path.join(dir, name);
    let st;
    try {
      st = fs.lstatSync(full);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    out.push({ name, full, mtimeMs: st.mtimeMs, size: st.size });
  }
  out.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
  return out;
}

function pruneBackups(protectNames = []) {
  const keep = getSettings().backupKeep;
  const files = listBackupFiles();
  const protect = new Set(protectNames.map((n) => path.basename(String(n))));
  let kept = 0;
  for (const f of files) {
    if (kept < keep) {
      kept++;
      continue;
    }
    if (protect.has(f.name)) continue;
    try {
      fs.unlinkSync(f.full);
    } catch {}
  }
}

export function createBackup(original, reason, protectNames = []) {
  const dir = getBackupsDir();
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const safeReason = BACKUP_REASONS.has(reason) ? reason : "manual";
  let name = `config.toml.${stamp}.${safeReason}.bak`;
  let n = 1;
  while (fs.existsSync(path.join(dir, name))) {
    name = `config.toml.${stamp}-${n}.${safeReason}.bak`;
    n++;
  }
  const full = path.join(dir, name);
  fs.writeFileSync(full, original, "utf8");
  pruneBackups([...protectNames, name]);
  return full;
}

function commitConfig(original, next, configPath, reason, protectNames = []) {
  const backupPath = createBackup(original, reason, protectNames);
  atomicWrite(configPath, next);
  return backupPath;
}

export function listBackups() {
  const files = listBackupFiles();
  const backups = files.map((f) => {
    let reason = "legacy";
    let stamp = f.name.replace(/^config\.toml\./, "").replace(/\.bak$/, "");
    for (const r of BACKUP_REASONS) {
      if (stamp.endsWith(`.${r}`)) {
        reason = r;
        stamp = stamp.slice(0, -(r.length + 1));
        break;
      }
    }
    let modelCount = null;
    let defaultModel = null;
    let valid = true;
    try {
      const text = fs.readFileSync(f.full, "utf8");
      const parsed = parseConfigText(text);
      modelCount = Object.keys(parsed.models).length;
      defaultModel = parsed.defaultModel;
      valid = text.trim().length > 0;
    } catch {
      valid = false;
    }
    return {
      name: f.name,
      size: f.size,
      mtimeMs: Math.round(f.mtimeMs),
      stamp,
      reason,
      modelCount,
      defaultModel,
      valid,
    };
  });
  return { backupDir: getBackupsDir(), keep: getSettings().backupKeep, autoOpen: getSettings().autoOpen, backups };
}

function checkBackupName(name) {
  if (typeof name !== "string" || !BACKUP_RE.test(name) || path.basename(name) !== name) {
    throw new Error("备份文件名不合法");
  }
  const full = path.join(getBackupsDir(), name);
  let st;
  try {
    st = fs.lstatSync(full);
  } catch {
    throw new Error(`备份不存在: ${name}`);
  }
  if (!st.isFile()) throw new Error("备份不是普通文件");
  return full;
}

export function restoreBackup(name) {
  const full = checkBackupName(name);
  const backupText = fs.readFileSync(full, "utf8");
  if (!backupText.trim()) throw new Error("备份文件为空，无法恢复");
  let parsed;
  try {
    parsed = parseConfigText(backupText);
  } catch (err) {
    throw new Error(`备份内容无法解析: ${err.message}`);
  }
  if (!Object.keys(parsed.models).length && !Object.keys(parsed.providers).length) {
    throw new Error("备份内容里没有任何 provider 或模型，已中止恢复");
  }
  const configPath = getConfigPath();
  let current = "";
  try {
    current = readConfigFile(configPath);
  } catch {
    current = "";
  }
  if (current === backupText) {
    return { restoredFrom: name, changed: false, backupPath: null, configPath, requiresReload: false };
  }
  const backupPath = createBackup(current, "pre-restore", [name]);
  atomicWrite(configPath, backupText);
  return { restoredFrom: name, changed: true, backupPath, configPath, requiresReload: true };
}

export function deleteBackup(name) {
  const full = checkBackupName(name);
  fs.unlinkSync(full);
  return { deleted: name };
}

/* ================= TOML text helpers ================= */

function unescapeBasicString(raw) {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    const next = raw[++i];
    switch (next) {
      case "b": out += "\b"; break;
      case "t": out += "\t"; break;
      case "n": out += "\n"; break;
      case "f": out += "\f"; break;
      case "r": out += "\r"; break;
      case '"': out += '"'; break;
      case "\\": out += "\\"; break;
      case "u": {
        out += String.fromCharCode(parseInt(raw.slice(i + 1, i + 5), 16));
        i += 4;
        break;
      }
      case "U": {
        out += String.fromCodePoint(parseInt(raw.slice(i + 1, i + 9), 16));
        i += 8;
        break;
      }
      default:
        out += next ?? "";
    }
  }
  return out;
}

function parseDottedKey(raw) {
  const parts = [];
  let i = 0;
  while (i < raw.length) {
    while (i < raw.length && /\s/.test(raw[i])) i++;
    if (i >= raw.length) break;
    if (raw[i] === '"') {
      i++;
      let buf = "";
      while (i < raw.length) {
        const ch = raw[i];
        if (ch === "\\") {
          buf += ch + (raw[i + 1] ?? "");
          i += 2;
        } else if (ch === '"') {
          i++;
          break;
        } else {
          buf += ch;
          i++;
        }
      }
      parts.push(unescapeBasicString(buf));
    } else if (raw[i] === "'") {
      i++;
      let buf = "";
      while (i < raw.length && raw[i] !== "'") buf += raw[i++];
      i++;
      parts.push(buf);
    } else {
      let buf = "";
      while (i < raw.length && raw[i] !== "." && !/\s/.test(raw[i])) buf += raw[i++];
      parts.push(buf);
    }
    while (i < raw.length && /\s/.test(raw[i])) i++;
    if (raw[i] === ".") i++;
  }
  return parts;
}

function countOccurrences(haystack, needle) {
  let count = 0;
  let idx = 0;
  while ((idx = haystack.indexOf(needle, idx)) !== -1) {
    count++;
    idx += needle.length;
  }
  return count;
}

function parseSimpleValue(raw) {
  const s = raw.trim();
  if (s.startsWith('"')) {
    let j = 1;
    let buf = "";
    while (j < s.length) {
      const c = s[j];
      if (c === "\\") {
        buf += c + (s[j + 1] ?? "");
        j += 2;
        continue;
      }
      if (c === '"') break;
      buf += c;
      j++;
    }
    return unescapeBasicString(buf);
  }
  if (s.startsWith("'")) {
    const end = s.indexOf("'", 1);
    return end === -1 ? s.slice(1) : s.slice(1, end);
  }
  let token = "";
  for (const c of s) {
    if (c === "#" || /\s/.test(c)) break;
    token += c;
  }
  if (/^-?\d+$/.test(token)) return Number(token);
  if (token === "true") return true;
  if (token === "false") return false;
  return token;
}

function scanScalarEnd(line, col) {
  if (line[col] === '"') {
    let j = col + 1;
    while (j < line.length) {
      if (line[j] === "\\") {
        j += 2;
        continue;
      }
      if (line[j] === '"') return j + 1;
      j++;
    }
    return line.length;
  }
  if (line[col] === "'") {
    const end = line.indexOf("'", col + 1);
    return end === -1 ? line.length : end + 1;
  }
  let j = col;
  while (j < line.length && !/[\s#]/.test(line[j])) j++;
  return j;
}

function scanArray(lines, startLine, startCol) {
  let depth = 0;
  let started = false;
  let items = [];
  let line = startLine;
  let col = startCol;
  let endLine = startLine;
  let endCol = startCol;
  outer: while (line < lines.length) {
    const text = lines[line];
    while (col < text.length) {
      const ch = text[col];
      if (ch === "#") break;
      if (ch === "[") {
        depth++;
        started = true;
        col++;
        continue;
      }
      if (ch === "]") {
        depth--;
        col++;
        if (started && depth === 0) {
          endLine = line;
          endCol = col;
          break outer;
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        const quote = ch;
        let j = col + 1;
        let buf = "";
        let closed = false;
        while (j < text.length) {
          const c = text[j];
          if (quote === '"' && c === "\\") {
            buf += c + (text[j + 1] ?? "");
            j += 2;
            continue;
          }
          if (c === quote) {
            closed = true;
            break;
          }
          buf += c;
          j++;
        }
        if (depth >= 1) items.push(quote === '"' ? unescapeBasicString(buf) : buf);
        if (!closed) break;
        col = j + 1;
        continue;
      }
      col++;
    }
    line++;
    col = 0;
  }
  if (!started || depth !== 0) return null;
  return { items, endLine, endCol };
}

function readAssignments(lines, from, to) {
  const out = [];
  for (let i = from; i < to; i++) {
    const m = lines[i].match(/^(\s*)([A-Za-z0-9_-]+)(\s*=\s*)(.*)$/);
    if (!m) continue;
    out.push({
      key: m[2],
      line: i,
      keyStartCol: m[1].length,
      valueStartCol: m[1].length + m[2].length + m[3].length,
      rawValue: m[4],
    });
  }
  return out;
}

export function parseConfigText(text) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const headers = [];
  let inMulti = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (inMulti) {
      if (line.includes(inMulti)) inMulti = null;
      continue;
    }
    const tripleDouble = countOccurrences(line, '"""');
    const tripleSingle = countOccurrences(line, "'''");
    if (tripleDouble % 2 === 1) {
      inMulti = '"""';
      continue;
    }
    if (tripleSingle % 2 === 1) {
      inMulti = "'''";
      continue;
    }
    const trimmed = line.trim();
    if (!trimmed.startsWith("[")) continue;
    const m = trimmed.match(/^(\[\[?)(.*?)(\]\]?)\s*(?:#.*)?$/);
    if (!m) continue;
    const isArray = m[1] === "[[";
    if (isArray !== (m[3] === "]]")) continue;
    headers.push({ line: i, array: isArray, path: parseDottedKey(m[2]) });
  }

  const parsed = { eol, lines, providers: {}, models: {}, overrides: {}, defaultModel: null };

  for (let h = 0; h < headers.length; h++) {
    const header = headers[h];
    if (header.array) continue;
    const end = h + 1 < headers.length ? headers[h + 1].line : lines.length;
    const p = header.path;
    if (p.length === 0) continue;
    if (p[0] === "models" && p.length === 2) {
      parsed.models[p[1]] = parseModelBlock(lines, header.line, end, p[1]);
    } else if (p[0] === "models" && p.length === 3 && p[2] === "overrides") {
      parsed.overrides[p[1]] = parseOverridesBlock(lines, header.line, end, p[1]);
    } else if (p[0] === "providers" && p.length === 2) {
      parsed.providers[p[1]] = parseProviderBlock(lines, header.line, end, p[1]);
    }
  }

  const firstHeaderLine = headers.length ? headers[0].line : lines.length;
  for (const a of readAssignments(lines, 0, firstHeaderLine)) {
    if (a.key === "default_model") parsed.defaultModel = String(parseSimpleValue(a.rawValue));
  }
  return parsed;
}

function makeField(lines, a) {
  return {
    line: a.line,
    keyStartCol: a.keyStartCol,
    valueStartCol: a.valueStartCol,
    valueEndCol: scanScalarEnd(lines[a.line] || "", a.valueStartCol),
  };
}

function parseModelBlock(lines, headerLine, end, alias) {
  const entry = {
    alias,
    headerLine,
    blockEnd: end,
    provider: null,
    model: null,
    maxContextSize: null,
    maxContextSizeField: null,
    capabilities: [],
    capabilitiesField: null,
    providerLine: null,
    modelLine: null,
    maxContextSizeLine: null,
    indent: "",
  };
  for (const a of readAssignments(lines, headerLine + 1, end)) {
    if (a.key === "provider") {
      entry.provider = String(parseSimpleValue(a.rawValue));
      entry.providerLine = a.line;
    } else if (a.key === "model") {
      entry.model = String(parseSimpleValue(a.rawValue));
      entry.modelLine = a.line;
    } else if (a.key === "max_context_size") {
      const v = parseSimpleValue(a.rawValue);
      entry.maxContextSize = typeof v === "number" ? v : Number(v) || null;
      entry.maxContextSizeLine = a.line;
      entry.maxContextSizeField = makeField(lines, a);
    } else if (a.key === "capabilities") {
      const scanned = scanArray(lines, a.line, a.valueStartCol);
      if (scanned) {
        entry.capabilities = scanned.items;
        entry.capabilitiesField = {
          keyStartLine: a.line,
          keyStartCol: a.keyStartCol,
          valueEndLine: scanned.endLine,
          valueEndCol: scanned.endCol,
        };
      }
    }
  }
  const refLine = entry.modelLine ?? entry.providerLine ?? entry.maxContextSizeLine;
  if (refLine != null) {
    const m = lines[refLine].match(/^\s*/);
    entry.indent = m ? m[0] : "";
  }
  return entry;
}

function parseOverridesBlock(lines, headerLine, end, alias) {
  const entry = {
    alias,
    headerLine,
    blockEnd: end,
    capabilities: [],
    capabilitiesField: null,
    hasCapabilities: false,
    maxContextSize: null,
    maxContextSizeField: null,
    indent: "",
  };
  for (const a of readAssignments(lines, headerLine + 1, end)) {
    if (a.key === "capabilities") {
      const scanned = scanArray(lines, a.line, a.valueStartCol);
      if (scanned) {
        entry.capabilities = scanned.items;
        entry.capabilitiesField = {
          keyStartLine: a.line,
          keyStartCol: a.keyStartCol,
          valueEndLine: scanned.endLine,
          valueEndCol: scanned.endCol,
        };
        entry.hasCapabilities = true;
      }
    } else if (a.key === "max_context_size") {
      const v = parseSimpleValue(a.rawValue);
      entry.maxContextSize = typeof v === "number" ? v : Number(v) || null;
      entry.maxContextSizeField = makeField(lines, a);
    }
  }
  return entry;
}

const PROVIDER_KEYS = ["type", "base_url", "display_name", "api_key", "api_key_env"];

function parseProviderBlock(lines, headerLine, end, id) {
  const entry = {
    id,
    headerLine,
    blockEnd: end,
    type: "",
    baseUrl: "",
    displayName: "",
    apiKey: "",
    hasApiKey: false,
    apiKeyEnv: "",
    fields: {},
    indent: "",
  };
  for (const a of readAssignments(lines, headerLine + 1, end)) {
    if (!PROVIDER_KEYS.includes(a.key)) continue;
    const str = String(parseSimpleValue(a.rawValue));
    entry.fields[a.key] = makeField(lines, a);
    if (a.key === "type") entry.type = str;
    else if (a.key === "base_url") entry.baseUrl = str;
    else if (a.key === "display_name") entry.displayName = str;
    else if (a.key === "api_key") {
      entry.apiKey = str;
      entry.hasApiKey = str.length > 0;
    } else if (a.key === "api_key_env") entry.apiKeyEnv = str;
  }
  for (let i = headerLine + 1; i < end; i++) {
    if (lines[i].trim() === "") continue;
    const m = lines[i].match(/^\s*/);
    entry.indent = m ? m[0] : "";
    break;
  }
  return entry;
}

export function effectiveCapabilities(parsed, alias) {
  const ov = parsed.overrides[alias];
  if (ov && ov.hasCapabilities) return ov.capabilities.slice();
  return parsed.models[alias] ? parsed.models[alias].capabilities.slice() : [];
}

export function effectiveMaxContextSize(parsed, alias) {
  const ov = parsed.overrides[alias];
  if (ov && ov.maxContextSizeField) return ov.maxContextSize;
  return parsed.models[alias] ? parsed.models[alias].maxContextSize : null;
}

export function formatCapabilities(caps) {
  return `[ ${caps.map((c) => JSON.stringify(c)).join(", ")} ]`;
}

export function stateFromText(text, configPath) {
  const parsed = parseConfigText(text);
  const providers = {};
  for (const [id, p] of Object.entries(parsed.providers)) {
    providers[id] = {
      id,
      type: p.type || "",
      baseUrl: p.baseUrl || "",
      displayName: p.displayName || "",
      relay: isRelayProvider(id, p),
      modelCount: 0,
      hasApiKey: Boolean(p.hasApiKey),
      apiKeyMasked: p.hasApiKey ? maskApiKey(p.apiKey) : "",
      apiKeyEnv: p.apiKeyEnv || "",
    };
  }
  const models = [];
  for (const [alias, m] of Object.entries(parsed.models)) {
    const prov = providers[m.provider] || {
      id: m.provider,
      type: "",
      baseUrl: "",
      displayName: "",
      relay: false,
      modelCount: 0,
      hasApiKey: false,
      apiKeyMasked: "",
      apiKeyEnv: "",
    };
    if (providers[m.provider]) providers[m.provider].modelCount++;
    const ov = parsed.overrides[alias];
    const overrideCaps = ov && ov.hasCapabilities ? ov.capabilities.slice() : null;
    const overrideSize = ov && ov.maxContextSizeField ? ov.maxContextSize : null;
    models.push({
      alias,
      provider: m.provider,
      model: m.model,
      maxContextSize: m.maxContextSize,
      overridesMaxContextSize: overrideSize,
      effectiveMaxContextSize: overrideSize ?? m.maxContextSize,
      capabilities: m.capabilities.slice(),
      overridesCapabilities: overrideCaps,
      effectiveCapabilities: overrideCaps ?? m.capabilities.slice(),
      providerType: prov.type,
      providerBaseUrl: prov.baseUrl,
      isRelay: prov.relay,
      isDefault: parsed.defaultModel === alias,
    });
  }
  return { configPath, defaultModel: parsed.defaultModel, providers: Object.values(providers), models };
}

export function getState() {
  const configPath = getConfigPath();
  const text = readConfigFile(configPath);
  return stateFromText(text, configPath);
}

/* ================= editors ================= */

function setBlockCapabilities(text, alias, kind, caps) {
  const parsed = parseConfigText(text);
  const entry = kind === "model" ? parsed.models[alias] : parsed.overrides[alias];
  if (!entry) throw new Error(`未找到${kind === "model" ? "模型" : " overrides "}配置: ${alias}`);
  const lines = parsed.lines.slice();
  const formatted = formatCapabilities(caps);
  const field = entry.capabilitiesField;
  if (field) {
    const prefix = lines[field.keyStartLine].slice(0, field.keyStartCol);
    const suffix = lines[field.valueEndLine].slice(field.valueEndCol);
    const newLine = `${prefix}capabilities = ${formatted}${suffix}`;
    lines.splice(field.keyStartLine, field.valueEndLine - field.keyStartLine + 1, newLine);
  } else {
    const indent = entry.indent ?? "";
    let insertAt;
    if (kind === "model") {
      const ref = entry.maxContextSizeLine ?? entry.modelLine ?? entry.providerLine ?? entry.headerLine;
      insertAt = ref + 1;
    } else {
      insertAt = entry.headerLine + 1;
    }
    lines.splice(insertAt, 0, `${indent}capabilities = ${formatted}`);
  }
  return lines.join(parsed.eol);
}

function insertIntoBlock(lines, parsed, entry, lineText) {
  let lastContent = entry.headerLine;
  for (let i = entry.headerLine + 1; i < entry.blockEnd; i++) {
    if (lines[i].trim() !== "") lastContent = i;
  }
  lines.splice(lastContent + 1, 0, lineText);
  return lines.join(parsed.eol);
}

function setBlockContextSize(text, alias, kind, size) {
  const parsed = parseConfigText(text);
  const entry = kind === "model" ? parsed.models[alias] : parsed.overrides[alias];
  if (!entry) throw new Error(`未找到${kind === "model" ? "模型" : " overrides "}配置: ${alias}`);
  const lines = parsed.lines.slice();
  const field = entry.maxContextSizeField;
  if (field) {
    const line = lines[field.line];
    lines[field.line] = `${line.slice(0, field.valueStartCol)}${size}${line.slice(field.valueEndCol)}`;
    return lines.join(parsed.eol);
  }
  const indent = entry.indent ?? "";
  let ref;
  if (kind === "model") ref = entry.modelLine ?? entry.providerLine ?? entry.headerLine;
  else ref = entry.headerLine;
  if (ref != null && lines[ref] !== undefined && entry.headerLine !== ref) {
    lines.splice(ref + 1, 0, `${indent}max_context_size = ${size}`);
    return lines.join(parsed.eol);
  }
  return insertIntoBlock(lines, parsed, entry, `${indent}max_context_size = ${size}`);
}

function setProviderField(text, providerId, tomlKey, value) {
  const parsed = parseConfigText(text);
  const entry = parsed.providers[providerId];
  if (!entry) throw new Error(`配置文件中没有该 provider: ${providerId}`);
  const lines = parsed.lines.slice();
  const field = entry.fields[tomlKey];
  const literal = JSON.stringify(String(value));
  if (field) {
    const line = lines[field.line];
    lines[field.line] = `${line.slice(0, field.valueStartCol)}${literal}${line.slice(field.valueEndCol)}`;
    return lines.join(parsed.eol);
  }
  return insertIntoBlock(lines, parsed, entry, `${entry.indent ?? ""}${tomlKey} = ${literal}`);
}

function appendOverrides(text, alias, caps) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  let out = text;
  if (out.length && !out.endsWith("\n")) out += eol;
  if (out.length && !out.endsWith(eol + eol)) out += eol;
  out += `[models.${JSON.stringify(alias)}.overrides]${eol}`;
  out += `capabilities = ${formatCapabilities(caps)}${eol}`;
  return out;
}

function sameArray(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function applySingleModelEdits(text, alias, { contextSize, toggles, writeOverrides }) {
  let next = text;
  const parsed = parseConfigText(next);
  if (!parsed.models[alias]) throw new Error(`配置文件中没有该模型: ${alias}`);
  const hasOverrideCaps = !!(parsed.overrides[alias] && parsed.overrides[alias].hasCapabilities);
  const beforeCaps = effectiveCapabilities(parsed, alias);
  const hasToggle = toggles && Object.keys(toggles).length > 0;
  let expectedCaps = beforeCaps;

  if (hasToggle) {
    const set = new Set(beforeCaps);
    const desired = {};
    for (const cap of VISUAL_CAPABILITIES) {
      desired[cap] = Object.prototype.hasOwnProperty.call(toggles, cap) ? Boolean(toggles[cap]) : set.has(cap);
    }
    const nonVisual = beforeCaps.filter((c) => !VISUAL_CAPABILITIES.includes(c));
    expectedCaps = [...nonVisual, ...VISUAL_CAPABILITIES.filter((c) => desired[c])];
    next = setBlockCapabilities(next, alias, "model", expectedCaps);
    const needOverrides = Boolean(writeOverrides) || hasOverrideCaps;
    if (needOverrides) {
      const rp = parseConfigText(next);
      next = rp.overrides[alias] ? setBlockCapabilities(next, alias, "overrides", expectedCaps) : appendOverrides(next, alias, expectedCaps);
    }
  } else if (writeOverrides) {
    const rp = parseConfigText(next);
    const eff = effectiveCapabilities(rp, alias);
    expectedCaps = eff;
    next = rp.overrides[alias] ? setBlockCapabilities(next, alias, "overrides", eff) : appendOverrides(next, alias, eff);
  }

  let expectedSize;
  if (contextSize !== undefined && contextSize !== null) {
    next = setBlockContextSize(next, alias, "model", contextSize);
    const rp = parseConfigText(next);
    if (rp.overrides[alias] && rp.overrides[alias].maxContextSizeField) {
      next = setBlockContextSize(next, alias, "overrides", contextSize);
    }
    expectedSize = contextSize;
  } else {
    expectedSize = effectiveMaxContextSize(parseConfigText(next), alias);
  }
  return { next, expectedCaps, expectedSize };
}

export function batchUpdateModels(aliases, options = {}) {
  if (!Array.isArray(aliases)) throw new Error("aliases 必须是模型别名数组");
  const unique = [...new Set(aliases.filter((a) => typeof a === "string" && a))];
  if (!unique.length) throw new Error("请至少指定一个模型");

  let contextSize = options.contextSize;
  if (contextSize === undefined || contextSize === null) {
    contextSize = null;
  } else if (!Number.isInteger(contextSize) || contextSize <= 0 || contextSize > MAX_CONTEXT_UPPER_BOUND) {
    throw new Error(`上下文大小必须是 1 ~ ${MAX_CONTEXT_UPPER_BOUND} 之间的整数（tokens）`);
  }

  const toggles = {};
  const rawToggles = options.toggles && typeof options.toggles === "object" ? options.toggles : {};
  for (const cap of VISUAL_CAPABILITIES) {
    if (Object.prototype.hasOwnProperty.call(rawToggles, cap)) toggles[cap] = Boolean(rawToggles[cap]);
  }
  const writeOverrides = Boolean(options.writeOverrides);
  if (contextSize === null && !Object.keys(toggles).length && !writeOverrides) {
    throw new Error("没有要修改的内容");
  }
  const reason = BACKUP_REASONS.has(options.reason) ? options.reason : "batch-update";

  const configPath = getConfigPath();
  const original = readConfigFile(configPath);
  const parsed0 = parseConfigText(original);
  for (const alias of unique) {
    if (!parsed0.models[alias]) throw new Error(`配置文件中没有该模型: ${alias}`);
  }

  const before = {};
  for (const alias of unique) {
    before[alias] = {
      caps: effectiveCapabilities(parsed0, alias),
      size: effectiveMaxContextSize(parsed0, alias),
    };
  }

  let next = original;
  const expected = {};
  for (const alias of unique) {
    const r = applySingleModelEdits(next, alias, { contextSize, toggles, writeOverrides });
    next = r.next;
    expected[alias] = { caps: r.expectedCaps, size: r.expectedSize };
  }

  const finalParsed = parseConfigText(next);
  if (Object.keys(finalParsed.models).length !== Object.keys(parsed0.models).length) {
    throw new Error("校验失败：模型数量发生变化，已中止写入");
  }
  if (Object.keys(finalParsed.providers).length !== Object.keys(parsed0.providers).length) {
    throw new Error("校验失败：provider 数量发生变化，已中止写入");
  }

  const updatedAliases = [];
  const models = [];
  for (const alias of unique) {
    if (!finalParsed.models[alias]) throw new Error(`校验失败：模型 ${alias} 丢失，已中止写入`);
    const effCaps = effectiveCapabilities(finalParsed, alias);
    const effSize = effectiveMaxContextSize(finalParsed, alias);
    if (!sameArray(effCaps, expected[alias].caps)) {
      throw new Error(`校验失败：模型 ${alias} 生效的 capabilities 与预期不一致，已中止写入`);
    }
    if (effSize !== expected[alias].size) {
      throw new Error(`校验失败：模型 ${alias} 生效的 max_context_size 与预期不一致，已中止写入`);
    }
    const changed = !sameArray(before[alias].caps, effCaps) || before[alias].size !== effSize;
    if (changed) updatedAliases.push(alias);
    const ov = finalParsed.overrides[alias];
    models.push({
      alias,
      changed,
      previousCapabilities: before[alias].caps,
      capabilities: effCaps,
      previousMaxContextSize: before[alias].size,
      maxContextSize: effSize,
      mainMaxContextSize: finalParsed.models[alias].maxContextSize,
      overridesCapabilities: ov && ov.hasCapabilities ? ov.capabilities.slice() : null,
    });
  }

  const changed = next !== original;
  const backupPath = changed ? commitConfig(original, next, configPath, reason) : null;
  return {
    changed,
    aliases: unique,
    updatedAliases,
    models,
    backupPath,
    configPath,
    requiresReload: changed,
  };
}

export function updateModelCapabilities(alias, toggles = {}, options = {}) {
  if (!alias || typeof alias !== "string") throw new Error("缺少模型别名 alias");
  const hasAnyToggle = VISUAL_CAPABILITIES.some((cap) => Object.prototype.hasOwnProperty.call(toggles || {}, cap));
  if (!hasAnyToggle && !options.writeOverrides) {
    const st = getState();
    const m = st.models.find((x) => x.alias === alias);
    if (!m) throw new Error(`配置文件中没有该模型: ${alias}`);
    return {
      changed: false,
      alias,
      previousCapabilities: m.effectiveCapabilities,
      capabilities: m.effectiveCapabilities,
      effectiveCapabilities: m.effectiveCapabilities,
      overridesCapabilities: m.overridesCapabilities,
      backupPath: null,
      configPath: st.configPath,
      requiresReload: false,
    };
  }
  const res = batchUpdateModels([alias], { toggles, writeOverrides: Boolean(options.writeOverrides), reason: "model-save" });
  const m = res.models[0];
  return {
    changed: res.changed,
    alias,
    previousCapabilities: m.previousCapabilities,
    capabilities: m.capabilities,
    effectiveCapabilities: m.capabilities,
    overridesCapabilities: m.overridesCapabilities,
    backupPath: res.backupPath,
    configPath: res.configPath,
    requiresReload: res.requiresReload,
  };
}

export function deleteModels(aliases) {
  if (!Array.isArray(aliases)) throw new Error("aliases 必须是模型别名数组");
  const unique = [...new Set(aliases.filter((a) => typeof a === "string" && a))];
  if (!unique.length) throw new Error("请至少指定一个要删除的模型");
  const configPath = getConfigPath();
  const original = readConfigFile(configPath);
  const parsed = parseConfigText(original);
  const missing = unique.filter((a) => !parsed.models[a]);
  if (missing.length) throw new Error(`配置文件中没有这些模型: ${missing.join(", ")}`);
  if (parsed.defaultModel && unique.includes(parsed.defaultModel)) {
    throw new Error(`不能删除默认模型 ${parsed.defaultModel}，请先在配置里切换 default_model`);
  }

  const lines = parsed.lines.slice();
  const ranges = [];
  for (const alias of unique) {
    const m = parsed.models[alias];
    ranges.push([m.headerLine, m.blockEnd]);
    const ov = parsed.overrides[alias];
    if (ov) ranges.push([ov.headerLine, ov.blockEnd]);
  }
  const cleaned = ranges
    .map(([s, e]) => {
      let end = e;
      while (end > s + 1 && lines[end - 1] !== undefined && lines[end - 1].trim() === "") end--;
      return [s, end];
    })
    .sort((a, b) => b[0] - a[0]);

  for (const [s, e] of cleaned) {
    lines.splice(s, e - s);
  }
  let next = lines.join(parsed.eol);
  if (original.endsWith("\n") && !next.endsWith("\n")) next += parsed.eol;
  next = next.replace(/(\r?\n){3,}/g, (m, eol) => eol + eol);

  const finalParsed = parseConfigText(next);
  for (const alias of unique) {
    if (finalParsed.models[alias]) throw new Error(`校验失败：模型 ${alias} 仍然存在，已中止写入`);
    if (finalParsed.overrides[alias]) throw new Error(`校验失败：模型 ${alias} 的 overrides 仍然存在，已中止写入`);
  }
  if (Object.keys(finalParsed.models).length !== Object.keys(parsed.models).length - unique.length) {
    throw new Error("校验失败：删除后模型数量不符合预期，已中止写入");
  }
  if (Object.keys(finalParsed.providers).length !== Object.keys(parsed.providers).length) {
    throw new Error("校验失败：provider 数量发生变化，已中止写入");
  }
  if (next === original) throw new Error("未产生任何修改，已中止写入");

  const backupPath = commitConfig(original, next, configPath, "delete");
  return {
    deleted: unique,
    backupPath,
    configPath,
    remainingModels: Object.keys(finalParsed.models).length,
    requiresReload: true,
  };
}

/* ================= provider editing ================= */

export function updateProvider(providerId, patch = {}) {
  if (!providerId || typeof providerId !== "string") throw new Error("缺少 provider id");
  const configPath = getConfigPath();
  const original = readConfigFile(configPath);
  const parsed0 = parseConfigText(original);
  const prov0 = parsed0.providers[providerId];
  if (!prov0) throw new Error(`配置文件中没有该 provider: ${providerId}`);

  let next = original;
  const changes = [];
  const apply = (tomlKey, newVal, oldVal) => {
    const nv = String(newVal);
    if (nv === String(oldVal ?? "")) return;
    next = setProviderField(next, providerId, tomlKey, nv);
    changes.push(tomlKey);
  };

  if (Object.prototype.hasOwnProperty.call(patch, "displayName") && patch.displayName !== undefined) {
    apply("display_name", String(patch.displayName), prov0.displayName);
  }
  if (Object.prototype.hasOwnProperty.call(patch, "type") && patch.type !== undefined) {
    const t = String(patch.type).trim();
    if (!t) throw new Error("type 不能为空");
    apply("type", t, prov0.type);
  }
  if (Object.prototype.hasOwnProperty.call(patch, "baseUrl") && patch.baseUrl !== undefined) {
    const u = String(patch.baseUrl).trim();
    if (!u) throw new Error("base_url 不能为空");
    if (!/^https?:\/\//i.test(u)) throw new Error("base_url 需以 http:// 或 https:// 开头");
    apply("base_url", u, prov0.baseUrl);
  }
  if (Object.prototype.hasOwnProperty.call(patch, "apiKey") && patch.apiKey !== undefined) {
    const k = String(patch.apiKey).trim();
    if (k !== "") apply("api_key", k, prov0.apiKey);
  }

  const finalParsed = parseConfigText(next);
  const fp = finalParsed.providers[providerId];
  if (!fp) throw new Error("校验失败：provider 丢失，已中止写入");
  if (Object.keys(finalParsed.providers).length !== Object.keys(parsed0.providers).length) {
    throw new Error("校验失败：provider 数量发生变化，已中止写入");
  }
  if (Object.keys(finalParsed.models).length !== Object.keys(parsed0.models).length) {
    throw new Error("校验失败：模型数量发生变化，已中止写入");
  }
  if (patch.displayName !== undefined && fp.displayName !== String(patch.displayName)) {
    throw new Error("校验失败：display_name 与预期不一致，已中止写入");
  }
  if (patch.type !== undefined && fp.type !== String(patch.type).trim()) {
    throw new Error("校验失败：type 与预期不一致，已中止写入");
  }
  if (patch.baseUrl !== undefined && fp.baseUrl !== String(patch.baseUrl).trim()) {
    throw new Error("校验失败：base_url 与预期不一致，已中止写入");
  }
  if (patch.apiKey !== undefined && String(patch.apiKey).trim() !== "" && fp.apiKey !== String(patch.apiKey).trim()) {
    throw new Error("校验失败：api_key 与预期不一致，已中止写入");
  }

  const changed = next !== original;
  const backupPath = changed ? commitConfig(original, next, configPath, "provider-edit") : null;
  return {
    changed,
    provider: {
      id: providerId,
      type: fp.type,
      baseUrl: fp.baseUrl,
      displayName: fp.displayName,
      relay: isRelayProvider(providerId, fp),
      hasApiKey: fp.hasApiKey,
      apiKeyMasked: fp.hasApiKey ? maskApiKey(fp.apiKey) : "",
      apiKeyEnv: fp.apiKeyEnv || "",
      modelCount: Object.values(finalParsed.models).filter((m) => m.provider === providerId).length,
    },
    changedFields: changes,
    backupPath,
    configPath,
    requiresReload: changed,
  };
}

(() => {
  "use strict";

  const CSRF = document.querySelector('meta[name="csrf-token"]').content;
  const VISUAL = [
    { key: "image_in", label: "图片输入", desc: "允许把截图、照片等图片作为上下文发送给该模型" },
    { key: "video_in", label: "视频输入", desc: "允许向该模型发送视频内容（仅在上游确实支持时开启）" },
    { key: "audio_in", label: "音频输入", desc: "允许向该模型发送音频内容（仅在上游确实支持时开启）" },
  ];
  const VISUAL_KEYS = VISUAL.map((v) => v.key);
  const CONTEXT_PRESETS = [
    { label: "4K", value: 4096 },
    { label: "8K", value: 8192 },
    { label: "16K", value: 16384 },
    { label: "32K", value: 32768 },
    { label: "64K", value: 65536 },
    { label: "128K", value: 131072 },
    { label: "200K", value: 200000 },
    { label: "256K", value: 256000 },
    { label: "512K", value: 524288 },
    { label: "1M", value: 1000000 },
  ];
  const MAX_CONTEXT = 1000000000;
  const PROVIDER_TYPES = ["openai", "openai_responses", "kimi", "anthropic", "google-genai", "vertexai", "bedrock"];
  const REASON_LABELS = {
    "model-save": "单模型保存",
    "batch-update": "批量修改",
    delete: "删除模型",
    "pre-restore": "恢复前备份",
    "provider-edit": "提供商修改",
    legacy: "历史备份",
  };

  const $ = (sel) => document.querySelector(sel);
  const banner = $("#banner");
  const toastEl = $("#toast");
  const listEl = $("#model-list");
  const detailEl = $("#detail");
  const searchEl = $("#search");
  const relayOnlyEl = $("#relay-only");
  const selectionBar = $("#selection-bar");
  const modalRoot = $("#modal-root");

  let state = null;
  let models = [];
  let providersById = new Map();
  let modelByAlias = new Map();
  let selection = new Set();
  let view = { mode: "empty" };
  let modelDraft = null;
  let modelBaseline = null;
  let batchDraft = null;
  let providerDraft = null;
  let providerBaseline = null;
  let backupsData = null;
  let keepDraft = null;
  let saving = false;
  let lastResult = null;
  let lastError = "";
  let toastTimer = null;

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
      else if (v === true) node.setAttribute(k, "");
      else node.setAttribute(k, String(v));
    }
    for (const child of children) {
      if (child === null || child === undefined) continue;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  function showBanner(message, kind) {
    if (!message) {
      banner.classList.add("hidden");
      banner.textContent = "";
      return;
    }
    banner.textContent = message;
    banner.className = "banner" + (kind === "info" ? " info" : "");
  }

  function toast(message) {
    toastEl.textContent = message;
    toastEl.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add("hidden"), 2800);
  }

  function parseContextInput(raw, { allowEmpty = false } = {}) {
    const s = String(raw === null || raw === undefined ? "" : raw).trim();
    if (s === "") {
      if (allowEmpty) return { value: null, error: "" };
      return { value: null, error: "请输入上下文大小（正整数，单位 tokens）" };
    }
    if (!/^\d+$/.test(s)) return { value: null, error: "上下文大小必须是正整数（单位 tokens）" };
    const n = Number(s);
    if (!Number.isSafeInteger(n) || n <= 0 || n > MAX_CONTEXT) {
      return { value: null, error: `上下文大小需在 1 ~ ${MAX_CONTEXT} 之间` };
    }
    return { value: n, error: "" };
  }

  function contextLabel(size) {
    if (size === null || size === undefined) return "未设置";
    const preset = CONTEXT_PRESETS.find((p) => p.value === size);
    return preset ? preset.label : String(size);
  }

  async function confirmModal({ title, message, confirmText = "确认", danger = true }) {
    return new Promise((resolve) => {
      modalRoot.textContent = "";
      const onKey = (e) => {
        if (e.key === "Escape") close(false);
      };
      const close = (val) => {
        modalRoot.textContent = "";
        document.removeEventListener("keydown", onKey);
        resolve(val);
      };
      const overlay = el(
        "div",
        { class: "modal-overlay", onclick: (e) => { if (e.target === overlay) close(false); } },
        el(
          "div",
          { class: "modal", role: "dialog", "aria-modal": "true" },
          el("h3", { text: title }),
          el("div", { class: "modal-body", text: message }),
          el(
            "div",
            { class: "modal-actions" },
            el("button", { type: "button", class: "btn ghost", text: "取消", onclick: () => close(false) }),
            el("button", { type: "button", class: danger ? "btn danger" : "btn primary", text: confirmText, onclick: () => close(true) }),
          ),
        ),
      );
      modalRoot.append(overlay);
      document.addEventListener("keydown", onKey);
    });
  }

  async function fetchState() {
    const res = await fetch("/api/state", { cache: "no-store" });
    const data = await res.json().catch(() => ({ ok: false, error: "响应不是合法 JSON" }));
    if (!res.ok || !data.ok) throw new Error(data.error || `读取状态失败 (HTTP ${res.status})`);
    return data;
  }

  function applyState(data) {
    state = data;
    providersById = new Map();
    for (const p of data.providers || []) providersById.set(p.id, p);
    models = data.models || [];
    modelByAlias = new Map(models.map((m) => [m.alias, m]));
    $("#config-path").textContent = data.configPath || "";
    $("#config-path").title = data.configPath || "";
    const infoEl = $("#server-info");
    if (infoEl) {
      infoEl.textContent = data.version ? `v${data.version} · 端口 ${data.port}` : "";
      infoEl.title = data.version ? `relay-vision v${data.version}，当前监听 127.0.0.1:${data.port}` : "";
      infoEl.classList.toggle("hidden", !data.version);
    }
  }

  /* ================= list & selection ================= */

  function updateSelectionBar() {
    const n = selection.size;
    selectionBar.classList.toggle("hidden", n === 0);
    $("#selection-count").textContent = `已选 ${n} 个模型`;
    $("#batch-btn").disabled = n === 0;
  }

  function renderList() {
    const q = searchEl.value.trim().toLowerCase();
    const relayOnly = relayOnlyEl.checked;
    listEl.textContent = "";

    const groups = new Map();
    for (const m of models) {
      if (relayOnly && !m.isRelay) continue;
      if (q) {
        const hay = `${m.alias} ${m.model || ""} ${m.provider || ""}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      if (!groups.has(m.provider)) groups.set(m.provider, []);
      groups.get(m.provider).push(m);
    }

    if (!groups.size) {
      listEl.append(el("div", { class: "list-empty", text: q || relayOnly ? "没有匹配的模型" : "config.toml 里没有找到模型" }));
      return;
    }

    for (const [providerId, list] of groups) {
      const p = providersById.get(providerId) || { id: providerId, type: "", baseUrl: "", relay: false };
      const aliases = list.map((m) => m.alias);
      const selectedInGroup = aliases.filter((a) => selection.has(a)).length;
      const allSelected = aliases.length > 0 && selectedInGroup === aliases.length;
      const someSelected = selectedInGroup > 0 && !allSelected;

      const selectAllCb = el("input", {
        type: "checkbox",
        "aria-label": `全选 ${providerId}`,
        onchange: (e) => {
          if (e.target.checked) for (const a of aliases) selection.add(a);
          else for (const a of aliases) selection.delete(a);
          renderList();
          updateSelectionBar();
        },
      });
      selectAllCb.checked = allSelected;
      selectAllCb.indeterminate = someSelected;

      const head = el(
        "div",
        { class: "provider-head" },
        el(
          "button",
          {
            type: "button",
            class: "provider-select",
            title: "点击进入该 provider 的批量设置",
            onclick: () => openProviderBatch(providerId),
          },
          el("span", { class: "provider-name", text: p.displayName ? `${p.id}（${p.displayName}）` : p.id }),
          el("span", { class: `tag ${p.relay ? "relay" : "official"}`, text: p.relay ? "中转" : "官方/内置" }),
          el("span", { class: "tag count", text: `${list.length} 个` }),
          el("span", { class: "batch-hint", text: "批量设置 →" }),
        ),
        el(
          "div",
          { class: "provider-sub" },
          p.baseUrl ? el("span", { class: "provider-url", text: p.baseUrl }) : el("span", { class: "provider-url" }),
          el(
            "div",
            { class: "provider-sub-actions" },
            el("label", { class: "check inline tiny" }, selectAllCb, " 全选本组"),
            el("button", {
              type: "button",
              class: "btn ghost small",
              text: "编辑提供商",
              title: "编辑该 provider 的 display_name / type / base_url / api_key",
              onclick: () => openProviderDetail(providerId),
            }),
          ),
        ),
      );
      listEl.append(head);

      for (const m of list) {
        const isSel = selection.has(m.alias);
        const cb = el("input", {
          type: "checkbox",
          "aria-label": `选择模型 ${m.alias}`,
          onchange: (e) => {
            if (e.target.checked) selection.add(m.alias);
            else selection.delete(m.alias);
            renderList();
            updateSelectionBar();
          },
        });
        cb.checked = isSel;

        const mini = el("span", { class: "model-sub" });
        for (const v of VISUAL) {
          const on = m.effectiveCapabilities.includes(v.key);
          mini.append(el("span", { class: `mini-cap${on ? " on" : ""}`, text: `${v.label.slice(0, 2)} ${on ? "开" : "关"}`, title: v.key }));
        }
        mini.append(el("span", { class: "mini-cap", text: `ctx ${contextLabel(m.effectiveMaxContextSize)}`, title: "max_context_size" }));
        if (m.isDefault) mini.append(el("span", { class: "tag default", text: "默认" }));
        if (m.overridesCapabilities || m.overridesMaxContextSize !== null) mini.append(el("span", { class: "tag override", text: "overrides" }));

        const item = el(
          "div",
          { class: "model-item" + (view.mode === "model" && view.alias === m.alias ? " selected" : "") },
          el("label", { class: "model-check" }, cb),
          el(
            "button",
            { type: "button", class: "model-main", title: m.alias, onclick: () => selectModel(m.alias) },
            el("span", { class: "model-alias", text: m.alias }),
            mini,
          ),
        );
        listEl.append(item);
      }
    }
  }

  /* ================= view switching ================= */

  function initialModelDraft(m) {
    return {
      image_in: m.effectiveCapabilities.includes("image_in"),
      video_in: m.effectiveCapabilities.includes("video_in"),
      audio_in: m.effectiveCapabilities.includes("audio_in"),
      writeOverrides: Boolean(m.overridesCapabilities),
      contextInput: m.effectiveMaxContextSize !== null && m.effectiveMaxContextSize !== undefined ? String(m.effectiveMaxContextSize) : "",
    };
  }

  function selectModel(alias) {
    const m = modelByAlias.get(alias);
    if (!m) return;
    view = { mode: "model", alias };
    modelDraft = initialModelDraft(m);
    modelBaseline = { ...modelDraft };
    lastResult = null;
    lastError = "";
    renderList();
    detailEl.scrollTop = 0;
    renderDetail();
  }

  function openBatchView({ title, providerId = null, candidateAliases }) {
    view = { mode: "batch", title, providerId, candidates: candidateAliases.slice(), targets: new Set(candidateAliases) };
    batchDraft = { contextInput: "", capState: { image_in: "keep", video_in: "keep", audio_in: "keep" }, writeOverrides: false };
    lastResult = null;
    lastError = "";
    renderList();
    detailEl.scrollTop = 0;
    renderDetail();
  }

  function openProviderBatch(providerId) {
    const aliases = models.filter((m) => m.provider === providerId).map((m) => m.alias);
    const p = providersById.get(providerId);
    openBatchView({
      title: `批量设置：${p && p.displayName ? `${providerId}（${p.displayName}）` : providerId}`,
      providerId,
      candidateAliases: aliases,
    });
  }

  function openSelectionBatch() {
    const aliases = models.filter((m) => selection.has(m.alias)).map((m) => m.alias);
    if (!aliases.length) return;
    openBatchView({ title: "批量设置：已选模型", providerId: null, candidateAliases: aliases });
  }

  function initialProviderDraft(p) {
    return {
      displayName: p.displayName || "",
      type: p.type || "openai",
      baseUrl: p.baseUrl || "",
      apiKey: "",
    };
  }

  function initialProviderBaseline(draft) {
    return { displayName: draft.displayName, type: draft.type, baseUrl: draft.baseUrl };
  }

  function openProviderDetail(providerId) {
    const p = providersById.get(providerId);
    if (!p) return;
    view = { mode: "provider", providerId };
    providerDraft = initialProviderDraft(p);
    providerBaseline = initialProviderBaseline(providerDraft);
    lastResult = null;
    lastError = "";
    renderList();
    detailEl.scrollTop = 0;
    renderDetail();
  }

  function renderDetail() {
    const scrollTop = detailEl.scrollTop;
    detailEl.textContent = "";
    if (view.mode === "model") renderModelDetail();
    else if (view.mode === "batch") renderBatchDetail();
    else if (view.mode === "provider") renderProviderDetail();
    else if (view.mode === "backups") renderBackupsDetail();
    else if (view.mode === "help") renderHelpDetail();
    else detailEl.append(el("div", { class: "empty", text: "从左侧选择一个模型，或点击供应商名称进入批量设置。" }));
    detailEl.scrollTop = scrollTop;
  }

  /* ================= model detail ================= */

  function modelChanges() {
    const m = view.mode === "model" ? modelByAlias.get(view.alias) : null;
    if (!m || !modelDraft || !modelBaseline) return null;
    const capsChanged = VISUAL_KEYS.some((k) => Boolean(modelDraft[k]) !== Boolean(modelBaseline[k]));
    const overridesChanged = Boolean(modelDraft.writeOverrides) !== Boolean(modelBaseline.writeOverrides);
    const rawTrim = modelDraft.contextInput.trim();
    const baseTrim = modelBaseline.contextInput.trim();
    let contextSize;
    let contextError = "";
    if (rawTrim !== baseTrim) {
      const parsed = parseContextInput(rawTrim, { allowEmpty: false });
      contextError = parsed.error;
      if (!parsed.error && parsed.value !== m.effectiveMaxContextSize) contextSize = parsed.value;
    }
    const dirty = capsChanged || overridesChanged || contextSize !== undefined || Boolean(contextError);
    const payload = {
      aliases: [view.alias],
      toggles: {
        image_in: Boolean(modelDraft.image_in),
        video_in: Boolean(modelDraft.video_in),
        audio_in: Boolean(modelDraft.audio_in),
      },
      writeOverrides: Boolean(modelDraft.writeOverrides),
    };
    if (contextSize !== undefined) payload.contextSize = contextSize;
    return { dirty, payload, contextError, capsChanged, overridesChanged, contextChanged: contextSize !== undefined };
  }

  function updateModelDirtyUi() {
    const ch = modelChanges();
    if (!ch) return;
    const saveBtn = document.getElementById("model-save-btn");
    const resetBtn = document.getElementById("model-reset-btn");
    const errEl = document.getElementById("context-error");
    if (saveBtn) saveBtn.disabled = !ch.dirty || Boolean(ch.contextError) || saving;
    if (resetBtn) resetBtn.disabled = !ch.dirty || saving;
    if (errEl) {
      if (ch.contextError) {
        errEl.textContent = ch.contextError;
        errEl.classList.remove("hidden");
      } else {
        errEl.textContent = "";
        errEl.classList.add("hidden");
      }
    }
    const parsed = parseContextInput(modelDraft.contextInput, { allowEmpty: true });
    document.querySelectorAll("#model-context-presets .preset-btn").forEach((btn) => {
      btn.classList.toggle("active", parsed.value !== null && Number(btn.dataset.preset) === parsed.value);
    });
  }

  function renderModelDetail() {
    const model = modelByAlias.get(view.alias);
    if (!model) {
      detailEl.append(el("div", { class: "empty", text: "模型已不存在，请从左侧重新选择。" }));
      return;
    }

    const badges = el("div", { class: "badges" });
    badges.append(el("span", { class: `tag ${model.isRelay ? "relay" : "official"}`, text: model.isRelay ? "中转 provider" : "官方/内置 provider" }));
    if (model.isDefault) badges.append(el("span", { class: "tag default", text: "默认模型" }));
    if (model.overridesCapabilities || model.overridesMaxContextSize !== null) badges.append(el("span", { class: "tag override", text: "已写 overrides" }));

    const head = el(
      "div",
      { class: "detail-head" },
      el("div", {}, el("h2", { text: model.alias }), badges),
      el("div", { class: "actions" }, el("button", { type: "button", class: "btn ghost", text: "刷新配置", onclick: () => refresh() })),
    );

    const info = el("dl", { class: "info-grid" });
    const addInfo = (label, value) => {
      info.append(el("dt", { text: label }), el("dd", { text: value === null || value === undefined || value === "" ? "—" : String(value) }));
    };
    addInfo("provider", model.provider);
    addInfo("上游模型 ID", model.model);
    addInfo("base_url", model.providerBaseUrl || "—");
    addInfo("主配置 capabilities", `[ ${model.capabilities.join(", ")} ]`);
    addInfo("overrides.capabilities", model.overridesCapabilities ? `[ ${model.overridesCapabilities.join(", ")} ]` : "（未设置）");
    addInfo("当前生效 capabilities", `[ ${model.effectiveCapabilities.join(", ")} ]`);
    addInfo("主配置 max_context_size", model.maxContextSize !== null ? `${model.maxContextSize} tokens` : "（未设置）");
    addInfo("overrides.max_context_size", model.overridesMaxContextSize !== null ? `${model.overridesMaxContextSize} tokens` : "（未设置）");
    addInfo("当前生效 max_context_size", model.effectiveMaxContextSize !== null ? `${model.effectiveMaxContextSize} tokens（${contextLabel(model.effectiveMaxContextSize)}）` : "（未设置）");

    const ch = modelChanges();
    const parsedCtx = parseContextInput(modelDraft.contextInput, { allowEmpty: true });

    const presetRow = el("div", { class: "preset-row", id: "model-context-presets" });
    for (const preset of CONTEXT_PRESETS) {
      presetRow.append(
        el("button", {
          type: "button",
          class: "preset-btn" + (parsedCtx.value === preset.value ? " active" : ""),
          "data-preset": preset.value,
          text: preset.label,
          title: `${preset.value} tokens`,
          onclick: () => {
            modelDraft.contextInput = String(preset.value);
            renderDetail();
          },
        }),
      );
    }

    const contextInput = el("input", {
      type: "text",
      class: "text-input",
      id: "model-context-input",
      inputmode: "numeric",
      placeholder: "自定义 tokens",
      "aria-label": "自定义上下文大小 max_context_size",
      value: modelDraft.contextInput,
      oninput: (e) => {
        modelDraft.contextInput = e.target.value;
        updateModelDirtyUi();
      },
    });
    const contextError = el("div", { class: "field-error" + (ch && ch.contextError ? "" : " hidden"), id: "context-error", text: ch ? ch.contextError : "" });

    const toggles = el("div", { class: "toggle-list" });
    for (const v of VISUAL) {
      const cb = el("input", {
        type: "checkbox",
        "aria-label": `${v.label} ${v.key}`,
        onchange: (e) => {
          modelDraft[v.key] = e.target.checked;
          renderDetail();
        },
      });
      cb.checked = Boolean(modelDraft[v.key]);
      toggles.append(
        el(
          "label",
          { class: "toggle-row" + (cb.checked ? " checked" : "") },
          el("span", { class: "key", text: v.key }),
          el("span", { class: "label", text: v.label }),
          el("span", { class: "desc", text: v.desc }),
          el("span", { class: "switch" }, cb, el("span", { class: "slider" })),
        ),
      );
    }

    const nonVisual = model.effectiveCapabilities.filter((c) => !VISUAL_KEYS.includes(c));
    const otherCaps = el("div", { class: "other-caps" });
    if (nonVisual.length) for (const c of nonVisual) otherCaps.append(el("span", { class: "cap-pill", text: c }));
    else otherCaps.append(el("span", { class: "cap-pill", text: "（没有其他能力标签）" }));

    const overrideCb = el("input", {
      type: "checkbox",
      onchange: (e) => {
        modelDraft.writeOverrides = e.target.checked;
        renderDetail();
      },
    });
    overrideCb.checked = Boolean(modelDraft.writeOverrides);
    const overrideBox = el(
      "label",
      { class: "override-box" },
      overrideCb,
      el(
        "div",
        {},
        el("div", { class: "t", text: "同步写入 overrides（可选）" }),
        el("div", {
          class: "d",
          text: "写入 [models.\"<别名>\".overrides].capabilities，防止 /provider refresh 刷新目录时把 capabilities 覆盖掉。勾选后主配置与 overrides 会写入同一份能力列表。",
        }),
      ),
    );

    const saveBtn = el("button", {
      type: "button",
      class: "btn primary",
      id: "model-save-btn",
      text: saving ? "保存中…" : "保存到这个模型",
      disabled: !ch || !ch.dirty || Boolean(ch.contextError) || saving,
      onclick: () => saveModel(),
    });
    const resetBtn = el("button", {
      type: "button",
      class: "btn ghost",
      id: "model-reset-btn",
      text: "还原",
      disabled: !ch || !ch.dirty || saving,
      onclick: () => {
        modelDraft = { ...modelBaseline };
        renderDetail();
      },
    });
    const deleteBtn = el("button", {
      type: "button",
      class: "btn danger-outline",
      text: "删除此模型",
      disabled: saving,
      onclick: () => deleteSingleModel(model.alias),
    });

    const footer = el(
      "div",
      { class: "detail-footer" },
      saveBtn,
      resetBtn,
      deleteBtn,
      el("span", { class: "reload-hint", text: "只修改当前这一个模型；保存后需 /reload 或新开会话生效。" }),
    );

    const children = [
      head,
      info,
      el("div", { class: "section-title", text: "上下文大小（max_context_size）" }),
      el("div", { class: "section-hint", text: "常见大小可一键选择，也可以在输入框里填自定义的 token 数（正整数）。" }),
      presetRow,
      el("div", { class: "context-row" }, contextInput, el("span", { class: "context-unit", text: "tokens" }), el("span", { class: "context-current", text: `当前生效：${model.effectiveMaxContextSize !== null ? model.effectiveMaxContextSize : "未设置"}` })),
      contextError,
      el("div", { class: "section-title", text: "多模态能力（手动勾选）" }),
      toggles,
      el("div", { class: "section-hint", text: `开启前请确认上游接口确实支持对应输入类型。勾选前状态：${capSummary(model)}` }),
      el("div", { class: "section-title", text: "其他能力标签（只读保留）" }),
      otherCaps,
      overrideBox,
      footer,
    ];

    appendResultBoxes(children);
    detailEl.append(el("div", { class: "card" }, ...children));
  }

  function capSummary(model) {
    const on = VISUAL.filter((v) => model.effectiveCapabilities.includes(v.key));
    if (!on.length) return "未开启多模态输入";
    return `已开启: ${on.map((v) => v.key).join(", ")}`;
  }

  function appendResultBoxes(children) {
    if (lastError) {
      children.push(el("div", { class: "result-box err" }, el("div", { class: "line", text: `操作失败：${lastError}` })));
    }
    if (!lastResult) return;
    const r = lastResult;
    if (r.kind === "model") {
      const m = r.models && r.models[0];
      const box = el("div", { class: "result-box ok" });
      if (!m || !r.changed) {
        box.append(el("div", { class: "line", text: "没有变化，未写入 config.toml。" }));
      } else {
        box.append(el("div", { class: "line", text: `已保存模型 ${m.alias}` }));
        box.append(el("div", { class: "line", text: `capabilities：[ ${m.previousCapabilities.join(", ")} ] → [ ${m.capabilities.join(", ")} ]` }));
        box.append(el("div", { class: "line", text: `max_context_size：${m.previousMaxContextSize ?? "未设置"} → ${m.maxContextSize ?? "未设置"}` }));
        box.append(el("div", { class: "line", text: m.overridesCapabilities ? `overrides.capabilities：[ ${m.overridesCapabilities.join(", ")} ]` : "未写入 overrides" }));
        if (r.backupPath) box.append(el("div", { class: "line" }, "备份：", el("code", { text: r.backupPath })));
        box.append(el("div", { class: "line", text: "请执行 /reload 或新开会话，让配置生效。" }));
      }
      children.push(box);
    } else if (r.kind === "batch") {
      const box = el("div", { class: "result-box ok" });
      if (!r.changed) {
        box.append(el("div", { class: "line", text: "所选模型无需修改，未写入 config.toml。" }));
      } else {
        box.append(el("div", { class: "line", text: `已更新 ${r.updatedAliases.length} / ${r.aliases.length} 个模型。` }));
        const changedModels = r.models.filter((m) => m.changed);
        const shown = changedModels.slice(0, 12);
        for (const m of shown) {
          box.append(el("div", { class: "line", text: `- ${m.alias} | ctx ${m.previousMaxContextSize ?? "未设置"} → ${m.maxContextSize ?? "未设置"} | caps [ ${m.capabilities.join(", ")} ]` }));
        }
        if (changedModels.length > shown.length) {
          box.append(el("div", { class: "line", text: `… 以及另外 ${changedModels.length - shown.length} 个模型。` }));
        }
        if (r.backupPath) box.append(el("div", { class: "line" }, "备份：", el("code", { text: r.backupPath })));
        box.append(el("div", { class: "line", text: "请执行 /reload 或新开会话，让配置生效。" }));
      }
      children.push(box);
    } else if (r.kind === "delete") {
      const box = el("div", { class: "result-box ok" });
      box.append(el("div", { class: "line", text: `已删除 ${r.deleted.length} 个模型（剩余 ${r.remainingModels} 个）。` }));
      const shown = r.deleted.slice(0, 12);
      for (const a of shown) box.append(el("div", { class: "line", text: `- ${a}` }));
      if (r.deleted.length > shown.length) box.append(el("div", { class: "line", text: `… 以及另外 ${r.deleted.length - shown.length} 个模型。` }));
      if (r.backupPath) box.append(el("div", { class: "line" }, "备份：", el("code", { text: r.backupPath })));
      box.append(el("div", { class: "line", text: "请执行 /reload 或新开会话，让配置生效。" }));
      children.push(box);
    } else if (r.kind === "provider") {
      const box = el("div", { class: "result-box ok" });
      if (!r.changed) {
        box.append(el("div", { class: "line", text: "没有变化，未写入 config.toml。" }));
      } else {
        const labels = { display_name: "display_name", type: "type", base_url: "base_url", api_key: "api_key（已脱敏）" };
        const p = r.provider;
        box.append(el("div", { class: "line", text: `已保存提供商 ${p.id}` }));
        box.append(el("div", { class: "line", text: `变更字段：${(r.changedFields || []).map((f) => labels[f] || f).join("、")}` }));
        box.append(el("div", { class: "line", text: `当前值：type=${p.type || "—"} · base_url=${p.baseUrl || "—"} · display_name=${p.displayName || "—"} · api_key=${p.hasApiKey ? p.apiKeyMasked : "（未设置）"}` }));
        if (r.backupPath) box.append(el("div", { class: "line" }, "备份：", el("code", { text: r.backupPath })));
        box.append(el("div", { class: "line", text: "请执行 /reload 或新开会话，让配置生效。" }));
      }
      children.push(box);
    } else if (r.kind === "restore") {
      const box = el("div", { class: "result-box ok" });
      if (!r.changed) {
        box.append(el("div", { class: "line", text: "当前 config.toml 与所选备份内容相同，无需恢复。" }));
      } else {
        box.append(el("div", { class: "line", text: `已将整份 config.toml 恢复到备份 ${r.restoredFrom} 的状态。` }));
        if (r.backupPath) box.append(el("div", { class: "line" }, "恢复前的配置已备份：", el("code", { text: r.backupPath })));
        box.append(el("div", { class: "line", text: "请执行 /reload 或新开会话，让配置生效。" }));
      }
      children.push(box);
    } else if (r.kind === "delete-backup") {
      const box = el("div", { class: "result-box ok" });
      box.append(el("div", { class: "line", text: `已删除备份文件 ${r.deleted}。` }));
      children.push(box);
    }
  }

  async function saveModel() {
    const ch = modelChanges();
    if (!ch || !ch.dirty || ch.contextError || saving) {
      if (ch && ch.contextError) {
        lastError = ch.contextError;
        renderDetail();
      }
      return;
    }
    saving = true;
    lastError = "";
    lastResult = null;
    renderDetail();
    try {
      const res = await fetch("/api/models/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": CSRF },
        body: JSON.stringify(ch.payload),
      });
      const data = await res.json().catch(() => ({ ok: false, error: "响应不是合法 JSON" }));
      if (!res.ok || !data.ok) throw new Error(data.error || `保存失败 (HTTP ${res.status})`);
      lastResult = { kind: "model", ...data.result };
      await reloadState({ resetDraft: true });
      toast("已保存，/reload 或新开会话后生效");
    } catch (err) {
      lastError = err && err.message ? err.message : String(err);
    } finally {
      saving = false;
      renderDetail();
    }
  }

  async function deleteSingleModel(alias) {
    const ok = await confirmModal({
      title: "删除模型",
      message: `确定要从 config.toml 中删除模型\n${alias}\n吗？\n\n删除前会自动备份 config.toml；删除后需要 /reload 或新开会话生效。`,
      confirmText: "确认删除",
    });
    if (!ok) return;
    saving = true;
    lastError = "";
    lastResult = null;
    renderDetail();
    try {
      const res = await fetch("/api/models/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": CSRF },
        body: JSON.stringify({ aliases: [alias] }),
      });
      const data = await res.json().catch(() => ({ ok: false, error: "响应不是合法 JSON" }));
      if (!res.ok || !data.ok) throw new Error(data.error || `删除失败 (HTTP ${res.status})`);
      selection.delete(alias);
      if (view.mode === "model" && view.alias === alias) view = { mode: "empty" };
      saving = false;
      await reloadState({ resetDraft: true });
      showBanner(`已删除模型 ${alias}，配置备份：${data.result.backupPath}`, "info");
      toast("已删除模型");
      if (view.mode === "empty") {
        const def = models.find((m) => m.isDefault) || models[0];
        if (def) selectModel(def.alias);
      }
    } catch (err) {
      saving = false;
      lastError = err && err.message ? err.message : String(err);
      renderDetail();
    }
  }

  /* ================= batch view ================= */

  function batchCandidates() {
    if (view.mode !== "batch") return [];
    return view.candidates.filter((a) => modelByAlias.has(a));
  }

  function batchTargets() {
    if (view.mode !== "batch") return [];
    return batchCandidates().filter((a) => view.targets.has(a));
  }

  function syncBatchUi() {
    const candidates = batchCandidates();
    const selected = batchTargets().length;
    const countEl = document.getElementById("batch-selected-count");
    if (countEl) countEl.textContent = String(selected);
    const applyBtn = document.getElementById("batch-apply-btn");
    const delBtn = document.getElementById("batch-delete-btn");
    if (applyBtn) applyBtn.disabled = selected === 0 || saving;
    if (delBtn) delBtn.disabled = selected === 0 || saving;
    const totalEl = document.getElementById("batch-total-count");
    if (totalEl) totalEl.textContent = String(candidates.length);
  }

  function syncBatchPresetUi() {
    const parsed = parseContextInput(batchDraft.contextInput, { allowEmpty: true });
    document.querySelectorAll("#batch-context-presets .preset-btn").forEach((btn) => {
      btn.classList.toggle("active", parsed.value !== null && Number(btn.dataset.preset) === parsed.value);
    });
    const errEl = document.getElementById("batch-context-error");
    if (errEl) {
      if (parsed.error) {
        errEl.textContent = parsed.error;
        errEl.classList.remove("hidden");
      } else {
        errEl.textContent = "";
        errEl.classList.add("hidden");
      }
    }
  }

  function renderBatchDetail() {
    const candidates = batchCandidates();
    const selectedCount = batchTargets().length;
    const provider = view.providerId ? providersById.get(view.providerId) : null;

    const head = el(
      "div",
      { class: "detail-head" },
      el(
        "div",
        {},
        el("h2", { text: view.title }),
        el("div", { class: "badges" }, el("span", { class: `tag ${provider && provider.relay ? "relay" : "official"}`, text: provider ? (provider.relay ? "中转 provider" : "官方/内置 provider") : "已选模型" })),
      ),
      el("div", { class: "actions" }, el("button", { type: "button", class: "btn ghost", text: "刷新配置", onclick: () => refresh() })),
    );

    const summary = el(
      "div",
      { class: "batch-summary" },
      el("span", {}, "候选 ", el("strong", { id: "batch-total-count", text: String(candidates.length) }), " 个模型，已选 ", el("strong", { id: "batch-selected-count", text: String(selectedCount) }), " 个"),
      el(
        "div",
        { class: "batch-actions-row" },
        el("button", {
          type: "button",
          class: "btn ghost small",
          text: "全选",
          onclick: () => {
            for (const a of batchCandidates()) view.targets.add(a);
            renderDetail();
          },
        }),
        el("button", {
          type: "button",
          class: "btn ghost small",
          text: "全不选",
          onclick: () => {
            for (const a of batchCandidates()) view.targets.delete(a);
            renderDetail();
          },
        }),
      ),
    );

    const checklist = el("div", { class: "batch-models" });
    if (!candidates.length) {
      checklist.append(el("div", { class: "list-empty", text: "没有可操作的模型" }));
    }
    for (const alias of candidates) {
      const m = modelByAlias.get(alias);
      const cb = el("input", {
        type: "checkbox",
        "aria-label": `选择 ${alias}`,
        onchange: (e) => {
          if (e.target.checked) view.targets.add(alias);
          else view.targets.delete(alias);
          syncBatchUi();
        },
      });
      cb.checked = view.targets.has(alias);
      const meta = el("span", { class: "batch-model-meta" });
      for (const v of VISUAL) {
        const on = m.effectiveCapabilities.includes(v.key);
        meta.append(el("span", { class: `mini-cap${on ? " on" : ""}`, text: `${v.label.slice(0, 2)} ${on ? "开" : "关"}` }));
      }
      meta.append(el("span", { class: "ctx-chip", text: `ctx ${contextLabel(m.effectiveMaxContextSize)}` }));
      if (m.isDefault) meta.append(el("span", { class: "tag default", text: "默认" }));
      checklist.append(
        el(
          "label",
          { class: "batch-model-row" },
          cb,
          el("span", { class: "batch-model-main" }, el("span", { class: "batch-model-alias", text: alias }), meta),
        ),
      );
    }

    const parsedCtx = parseContextInput(batchDraft.contextInput, { allowEmpty: true });
    const presetRow = el("div", { class: "preset-row", id: "batch-context-presets" });
    for (const preset of CONTEXT_PRESETS) {
      presetRow.append(
        el("button", {
          type: "button",
          class: "preset-btn" + (parsedCtx.value === preset.value ? " active" : ""),
          "data-preset": preset.value,
          text: preset.label,
          title: `${preset.value} tokens`,
          onclick: () => {
            batchDraft.contextInput = String(preset.value);
            const input = document.getElementById("batch-context-input");
            if (input) input.value = batchDraft.contextInput;
            syncBatchPresetUi();
          },
        }),
      );
    }

    const contextInput = el("input", {
      type: "text",
      class: "text-input",
      id: "batch-context-input",
      inputmode: "numeric",
      placeholder: "留空 = 不修改",
      "aria-label": "批量自定义上下文大小",
      value: batchDraft.contextInput,
      oninput: (e) => {
        batchDraft.contextInput = e.target.value;
        syncBatchPresetUi();
      },
    });
    const contextError = el("div", { class: "field-error" + (parsedCtx.error ? "" : " hidden"), id: "batch-context-error", text: parsedCtx.error });

    const capList = el("div", { class: "batch-cap-list" });
    for (const v of VISUAL) {
      const select = el("select", {
        "aria-label": `${v.label} 批量设置`,
        onchange: (e) => {
          batchDraft.capState[v.key] = e.target.value;
        },
      });
      for (const [val, label] of [["keep", "不修改"], ["on", "开启"], ["off", "关闭"]]) {
        select.append(el("option", { value: val, text: label }));
      }
      select.value = batchDraft.capState[v.key];
      capList.append(
        el(
          "label",
          { class: "batch-cap-row" },
          el("span", { class: "key", text: v.key }),
          el("span", { class: "label", text: v.label }),
          select,
        ),
      );
    }

    const overrideCb = el("input", {
      type: "checkbox",
      onchange: (e) => {
        batchDraft.writeOverrides = e.target.checked;
      },
    });
    overrideCb.checked = Boolean(batchDraft.writeOverrides);
    const overrideBox = el(
      "label",
      { class: "override-box" },
      overrideCb,
      el(
        "div",
        {},
        el("div", { class: "t", text: "同步写入 overrides（可选）" }),
        el("div", {
          class: "d",
          text: "把所选模型生效的 capabilities 同时写入各自的 [models.\"<别名>\".overrides]，防止 /provider refresh 覆盖。只对勾选的模型生效。",
        }),
      ),
    );

    const applyBtn = el("button", {
      type: "button",
      class: "btn primary",
      id: "batch-apply-btn",
      text: saving ? "处理中…" : "应用到所选模型",
      disabled: selectedCount === 0 || saving,
      onclick: () => applyBatch(),
    });
    const deleteBtn = el("button", {
      type: "button",
      class: "btn danger-outline",
      id: "batch-delete-btn",
      text: "删除所选模型",
      disabled: selectedCount === 0 || saving,
      onclick: () => deleteBatch(),
    });
    const footer = el(
      "div",
      { class: "detail-footer" },
      applyBtn,
      deleteBtn,
      el("span", { class: "reload-hint", text: "只处理勾选的模型；写入前自动备份，保存后需 /reload 或新开会话生效。" }),
    );

    const children = [
      head,
      summary,
      el("div", { class: "section-title", text: "选择要批量操作的模型" }),
      checklist,
      el("div", { class: "section-title", text: "批量修改上下文大小（max_context_size）" }),
      el("div", { class: "section-hint", text: "选择常见预设或输入自定义 token 数（正整数）；留空表示不修改上下文大小。" }),
      presetRow,
      el("div", { class: "context-row" }, contextInput, el("span", { class: "context-unit", text: "tokens" })),
      contextError,
      el("div", { class: "section-title", text: "批量修改多模态能力" }),
      capList,
      overrideBox,
      footer,
    ];
    appendResultBoxes(children);
    detailEl.append(el("div", { class: "card" }, ...children));
  }

  async function applyBatch() {
    const aliases = batchTargets();
    if (!aliases.length) {
      lastError = "请至少勾选一个模型";
      renderDetail();
      return;
    }
    const ctx = parseContextInput(batchDraft.contextInput, { allowEmpty: true });
    if (ctx.error) {
      lastError = ctx.error;
      renderDetail();
      return;
    }
    const toggles = {};
    for (const k of VISUAL_KEYS) {
      const s = batchDraft.capState[k];
      if (s === "on") toggles[k] = true;
      else if (s === "off") toggles[k] = false;
    }
    const writeOverrides = Boolean(batchDraft.writeOverrides);
    if (ctx.value === null && !Object.keys(toggles).length && !writeOverrides) {
      lastError = "请至少设置一项要修改的内容（上下文大小、能力或 overrides）";
      renderDetail();
      return;
    }
    saving = true;
    lastError = "";
    lastResult = null;
    renderDetail();
    try {
      const payload = { aliases, toggles, writeOverrides };
      if (ctx.value !== null) payload.contextSize = ctx.value;
      const res = await fetch("/api/models/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": CSRF },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({ ok: false, error: "响应不是合法 JSON" }));
      if (!res.ok || !data.ok) throw new Error(data.error || `批量保存失败 (HTTP ${res.status})`);
      lastResult = { kind: "batch", ...data.result };
      await reloadState({ resetDraft: true });
      toast(data.result.changed ? `已更新 ${data.result.updatedAliases.length} 个模型` : "没有模型发生变化");
    } catch (err) {
      lastError = err && err.message ? err.message : String(err);
    } finally {
      saving = false;
      renderDetail();
    }
  }

  async function deleteBatch() {
    const aliases = batchTargets();
    if (!aliases.length) {
      lastError = "请至少勾选一个模型";
      renderDetail();
      return;
    }
    const preview = aliases.slice(0, 12).join("\n") + (aliases.length > 12 ? `\n… 以及另外 ${aliases.length - 12} 个` : "");
    const ok = await confirmModal({
      title: `删除 ${aliases.length} 个模型`,
      message: `确定要从 config.toml 中删除以下模型吗？\n${preview}\n\n删除前会自动备份 config.toml；默认模型不能删除。删除后需要 /reload 或新开会话生效。`,
      confirmText: "确认删除",
    });
    if (!ok) return;
    saving = true;
    lastError = "";
    lastResult = null;
    renderDetail();
    try {
      const res = await fetch("/api/models/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": CSRF },
        body: JSON.stringify({ aliases }),
      });
      const data = await res.json().catch(() => ({ ok: false, error: "响应不是合法 JSON" }));
      if (!res.ok || !data.ok) throw new Error(data.error || `删除失败 (HTTP ${res.status})`);
      const deleted = new Set(data.result.deleted);
      for (const a of deleted) {
        selection.delete(a);
        view.targets.delete(a);
      }
      if (view.mode === "batch") view.candidates = view.candidates.filter((a) => !deleted.has(a));
      lastResult = { kind: "delete", ...data.result };
      await reloadState({ resetDraft: false });
      toast(`已删除 ${data.result.deleted.length} 个模型`);
    } catch (err) {
      lastError = err && err.message ? err.message : String(err);
    } finally {
      saving = false;
      renderDetail();
    }
  }

  /* ================= provider detail ================= */

  function providerChanges() {
    const p = view.mode === "provider" ? providersById.get(view.providerId) : null;
    if (!p || !providerDraft || !providerBaseline) return null;
    const patch = { provider: view.providerId };
    const fields = {};
    if (providerDraft.displayName.trim() !== (providerBaseline.displayName || "")) {
      patch.displayName = providerDraft.displayName.trim();
      fields.displayName = true;
    }
    if (providerDraft.type.trim() !== (providerBaseline.type || "")) {
      patch.type = providerDraft.type.trim();
      fields.type = true;
    }
    if (providerDraft.baseUrl.trim() !== (providerBaseline.baseUrl || "")) {
      patch.baseUrl = providerDraft.baseUrl.trim();
      fields.baseUrl = true;
    }
    if (providerDraft.apiKey.trim() !== "") {
      patch.apiKey = providerDraft.apiKey.trim();
      fields.apiKey = true;
    }
    return { dirty: Object.keys(fields).length > 0, patch, fields };
  }

  function providerValidation() {
    const ch = providerChanges();
    if (!ch) return { error: "" };
    if (ch.fields.type && !providerDraft.type.trim()) return { error: "type 不能为空" };
    if (ch.fields.baseUrl) {
      const u = providerDraft.baseUrl.trim();
      if (!u) return { error: "base_url 不能为空" };
      if (!/^https?:\/\//i.test(u)) return { error: "base_url 需以 http:// 或 https:// 开头" };
    }
    return { error: "" };
  }

  function updateProviderUi() {
    const ch = providerChanges();
    if (!ch) return;
    const validation = providerValidation();
    const saveBtn = document.getElementById("provider-save-btn");
    const resetBtn = document.getElementById("provider-reset-btn");
    const errEl = document.getElementById("provider-error");
    if (saveBtn) saveBtn.disabled = !ch.dirty || Boolean(validation.error) || saving;
    if (resetBtn) resetBtn.disabled = !ch.dirty || saving;
    if (errEl) {
      if (validation.error) {
        errEl.textContent = validation.error;
        errEl.classList.remove("hidden");
      } else {
        errEl.textContent = "";
        errEl.classList.add("hidden");
      }
    }
  }

  function renderProviderDetail() {
    const p = providersById.get(view.providerId);
    if (!p) {
      detailEl.append(el("div", { class: "empty", text: "该 provider 已不存在，请从左侧重新选择。" }));
      return;
    }
    const ch = providerChanges();
    const validation = providerValidation();

    const badges = el("div", { class: "badges" });
    badges.append(el("span", { class: `tag ${p.relay ? "relay" : "official"}`, text: p.relay ? "中转 provider" : "官方/内置 provider" }));
    badges.append(el("span", { class: "tag count", text: `${p.modelCount} 个模型` }));

    const head = el(
      "div",
      { class: "detail-head" },
      el("div", {}, el("h2", { text: `提供商：${p.id}` }), badges),
      el("div", { class: "actions" }, el("button", { type: "button", class: "btn ghost", text: "刷新配置", onclick: () => refresh() })),
    );

    const info = el("dl", { class: "info-grid" });
    const addInfo = (label, value) => info.append(el("dt", { text: label }), el("dd", { text: value === null || value === undefined || value === "" ? "—" : String(value) }));
    addInfo("provider id", p.id);
    addInfo("api_key（脱敏）", p.hasApiKey ? p.apiKeyMasked : "（未设置）");
    if (p.apiKeyEnv) addInfo("api_key_env", p.apiKeyEnv);
    addInfo("模型数量", p.modelCount);

    const form = el("div", { class: "form-grid" });

    const displayInput = el("input", {
      type: "text",
      class: "text-input",
      "aria-label": "display_name",
      value: providerDraft.displayName,
      oninput: (e) => {
        providerDraft.displayName = e.target.value;
        updateProviderUi();
      },
    });
    form.append(el("label", { text: "display_name" }), displayInput);

    const typeSelect = el("select", {
      "aria-label": "type",
      onchange: (e) => {
        providerDraft.type = e.target.value;
        updateProviderUi();
      },
    });
    const typeOptions = PROVIDER_TYPES.slice();
    if (providerDraft.type && !typeOptions.includes(providerDraft.type)) typeOptions.push(providerDraft.type);
    for (const t of typeOptions) typeSelect.append(el("option", { value: t, text: t }));
    typeSelect.value = providerDraft.type;
    form.append(el("label", { text: "type" }), typeSelect);

    const urlInput = el("input", {
      type: "text",
      class: "text-input",
      "aria-label": "base_url",
      placeholder: "https://example.com/v1",
      value: providerDraft.baseUrl,
      oninput: (e) => {
        providerDraft.baseUrl = e.target.value;
        updateProviderUi();
      },
    });
    form.append(el("label", { text: "base_url" }), urlInput);

    const keyInput = el("input", {
      type: "text",
      class: "text-input",
      "aria-label": "api_key",
      autocomplete: "off",
      placeholder: p.hasApiKey ? `留空 = 不修改（当前：${p.apiKeyMasked}）` : "留空 = 不修改（当前未设置）",
      value: providerDraft.apiKey,
      oninput: (e) => {
        providerDraft.apiKey = e.target.value;
        updateProviderUi();
      },
    });
    form.append(el("label", { text: "api_key" }), keyInput);

    const errorEl = el("div", { class: "field-error" + (validation.error ? "" : " hidden"), id: "provider-error", text: validation.error });

    const saveBtn = el("button", {
      type: "button",
      class: "btn primary",
      id: "provider-save-btn",
      text: saving ? "保存中…" : "保存提供商设置",
      disabled: !ch || !ch.dirty || Boolean(validation.error) || saving,
      onclick: () => saveProvider(),
    });
    const resetBtn = el("button", {
      type: "button",
      class: "btn ghost",
      id: "provider-reset-btn",
      text: "还原",
      disabled: !ch || !ch.dirty || saving,
      onclick: () => {
        providerDraft = {
          displayName: providerBaseline.displayName,
          type: providerBaseline.type,
          baseUrl: providerBaseline.baseUrl,
          apiKey: "",
        };
        renderDetail();
      },
    });
    const footer = el("div", { class: "detail-footer" }, saveBtn, resetBtn, el("span", { class: "reload-hint", text: "只修改该 provider 的字段；api_key 留空表示不修改，保存后需 /reload 或新开会话生效。" }));

    const children = [
      head,
      info,
      el("div", { class: "section-title", text: "编辑 provider 字段" }),
      el("div", { class: "section-hint", text: "对应 config.toml 中 [providers.<id>] 的 display_name / type / base_url / api_key；完整 api_key 不会回传到页面。" }),
      form,
      errorEl,
      footer,
    ];
    appendResultBoxes(children);
    detailEl.append(el("div", { class: "card" }, ...children));
  }

  async function saveProvider() {
    const ch = providerChanges();
    const validation = providerValidation();
    if (!ch || !ch.dirty || validation.error || saving) {
      if (validation.error) {
        lastError = validation.error;
        renderDetail();
      }
      return;
    }
    saving = true;
    lastError = "";
    lastResult = null;
    renderDetail();
    try {
      const res = await fetch("/api/providers/update", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": CSRF },
        body: JSON.stringify(ch.patch),
      });
      const data = await res.json().catch(() => ({ ok: false, error: "响应不是合法 JSON" }));
      if (!res.ok || !data.ok) throw new Error(data.error || `保存失败 (HTTP ${res.status})`);
      lastResult = { kind: "provider", ...data.result };
      await reloadState({ resetDraft: true });
      toast("提供商设置已保存，/reload 或新开会话后生效");
    } catch (err) {
      lastError = err && err.message ? err.message : String(err);
    } finally {
      saving = false;
      renderDetail();
    }
  }

  /* ================= backups view ================= */

  async function fetchBackups() {
    const res = await fetch("/api/backups", { cache: "no-store" });
    const data = await res.json().catch(() => ({ ok: false, error: "响应不是合法 JSON" }));
    if (!res.ok || !data.ok) throw new Error(data.error || `读取备份列表失败 (HTTP ${res.status})`);
    return data;
  }

  async function enterBackupsView() {
    view = { mode: "backups" };
    backupsData = null;
    keepDraft = null;
    lastResult = null;
    lastError = "";
    renderList();
    detailEl.scrollTop = 0;
    renderDetail();
    try {
      backupsData = await fetchBackups();
      keepDraft = String(backupsData.keep);
    } catch (err) {
      lastError = err && err.message ? err.message : String(err);
    }
    renderDetail();
  }

  async function refreshBackups() {
    backupsData = await fetchBackups();
    keepDraft = String(backupsData.keep);
    renderDetail();
  }

  async function saveKeepSetting() {
    const n = Number(String(keepDraft ?? "").trim());
    if (!Number.isInteger(n) || n < 1 || n > 500) {
      lastError = "备份保留数量必须是 1 ~ 500 之间的整数";
      renderDetail();
      return;
    }
    try {
      lastError = "";
      const res = await fetch("/api/backups/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": CSRF },
        body: JSON.stringify({ keep: n }),
      });
      const data = await res.json().catch(() => ({ ok: false, error: "响应不是合法 JSON" }));
      if (!res.ok || !data.ok) throw new Error(data.error || `保存失败 (HTTP ${res.status})`);
      backupsData = { backupDir: data.backupDir, keep: data.keep, autoOpen: data.autoOpen, backups: data.backups };
      keepDraft = String(data.keep);
      renderDetail();
      toast(`已设置为只保留最近 ${data.keep} 份备份`);
    } catch (err) {
      lastError = err && err.message ? err.message : String(err);
      renderDetail();
    }
  }

  async function saveAutoOpen(checked) {
    try {
      lastError = "";
      const res = await fetch("/api/backups/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": CSRF },
        body: JSON.stringify({ autoOpen: Boolean(checked) }),
      });
      const data = await res.json().catch(() => ({ ok: false, error: "响应不是合法 JSON" }));
      if (!res.ok || !data.ok) throw new Error(data.error || `保存失败 (HTTP ${res.status})`);
      backupsData = { backupDir: data.backupDir, keep: data.keep, autoOpen: data.autoOpen, backups: data.backups };
      if (keepDraft === null || keepDraft === undefined) keepDraft = String(data.keep);
      renderDetail();
      toast(checked ? "已开启：启动时自动打开配置页面" : "已关闭：启动时不再自动打开页面");
    } catch (err) {
      lastError = err && err.message ? err.message : String(err);
      renderDetail();
    }
  }

  function formatTime(ms) {
    try {
      return new Date(ms).toLocaleString();
    } catch {
      return String(ms);
    }
  }

  function renderBackupsDetail() {
    const head = el(
      "div",
      { class: "detail-head" },
      el("div", {}, el("h2", { text: "备份与恢复" }), el("div", { class: "badges" }, el("span", { class: "tag official", text: "整份 config.toml 回滚" }))),
      el("div", { class: "actions" }, el("button", { type: "button", class: "btn ghost", text: "刷新", onclick: () => refresh() })),
    );

    const hint = el("div", {
      class: "section-hint",
      text: "每次单模型保存、批量修改、删除模型、修改提供商、恢复备份之前，都会自动备份当时的 config.toml。恢复会把整份 config.toml 回滚到所选备份的状态，并且恢复前会先把当前配置再备份一份（pre-restore），所以恢复本身也可以撤回。",
    });

    const keepInput = el("input", {
      type: "number",
      class: "text-input keep-input",
      id: "backup-keep-input",
      min: "1",
      max: "500",
      "aria-label": "保留最近 N 份备份",
      value: keepDraft ?? (backupsData ? String(backupsData.keep) : "20"),
      oninput: (e) => {
        keepDraft = e.target.value;
      },
      onkeydown: (e) => {
        if (e.key === "Enter") saveKeepSetting();
      },
    });
    const keepRow = el(
      "div",
      { class: "keep-row" },
      el("span", { text: "只保留最近" }),
      keepInput,
      el("span", { text: "份备份" }),
      el("button", { type: "button", class: "btn ghost small", text: "保存保留策略", onclick: () => saveKeepSetting() }),
      el("span", { class: "context-current", text: backupsData ? `当前生效：${backupsData.keep} 份；超出时自动删除最旧的备份` : "" }),
    );

    const autoOpenCb = el("input", {
      type: "checkbox",
      id: "auto-open-cb",
      onchange: (e) => saveAutoOpen(e.target.checked),
    });
    autoOpenCb.checked = backupsData ? Boolean(backupsData.autoOpen) : false;
    const autoOpenRow = el(
      "label",
      { class: "keep-row", style: "cursor:pointer" },
      autoOpenCb,
      el(
        "span",
        {},
        el("strong", { text: "启动时自动打开配置页面" }),
        "：默认关闭。勾选后，Kimi Code 启动或新会话首次拉起插件服务时会自动用默认浏览器打开本页面（30 分钟内重复启动不会重复弹窗；环境变量 RELAY_VISION_AUTO_OPEN=0 可强制关闭）。",
      ),
    );

    const children = [head, hint, keepRow, autoOpenRow];
    if (backupsData && backupsData.backupDir) {
      children.push(el("div", { class: "section-hint" }, "备份目录：", el("code", { text: backupsData.backupDir })));
    }

    const list = el("div", { class: "backup-list" });
    if (!backupsData) {
      if (!lastError && !lastResult) list.append(el("div", { class: "list-empty", text: "正在读取备份列表…" }));
    } else if (!backupsData.backups.length) {
      list.append(el("div", { class: "list-empty", text: "还没有任何备份。在保存、批量修改或删除模型后会自动生成备份。" }));
    } else {
      for (const b of backupsData.backups) {
        const reasonLabel = REASON_LABELS[b.reason] || b.reason;
        const top = el(
          "div",
          { class: "backup-top" },
          el("span", { class: `tag reason ${b.reason}`, text: reasonLabel }),
          el("span", { class: "backup-name", text: b.name }),
        );
        const metaBits = [];
        metaBits.push(`时间 ${formatTime(b.mtimeMs)}`);
        metaBits.push(`模型 ${b.modelCount === null ? "?" : b.modelCount} 个`);
        if (b.defaultModel) metaBits.push(`默认模型 ${b.defaultModel}`);
        metaBits.push(`${(b.size / 1024).toFixed(1)} KB`);
        if (!b.valid) metaBits.push("内容可能无效");
        const row = el(
          "div",
          { class: "backup-row" },
          el("div", { class: "backup-main" }, top, el("div", { class: "backup-meta", text: metaBits.join(" · ") })),
          el(
            "div",
            { class: "backup-actions" },
            el("button", { type: "button", class: "btn primary small", text: "恢复", disabled: saving || !b.valid, onclick: () => restoreBackupByName(b.name) }),
            el("button", { type: "button", class: "btn danger-outline small", text: "删除", disabled: saving, onclick: () => deleteBackupByName(b.name) }),
          ),
        );
        list.append(row);
      }
    }
    children.push(el("div", { class: "section-title", text: "备份列表（新的在前）" }), list);
    appendResultBoxes(children);

    detailEl.append(el("div", { class: "card" }, ...children));
  }

  async function restoreBackupByName(name) {
    const ok = await confirmModal({
      title: "恢复备份",
      message: `确定把整份 config.toml 回滚到备份\n${name}\n的状态吗？\n\n恢复前会先把当前配置自动备份一份（pre-restore）；恢复后需要 /reload 或新开会话生效。`,
      confirmText: "确认恢复",
    });
    if (!ok) return;
    saving = true;
    lastError = "";
    lastResult = null;
    renderDetail();
    try {
      const res = await fetch("/api/backups/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": CSRF },
        body: JSON.stringify({ name }),
      });
      const data = await res.json().catch(() => ({ ok: false, error: "响应不是合法 JSON" }));
      if (!res.ok || !data.ok) throw new Error(data.error || `恢复失败 (HTTP ${res.status})`);
      lastResult = { kind: "restore", ...data.result };
      await reloadState({ resetDraft: true });
      await refreshBackups();
      toast("已恢复备份，/reload 或新开会话后生效");
    } catch (err) {
      lastError = err && err.message ? err.message : String(err);
    } finally {
      saving = false;
      renderDetail();
    }
  }

  async function deleteBackupByName(name) {
    const ok = await confirmModal({
      title: "删除备份",
      message: `确定删除备份文件\n${name}\n吗？\n\n删除后该备份无法再恢复。`,
      confirmText: "确认删除",
    });
    if (!ok) return;
    saving = true;
    lastError = "";
    lastResult = null;
    renderDetail();
    try {
      const res = await fetch("/api/backups/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": CSRF },
        body: JSON.stringify({ name }),
      });
      const data = await res.json().catch(() => ({ ok: false, error: "响应不是合法 JSON" }));
      if (!res.ok || !data.ok) throw new Error(data.error || `删除失败 (HTTP ${res.status})`);
      lastResult = { kind: "delete-backup", ...data.result };
      await refreshBackups();
      toast("已删除备份");
    } catch (err) {
      lastError = err && err.message ? err.message : String(err);
    } finally {
      saving = false;
      renderDetail();
    }
  }

  /* ================= help view ================= */

  function copyToClipboard(text) {
    const done = () => toast(`已复制：${text.length > 40 ? `${text.slice(0, 40)}…` : text}`);
    const fallback = () => {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.append(ta);
        ta.select();
        const ok = document.execCommand("copy");
        ta.remove();
        if (ok) done();
        else toast("复制失败，请手动选择文本复制");
      } catch {
        toast("复制失败，请手动选择文本复制");
      }
    };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done).catch(fallback);
        return;
      }
    } catch {}
    fallback();
  }

  function cmdRow(cmd, desc) {
    return el(
      "div",
      { class: "cmd-row" },
      el("code", { class: "cmd-code", text: cmd }),
      el("button", { type: "button", class: "btn ghost small", text: "复制", title: "复制到剪贴板", onclick: () => copyToClipboard(cmd) }),
      desc ? el("div", { class: "cmd-desc", text: desc }) : null,
    );
  }

  function helpSection(title, hint, rows) {
    return el(
      "div",
      { class: "help-section" },
      el("h3", { text: title }),
      hint ? el("div", { class: "section-hint", text: hint }) : null,
      el("div", { class: "cmd-list" }, ...rows),
    );
  }

  function renderHelpDetail() {
    const currentUrl = `${location.origin}/`;
    const configPath = (state && state.configPath) || "~/.kimi-code/config.toml";
    const backupsDir = (backupsData && backupsData.backupDir) || "~/.kimi-code/backups/";
    const version = (state && state.version) || "";
    const port = (state && state.port) || location.port || "";

    const head = el(
      "div",
      { class: "detail-head" },
      el(
        "div",
        {},
        el("h2", { text: "启动与打开说明" }),
        el("div", { class: "badges" }, el("span", { class: "tag official", text: "使用说明" }), version ? el("span", { class: "tag default", text: `v${version} · 端口 ${port}` }) : null),
      ),
      el("div", { class: "actions" }, el("button", { type: "button", class: "btn ghost", text: "备份与恢复", onclick: () => enterBackupsView() })),
    );

    const tip = el("div", {
      class: "tip-card",
      text: "插件安装并 /reload 或新开会话后，插件服务会随 Kimi Code 启动并提供本页面；默认不会自动弹出浏览器（如需启动时自动打开，可在「备份与恢复」里勾选“启动时自动打开配置页面”）。日常可以收藏本页地址、双击桌面快捷方式「Kimi Code中转模型配置」，或在 Kimi Code 里输入 /relay-vision:ui。保存、删除、恢复等修改后需要 /reload 或新开会话才会在 Kimi Code 里生效。",
    });

    const openSection = helpSection("一、打开配置页面（任选一种）", "页面只监听 127.0.0.1，仅本机可访问。", [
      cmdRow("/relay-vision:ui", "在 Kimi Code 对话框输入该斜杠命令：自动用默认浏览器打开本页面，并在对话里返回当前地址。"),
      cmdRow("打开中转模型多模态与上下文配置页面", "直接对 Kimi Code 里的 AI 说这句话，也会调用 open_config_ui 弹出页面。"),
      cmdRow("Kimi Code中转模型配置", "双击桌面上的快捷方式（或插件目录的 open-ui.cmd）：自动探测当前运行中的 relay-vision 实例并打开浏览器。"),
      cmdRow("node scripts/open-ui.mjs --print", "在插件目录执行：只打印当前实际地址（如 http://127.0.0.1:17321/），不打开浏览器。"),
      cmdRow(currentUrl, "当前页面地址，可收藏。默认端口 17321；同版本实例自动复用，旧版本会被接管；被其他程序占用时自动顺延 17322~17341，全被占用则用系统临时端口。"),
      cmdRow("~/.kimi-code/relay-vision-port", "端口记录文件（JSON）：包含 port / url / pid / version / reused，随时可查看当前服务地址。"),
    ]);

    const autoOpenSection = helpSection("二、自动打开开关（可选，默认关闭）", "默认不会自动弹窗（包括启动、新会话、恢复/归档会话）。需要的话可在「备份与恢复」里勾选“启动时自动打开配置页面”，或修改设置文件。", [
      cmdRow("~/.kimi-code/relay-vision-settings.json", '设置文件：{"backupKeep": 20, "autoOpen": false}；autoOpen 默认 false（关闭），可在页面「备份与恢复」里勾选开启（开启后 30 分钟内重复启动不会重复弹窗）。'),
      cmdRow("RELAY_VISION_AUTO_OPEN=0", "环境变量：设置为 0 可强制关闭自动打开（即使设置里 autoOpen 为 true）。"),
    ]);

    const installSection = helpSection("三、安装与更新", "在 Kimi Code 里执行；安装或更新后需要 /reload 或新开会话生效。", [
      cmdRow("/plugins install E:\\测试\\atomdns\\relay-vision", "从本地目录安装或更新插件（重新复制到 managed 目录）。"),
      cmdRow("/plugins install https://github.com/xiaoqwwewq/relay-vision", "从 GitHub 安装或更新；分享给别人时让对方执行这一条即可（需要本机有 Node.js 18+）。"),
      cmdRow("/reload", "重新加载插件与配置；保存/删除/恢复配置后也需要执行，或新开会话。"),
      cmdRow("/plugins mcp enable relay-vision relay-vision", "手动启用插件的 MCP 服务（一般默认已启用，找不到 open_config_ui 工具时检查）。"),
    ]);

    const manageSection = helpSection("四、插件管理", "", [
      cmdRow("/plugins info relay-vision", "查看插件详情与诊断信息。"),
      cmdRow("/plugins", "打开插件管理器（Installed / Official / Curated / Custom）。"),
      cmdRow("/plugins disable relay-vision", "暂时停用插件（停止 MCP 服务与页面）。"),
      cmdRow("/plugins remove relay-vision", "卸载插件。"),
    ]);

    const files = el("dl", { class: "info-grid" });
    const addInfo = (label, value) => files.append(el("dt", { text: label }), el("dd", { text: value }));
    addInfo("config.toml", configPath);
    addInfo("备份目录", backupsDir);
    addInfo("设置文件", "~/.kimi-code/relay-vision-settings.json（backupKeep / autoOpen）");
    addInfo("端口记录", "~/.kimi-code/relay-vision-port");
    addInfo("桌面快捷方式", `Kimi Code中转模型配置 → 插件目录 open-ui.cmd`);
    addInfo("GitHub 仓库", "https://github.com/xiaoqwwewq/relay-vision");

    const filesSection = el("div", { class: "help-section" }, el("h3", { text: "五、本地文件位置" }), files);

    const children = [head, tip, openSection, autoOpenSection, installSection, manageSection, filesSection];
    detailEl.append(el("div", { class: "card" }, ...children));
  }

  function enterHelpView() {
    view = { mode: "help" };
    lastResult = null;
    lastError = "";
    renderList();
    detailEl.scrollTop = 0;
    renderDetail();
  }

  /* ================= reload / refresh / init ================= */

  async function reloadState({ resetDraft = true } = {}) {
    const data = await fetchState();
    applyState(data);
    for (const a of [...selection]) if (!modelByAlias.has(a)) selection.delete(a);
    updateSelectionBar();

    if (view.mode === "model") {
      const m = modelByAlias.get(view.alias);
      if (m) {
        if (resetDraft) {
          modelDraft = initialModelDraft(m);
          modelBaseline = { ...modelDraft };
        }
      } else {
        view = { mode: "empty" };
        modelDraft = null;
        modelBaseline = null;
      }
    } else if (view.mode === "batch") {
      view.candidates = view.candidates.filter((a) => modelByAlias.has(a));
      for (const a of [...view.targets]) if (!modelByAlias.has(a)) view.targets.delete(a);
      if (resetDraft) {
        batchDraft = { contextInput: "", capState: { image_in: "keep", video_in: "keep", audio_in: "keep" }, writeOverrides: false };
      }
    } else if (view.mode === "provider") {
      const p = providersById.get(view.providerId);
      if (p) {
        if (resetDraft) {
          providerDraft = initialProviderDraft(p);
          providerBaseline = initialProviderBaseline(providerDraft);
        }
      } else {
        view = { mode: "empty" };
        providerDraft = null;
        providerBaseline = null;
      }
    }
    renderList();
    renderDetail();
  }

  async function refresh() {
    try {
      showBanner("");
      lastResult = null;
      lastError = "";
      await reloadState({ resetDraft: true });
      if (view.mode === "backups") await refreshBackups();
      toast("已重新读取 config.toml");
    } catch (err) {
      showBanner(err.message || String(err));
    }
  }

  searchEl.addEventListener("input", renderList);
  relayOnlyEl.addEventListener("change", renderList);
  $("#refresh-btn").addEventListener("click", refresh);
  $("#backups-btn").addEventListener("click", enterBackupsView);
  $("#help-btn").addEventListener("click", enterHelpView);
  $("#batch-btn").addEventListener("click", openSelectionBatch);
  $("#clear-selection-btn").addEventListener("click", () => {
    selection.clear();
    renderList();
    updateSelectionBar();
  });

  (async function init() {
    try {
      const data = await fetchState();
      applyState(data);
      updateSelectionBar();
      const def = models.find((m) => m.isDefault) || models[0];
      if (def) selectModel(def.alias);
      else {
        renderList();
        renderDetail();
      }
    } catch (err) {
      showBanner(`加载配置失败：${err.message || err}`);
      detailEl.textContent = "";
      detailEl.append(el("div", { class: "empty", text: "无法读取 config.toml，请检查插件服务日志或配置路径。" }));
    }
  })();
})();

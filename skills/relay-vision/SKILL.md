---
name: relay-vision
description: |
  Help the user configure custom relay providers and models in Kimi Code's config.toml: enable/disable multimodal capabilities (image_in, video_in, audio_in), change max_context_size, edit provider fields (display_name, type, base_url, api_key), batch-update several models, delete models, and list/restore/delete config.toml backups. Use when the user asks why pasted images are replaced by an "[image omitted ...]" placeholder, asks to change context size, edit a relay provider, delete a model, or recover from a bad config change using backups. Only ever change exactly what the user asks for; never batch-edit, delete, restore or remove backups on your own.
---

# Relay model vision, context & backup config

Kimi Code sends images to a model only when the model's `capabilities` in `~/.kimi-code/config.toml` (or `$KIMI_CODE_HOME/config.toml`) include `image_in`, and limits context with `max_context_size`. Custom relay providers live under `[providers.<id>]` (`type`, `base_url`, `display_name`, `api_key`) and their models under `[models.<alias>]` with `provider = "<id>"`.

## Tools provided by this plugin's MCP server (`relay-vision`)

| Tool | Arguments | Effect |
| --- | --- | --- |
| `open_config_ui` | none | Starts the local web panel, opens it in the system default browser, and returns its URL (`http://127.0.0.1:17321/` by default) |
| `list_models` | none | Lists providers and models with their current `max_context_size` and capabilities |
| `batch_update_models` | `aliases` (array of exact model aliases), optional `context_size` (integer tokens), optional `image_in` / `video_in` / `audio_in` booleans, optional `write_overrides` boolean | Updates context size and/or capabilities of exactly those models in one write |
| `set_model_capabilities` | `alias`, optional `image_in` / `video_in` / `audio_in`, optional `write_overrides` | Updates capabilities of one model only |
| `delete_models` | `aliases` (array of exact model aliases) | Removes those models (and their overrides sections); the default model cannot be deleted |
| `update_provider` | `provider` (provider id), optional `display_name`, `type`, `base_url`, `api_key` (blank = keep) | Edits fields of that provider only |
| `list_backups` | none | Lists config.toml backups (time, reason, model count, size) and the retention setting |
| `restore_backup` | `name` (backup file name from `list_backups`) | Rolls the ENTIRE config.toml back to that backup; the current config is backed up as `pre-restore` first |
| `delete_backup` | `name` | Permanently deletes one backup file |

Common context presets: 4096 (4K), 8192 (8K), 16384 (16K), 32768 (32K), 65536 (64K), 131072 (128K), 200000 (200K), 256000 (256K), 524288 (512K), 1000000 (1M). Any positive integer up to 1,000,000,000 is accepted.

Backups live in `~/.kimi-code/backups/` as `config.toml.<stamp>.<reason>.bak` with reason in `model-save`, `batch-update`, `delete`, `provider-edit`, `pre-restore` (older `config.toml.<stamp>.bak` files are shown as "legacy"). Only the most recent N backups are kept (default 20, configurable 1–500 in the page / settings file); the backup currently being restored is never pruned during the restore.

Auto-open is **disabled by default** (`autoOpen = false`): nothing pops up on Kimi Code startup, new sessions or session restore/archive. Only when the user ticks "启动时自动打开配置页面" in the page (or sets `autoOpen: true` in the settings file) does the plugin service open the page in the default browser on startup (cooldown 30 minutes); `RELAY_VISION_AUTO_OPEN=0` forces it off. Do not enable auto-open on the user's behalf unless they explicitly ask for it. The page is always at `http://127.0.0.1:17321/` (or the next free port) while the plugin MCP server is running, so the user can also just bookmark it.

## Rules

- Prefer `open_config_ui` and give the user the URL so they can pick models, edit providers, batch-edit and manage backups in the page themselves.
- If the user explicitly names specific models or a provider and asks you to change something, use the matching tool with exactly those targets. Do not touch anything else.
- Never call `delete_models`, `restore_backup`, `delete_backup` or `update_provider` with an `api_key` unless the user explicitly asked for that action and confirmed it in the conversation. For `restore_backup` and `delete_backup` always state which backup file will be affected and get explicit confirmation first.
- Never echo a full `api_key`: the tools and API only expose a masked value (`sk-…abcd`). If the user provides a new key, pass it straight to `update_provider` and do not repeat it back.
- Do not enable `image_in` for a model unless the user asked for that model; if unsure whether the upstream endpoint really accepts images, mention that it should be verified.
- After any change, remind the user to run `/reload` or start a new session for the change to take effect.
- A backup of `config.toml` is written before every modification; report the backup path if a change is made.
- If the MCP tools are unavailable, tell the user to run `/reload` or start a new session so the plugin's MCP server starts.

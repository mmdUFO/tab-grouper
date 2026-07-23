# Tab Grouper

A self-contained Chrome extension. Click its toolbar icon to open a small chat
popup that talks directly to your choice of LLM (Gemini, OpenAI, or Anthropic)
and can list/group your open tabs by topic — no separate app, no external
bridge, nothing to keep running.

![Tab Grouper icon](extension/icons/icon128.png)

## Setup

1. Open `chrome://extensions`, enable *Developer mode*, click *Load unpacked*,
   and select the `extension` folder.
2. Click the extension's toolbar icon to open the popup.
3. Click ⚙, pick a **Provider** (Gemini / OpenAI / Anthropic), paste that
   provider's API key, click **Refresh** to load its available models, pick
   one, and **Save**. Keys are stored locally via `chrome.storage.local` —
   they never leave your machine except in direct calls to that provider's
   own API.
4. Type a request, e.g. "group my tabs by topic." The model calls `list_tabs` /
   `group_tabs` (implemented in `extension/background.js`, executed locally
   against your real open tabs) and reports back what it did.

Where to get a key:
- **Gemini** — free tier at [Google AI Studio](https://aistudio.google.com/apikey)
- **OpenAI** — [platform.openai.com/api-keys](https://platform.openai.com/api-keys)
- **Anthropic** — [console.anthropic.com](https://console.anthropic.com)

## How it works

- `extension/manifest.json` — Manifest V3, permissions: `tabs`, `tabGroups`, `storage`; `host_permissions` for the three providers' APIs
- `extension/background.js` — `listTabs()` / `groupTabs()` against the real Chrome APIs, exposed to the popup via `chrome.runtime.onMessage`
- `extension/providers.js` — one adapter per provider (Gemini, OpenAI, Anthropic), each converting a shared conversation-history format into that provider's own request/response shape
- `extension/dropdown.js` — a small themeable dropdown component (native `<select>` popups can't be restyled/animated with CSS, so Settings uses this instead)
- `extension/popup.html` / `popup.css` / `popup.js` — the chat UI and the provider-agnostic conversation loop

## Notes

- Anthropic calls include the `anthropic-dangerous-direct-browser-access` header, which Anthropic requires for any request made directly from a browser context (as opposed to a server) — expected and safe here since this is a personal, unpacked extension.
- There used to be a Claude Desktop/Code + local MCP server + native-messaging bridge path here instead of the in-popup chat. It was built, verified working, and then removed in favor of this simpler self-contained design — kept as reference in this project's Obsidian notes.

// Requires providers.js to be loaded first (PROVIDERS, PROVIDER_ORDER, TOOL_DECLARATIONS, safeParseJson).

const MAX_TURNS = 8;
const MAX_RETRIES = 4;
const RETRY_BASE_DELAY_MS = 1200;

let history = [];
let busy = false;
const modelsCacheByProvider = {};
const loadedProvidersThisSession = new Set();

const el = {
  settings: document.getElementById("settings"),
  settingsToggle: document.getElementById("settingsToggle"),
  providerSelect: document.getElementById("providerSelect"),
  apiKeyInput: document.getElementById("apiKeyInput"),
  keyHelp: document.getElementById("keyHelp"),
  modelSelect: document.getElementById("modelSelect"),
  refreshModelsBtn: document.getElementById("refreshModelsBtn"),
  modelStatus: document.getElementById("modelStatus"),
  saveSettingsBtn: document.getElementById("saveSettingsBtn"),
  messages: document.getElementById("messages"),
  chatForm: document.getElementById("chatForm"),
  chatInput: document.getElementById("chatInput"),
  sendBtn: document.getElementById("sendBtn")
};

makeCustomSelect(el.providerSelect);
makeCustomSelect(el.modelSelect);
el.providerSelect.setOptions([
  { value: "gemini", label: "Google Gemini" },
  { value: "openai", label: "OpenAI" },
  { value: "anthropic", label: "Anthropic (Claude)" }
]);

// ---- Chat feed rendering ----

function clearEmptyState() {
  const emptyState = document.getElementById("emptyState");
  if (emptyState) emptyState.remove();
}

function appendBubble(kind, text) {
  clearEmptyState();
  const div = document.createElement("div");
  div.className = "bubble " + kind;
  div.textContent = text;
  div.dir = "auto";
  el.messages.appendChild(div);
  el.messages.scrollTop = el.messages.scrollHeight;
  return div;
}

function appendErrorBubble(summary, details) {
  clearEmptyState();
  const div = document.createElement("div");
  div.className = "bubble error";
  div.dir = "auto";
  const summaryEl = document.createElement("div");
  summaryEl.textContent = summary;
  div.appendChild(summaryEl);
  if (details) {
    const detailsEl = document.createElement("div");
    detailsEl.className = "details";
    detailsEl.textContent = details;
    div.appendChild(detailsEl);
  }
  el.messages.appendChild(div);
  el.messages.scrollTop = el.messages.scrollHeight;
}

function appendStatusLine(text) {
  clearEmptyState();
  const div = document.createElement("div");
  div.className = "status-line";
  div.textContent = text;
  el.messages.appendChild(div);
  el.messages.scrollTop = el.messages.scrollHeight;
  return div;
}

function appendThinkingIndicator() {
  clearEmptyState();
  const div = document.createElement("div");
  div.className = "thinking-dots";
  div.innerHTML = "<span></span><span></span><span></span>";
  el.messages.appendChild(div);
  el.messages.scrollTop = el.messages.scrollHeight;
  return div;
}

function setBusy(value) {
  busy = value;
  el.sendBtn.disabled = value;
  el.chatInput.disabled = value;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function autoGrowInput() {
  el.chatInput.style.height = "auto";
  el.chatInput.style.height = Math.min(el.chatInput.scrollHeight, 160) + "px";
}

// ---- Settings storage (per-provider API key + model, with one-time migration
// from the old Gemini-only flat storage shape) ----

async function getStoredSettings() {
  const stored = await chrome.storage.local.get(["provider", "apiKeys", "models", "geminiApiKey", "geminiModel"]);
  let apiKeys = stored.apiKeys || {};
  let models = stored.models || {};
  const provider = stored.provider || "gemini";

  if (!stored.apiKeys && stored.geminiApiKey) {
    apiKeys = { gemini: stored.geminiApiKey };
    models = stored.geminiModel ? { gemini: stored.geminiModel } : {};
    await chrome.storage.local.set({ apiKeys, models, provider: "gemini" });
    await chrome.storage.local.remove(["geminiApiKey", "geminiModel"]);
  }

  return { provider, apiKeys, models };
}

async function saveApiKey(providerId, apiKey) {
  const { apiKeys } = await getStoredSettings();
  apiKeys[providerId] = apiKey;
  await chrome.storage.local.set({ apiKeys });
}

async function saveModel(providerId, model) {
  const { models } = await getStoredSettings();
  models[providerId] = model;
  await chrome.storage.local.set({ models });
}

async function saveProvider(providerId) {
  await chrome.storage.local.set({ provider: providerId });
}

// ---- Tool execution (always local, regardless of which provider is asking) ----

async function executeTool(name, args) {
  try {
    if (name === "list_tabs") {
      return await chrome.runtime.sendMessage({ action: "list_tabs" });
    }
    if (name === "group_tabs") {
      return await chrome.runtime.sendMessage({ action: "group_tabs", groups: (args && args.groups) || [] });
    }
    return { error: "unknown tool: " + name };
  } catch (err) {
    return { error: (err && err.message) || String(err) };
  }
}

// ---- Settings UI ----

function populateModelSelect(models, selectedId, providerId) {
  const provider = PROVIDERS[providerId];
  const options = [
    { value: "", label: provider.defaultModel ? `(default: ${provider.defaultModel})` : "(pick a model)" },
    ...models.map((m) => ({ value: m.id, label: m.label }))
  ];
  el.modelSelect.setOptions(options);
  el.modelSelect.value = selectedId && models.some((m) => m.id === selectedId) ? selectedId : "";
}

function setModelStatus(text, isError) {
  el.modelStatus.textContent = text || "";
  el.modelStatus.classList.toggle("error", !!isError);
}

async function updateSettingsUIForProvider() {
  const providerId = el.providerSelect.value;
  const provider = PROVIDERS[providerId];
  const { apiKeys, models } = await getStoredSettings();
  const savedKey = apiKeys[providerId];

  el.apiKeyInput.value = "";
  el.apiKeyInput.placeholder = savedKey ? "•".repeat(Math.min(savedKey.length, 40)) : provider.keyPlaceholder;
  el.keyHelp.textContent = provider.keyHelp;

  if (modelsCacheByProvider[providerId]) {
    populateModelSelect(modelsCacheByProvider[providerId], models[providerId], providerId);
    setModelStatus(`${modelsCacheByProvider[providerId].length} models loaded.`, false);
  } else {
    populateModelSelect([], models[providerId], providerId);
    setModelStatus(
      savedKey ? "Click Refresh to load available models." : `Enter a ${provider.label} API key first, then Refresh.`,
      false
    );
  }
}

async function refreshModels() {
  const providerId = el.providerSelect.value;
  const provider = PROVIDERS[providerId];
  const { apiKeys, models } = await getStoredSettings();
  const typedKey = el.apiKeyInput.value.trim();
  const apiKey = typedKey || apiKeys[providerId];

  if (!apiKey) {
    setModelStatus(`Enter a ${provider.label} API key first, then Refresh to load the model list.`, false);
    return;
  }

  el.refreshModelsBtn.disabled = true;
  el.refreshModelsBtn.textContent = "Loading...";
  setModelStatus("Loading models...", false);
  try {
    const list = await provider.listModels(apiKey);
    modelsCacheByProvider[providerId] = list;
    populateModelSelect(list, models[providerId], providerId);
    setModelStatus(`Loaded ${list.length} available models.`, false);
  } catch (err) {
    setModelStatus((err && err.summary) || "Failed to load models.", true);
  } finally {
    el.refreshModelsBtn.disabled = false;
    el.refreshModelsBtn.textContent = "Refresh";
  }
}

async function initSettingsUI() {
  const { provider, apiKeys } = await getStoredSettings();
  el.providerSelect.value = PROVIDERS[provider] ? provider : "gemini";
  await updateSettingsUIForProvider();
  if (!apiKeys[el.providerSelect.value]) {
    el.settings.classList.remove("hidden");
  }
}

el.settingsToggle.addEventListener("click", async () => {
  el.settings.classList.toggle("hidden");
  if (el.settings.classList.contains("hidden")) {
    el.providerSelect.closeDropdown();
    el.modelSelect.closeDropdown();
    return;
  }
  const providerId = el.providerSelect.value;
  if (!loadedProvidersThisSession.has(providerId)) {
    await refreshModels();
    loadedProvidersThisSession.add(providerId);
  }
});

el.providerSelect.addEventListener("change", async () => {
  await saveProvider(el.providerSelect.value);
  await updateSettingsUIForProvider();
});

el.refreshModelsBtn.addEventListener("click", () => {
  loadedProvidersThisSession.add(el.providerSelect.value);
  refreshModels();
});

el.saveSettingsBtn.addEventListener("click", async () => {
  const providerId = el.providerSelect.value;
  const apiKey = el.apiKeyInput.value.trim();
  const model = el.modelSelect.value;

  if (apiKey) {
    await saveApiKey(providerId, apiKey);
  }
  await saveModel(providerId, model);
  await saveProvider(providerId);

  await updateSettingsUIForProvider();
  el.settings.classList.add("hidden");
  appendStatusLine("Settings saved.");
});

// ---- Conversation loop ----

async function sendTurnWithRetry(provider, apiKey, model, conversationHistory) {
  let lastError = null;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      return await provider.sendTurn({ apiKey, model, history: conversationHistory });
    } catch (err) {
      const normalized =
        err && err.summary ? err : { summary: "Network error — check your internet connection.", details: String(err), retryable: true };
      lastError = normalized;
      if (normalized.retryable && attempt < MAX_RETRIES) {
        const delay = RETRY_BASE_DELAY_MS * Math.pow(2, attempt);
        appendStatusLine(`${normalized.summary} Retrying in ${Math.round(delay / 1000)}s (${attempt + 1}/${MAX_RETRIES})...`);
        await sleep(delay);
        continue;
      }
      throw normalized;
    }
  }
  throw lastError;
}

async function runConversationTurn() {
  setBusy(true);
  try {
    const { provider: providerId, apiKeys, models } = await getStoredSettings();
    const provider = PROVIDERS[providerId] || PROVIDERS.gemini;
    const apiKey = apiKeys[providerId];
    const model = models[providerId];

    if (!apiKey) {
      appendErrorBubble(`No ${provider.label} API key set. Click ⚙ to add one.`, null);
      return;
    }

    for (let i = 0; i < MAX_TURNS; i++) {
      const thinking = appendThinkingIndicator();
      let result;
      try {
        result = await sendTurnWithRetry(provider, apiKey, model, history);
      } finally {
        thinking.remove();
      }

      history.push({ role: "assistant", text: result.text, toolCalls: result.toolCalls });

      if (result.text) {
        appendBubble("model", result.text);
      }

      if (!result.toolCalls || result.toolCalls.length === 0) {
        if (!result.text) {
          appendErrorBubble(`${provider.label} returned an empty response.`, null);
        }
        break;
      }

      for (const call of result.toolCalls) {
        appendStatusLine(`Running ${call.name}...`);
        const toolResult = await executeTool(call.name, call.args || {});
        history.push({ role: "tool_result", toolCallId: call.id, name: call.name, result: toolResult });
      }
    }
  } catch (err) {
    if (err && err.summary) {
      appendErrorBubble(err.summary, err.details);
    } else {
      appendErrorBubble((err && err.message) || String(err), null);
    }
  } finally {
    setBusy(false);
  }
}

async function sendUserMessage(text) {
  if (!text.trim() || busy) return;
  appendBubble("user", text);
  history.push({ role: "user", text });
  await runConversationTurn();
}

el.chatInput.addEventListener("input", autoGrowInput);

el.chatInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    el.chatForm.requestSubmit();
  }
});

el.chatForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = el.chatInput.value;
  el.chatInput.value = "";
  autoGrowInput();
  sendUserMessage(text);
});

initSettingsUI();

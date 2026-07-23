// Adapters for each supported LLM provider. Each adapter converts a
// provider-agnostic conversation history + tool declarations into that
// provider's own wire format, sends the request, and normalizes the reply
// back to a common shape: { text, toolCalls: [{ id, name, args }] }.
//
// Internal agnostic history entry shapes (see popup.js):
//   { role: "user", text }
//   { role: "assistant", text, toolCalls: [{ id, name, args }] }
//   { role: "tool_result", toolCallId, name, result }

const TOOL_DECLARATIONS = [
  {
    name: "list_tabs",
    description: "Lists the user's currently open Chrome tabs (id, windowId, title, url, current tab group id) across all windows.",
    parameters: null
  },
  {
    name: "group_tabs",
    description:
      "Creates real Chrome tab groups. Each group's tabIds must all share the same windowId — check windowId per tab from list_tabs before grouping, and never mix tabIds from different windows in one group.",
    parameters: {
      type: "object",
      properties: {
        groups: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string", description: "Group title shown in Chrome" },
              color: {
                type: "string",
                description: "Optional: one of grey, blue, red, yellow, green, pink, purple, cyan, orange"
              },
              tabIds: {
                type: "array",
                items: { type: "number" },
                description: "Tab ids to include in this group, from list_tabs"
              }
            },
            required: ["name", "tabIds"]
          }
        }
      },
      required: ["groups"]
    }
  }
];

const SYSTEM_INSTRUCTION =
  "You directly control the user's Chrome tabs via the list_tabs and group_tabs tools. " +
  "Always call list_tabs first to see what's actually open before grouping. " +
  "A Chrome restriction means every tabIds array in a single group must all share the same windowId — " +
  "if tabs of the same topic are in different windows, put them in separate groups per window, or say so. " +
  "Be decisive: call the tools directly instead of asking the user to do it manually. " +
  "After acting, reply with a short plain-language summary of what you did.";

function safeParseJson(text) {
  try {
    return JSON.parse(text);
  } catch (e) {
    return {};
  }
}

async function providerError(res) {
  const bodyText = await res.text();
  let parsed = null;
  try {
    parsed = JSON.parse(bodyText);
  } catch (e) {
    // not JSON
  }
  const message =
    (parsed && parsed.error && (parsed.error.message || parsed.error.type)) ||
    (parsed && parsed.message) ||
    bodyText;

  if (res.status === 503) {
    return { summary: "The model is overloaded right now. Try again in a moment.", details: message, retryable: true };
  }
  if (res.status === 429) {
    return { summary: "Rate limit hit — wait a bit before trying again.", details: message, retryable: true };
  }
  if (res.status === 401 || res.status === 403) {
    return { summary: "API key rejected. Check it in ⚙ settings.", details: message, retryable: false };
  }
  return { summary: `API error (${res.status}).`, details: message, retryable: false };
}

const GEMINI = {
  id: "gemini",
  label: "Google Gemini",
  keyPlaceholder: "Paste your Gemini API key",
  keyHelp: "Free key: aistudio.google.com/apikey",
  defaultModel: "gemini-flash-latest",

  async listModels(apiKey) {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`);
    if (!res.ok) throw await providerError(res);
    const data = await res.json();
    return (data.models || [])
      .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
      .map((m) => ({ id: String(m.name || "").replace(/^models\//, ""), label: m.displayName || m.name }))
      .filter((m) => m.id);
  },

  toWireHistory(history) {
    const contents = [];
    for (const turn of history) {
      if (turn.role === "user") {
        contents.push({ role: "user", parts: [{ text: turn.text }] });
      } else if (turn.role === "assistant") {
        const parts = [];
        if (turn.text) parts.push({ text: turn.text });
        for (const call of turn.toolCalls || []) {
          const part = { functionCall: { name: call.name, args: call.args || {} } };
          // Gemini 3-family (thinking-enabled) models attach a thoughtSignature
          // to each function-call part and require it echoed back verbatim on
          // the next turn, or the API rejects the request with a 400.
          if (call.meta && call.meta.thoughtSignature) {
            part.thoughtSignature = call.meta.thoughtSignature;
          }
          parts.push(part);
        }
        contents.push({ role: "model", parts });
      } else if (turn.role === "tool_result") {
        contents.push({
          role: "user",
          parts: [{ functionResponse: { name: turn.name, response: { result: turn.result } } }]
        });
      }
    }
    return contents;
  },

  async sendTurn({ apiKey, model, history }) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model || this.defaultModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const body = JSON.stringify({
      system_instruction: { parts: [{ text: SYSTEM_INSTRUCTION }] },
      contents: this.toWireHistory(history),
      tools: [
        {
          functionDeclarations: TOOL_DECLARATIONS.map((t) => ({
            name: t.name,
            description: t.description,
            ...(t.parameters ? { parameters: t.parameters } : {})
          }))
        }
      ]
    });

    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body });
    if (!res.ok) throw await providerError(res);

    const data = await res.json();
    const candidate = data.candidates && data.candidates[0];
    const parts = (candidate && candidate.content && candidate.content.parts) || [];
    const text = parts.filter((p) => p.text).map((p) => p.text).join("");
    const toolCalls = parts
      .filter((p) => p.functionCall)
      .map((p, i) => ({
        id: `call-${i}`,
        name: p.functionCall.name,
        args: p.functionCall.args || {},
        meta: p.thoughtSignature ? { thoughtSignature: p.thoughtSignature } : undefined
      }));
    return { text, toolCalls };
  }
};

const OPENAI = {
  id: "openai",
  label: "OpenAI",
  keyPlaceholder: "Paste your OpenAI API key",
  keyHelp: "Key: platform.openai.com/api-keys",
  defaultModel: null,

  async listModels(apiKey) {
    const res = await fetch("https://api.openai.com/v1/models", {
      headers: { Authorization: `Bearer ${apiKey}` }
    });
    if (!res.ok) throw await providerError(res);
    const data = await res.json();
    const exclude = /^(text-embedding|whisper|tts|dall-e|omni-moderation|text-moderation|babbage|davinci)/;
    return (data.data || [])
      .filter((m) => m.id && !exclude.test(m.id))
      .map((m) => ({ id: m.id, label: m.id }))
      .sort((a, b) => a.id.localeCompare(b.id));
  },

  toWireHistory(history) {
    const messages = [{ role: "system", content: SYSTEM_INSTRUCTION }];
    for (const turn of history) {
      if (turn.role === "user") {
        messages.push({ role: "user", content: turn.text });
      } else if (turn.role === "assistant") {
        const msg = { role: "assistant", content: turn.text || null };
        if (turn.toolCalls && turn.toolCalls.length) {
          msg.tool_calls = turn.toolCalls.map((c) => ({
            id: c.id,
            type: "function",
            function: { name: c.name, arguments: JSON.stringify(c.args || {}) }
          }));
        }
        messages.push(msg);
      } else if (turn.role === "tool_result") {
        messages.push({ role: "tool", tool_call_id: turn.toolCallId, content: JSON.stringify(turn.result) });
      }
    }
    return messages;
  },

  async sendTurn({ apiKey, model, history }) {
    if (!model) {
      throw { summary: "Pick an OpenAI model in ⚙ settings first (click Refresh to load the list).", details: null, retryable: false };
    }
    const body = JSON.stringify({
      model,
      messages: this.toWireHistory(history),
      tools: TOOL_DECLARATIONS.map((t) => ({
        type: "function",
        function: { name: t.name, description: t.description, parameters: t.parameters || { type: "object", properties: {} } }
      }))
    });

    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body
    });
    if (!res.ok) throw await providerError(res);

    const data = await res.json();
    const message = data.choices && data.choices[0] && data.choices[0].message;
    const text = (message && message.content) || "";
    const toolCalls = ((message && message.tool_calls) || []).map((tc) => ({
      id: tc.id,
      name: tc.function.name,
      args: safeParseJson(tc.function.arguments)
    }));
    return { text, toolCalls };
  }
};

const ANTHROPIC = {
  id: "anthropic",
  label: "Anthropic (Claude)",
  keyPlaceholder: "Paste your Anthropic API key",
  keyHelp: "Key: console.anthropic.com",
  defaultModel: null,

  headers(apiKey) {
    return {
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      // Required for direct browser/extension calls — without it Anthropic's
      // API rejects requests that look like they're coming straight from a
      // browser context, since that's normally where you don't want a raw
      // API key exposed. Fine here: this is a personal, unpacked extension.
      "anthropic-dangerous-direct-browser-access": "true"
    };
  },

  async listModels(apiKey) {
    const res = await fetch("https://api.anthropic.com/v1/models", { headers: this.headers(apiKey) });
    if (!res.ok) throw await providerError(res);
    const data = await res.json();
    return (data.data || []).map((m) => ({ id: m.id, label: m.display_name || m.id }));
  },

  toWireMessages(history) {
    const messages = [];
    for (const turn of history) {
      if (turn.role === "user") {
        messages.push({ role: "user", content: turn.text });
      } else if (turn.role === "assistant") {
        const content = [];
        if (turn.text) content.push({ type: "text", text: turn.text });
        for (const call of turn.toolCalls || []) {
          content.push({ type: "tool_use", id: call.id, name: call.name, input: call.args || {} });
        }
        messages.push({ role: "assistant", content });
      } else if (turn.role === "tool_result") {
        messages.push({
          role: "user",
          content: [{ type: "tool_result", tool_use_id: turn.toolCallId, content: JSON.stringify(turn.result) }]
        });
      }
    }
    return messages;
  },

  async sendTurn({ apiKey, model, history }) {
    if (!model) {
      throw { summary: "Pick a Claude model in ⚙ settings first (click Refresh to load the list).", details: null, retryable: false };
    }
    const body = JSON.stringify({
      model,
      max_tokens: 1024,
      system: SYSTEM_INSTRUCTION,
      messages: this.toWireMessages(history),
      tools: TOOL_DECLARATIONS.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters || { type: "object", properties: {} }
      }))
    });

    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...this.headers(apiKey) },
      body
    });
    if (!res.ok) throw await providerError(res);

    const data = await res.json();
    const content = data.content || [];
    const text = content.filter((c) => c.type === "text").map((c) => c.text).join("");
    const toolCalls = content
      .filter((c) => c.type === "tool_use")
      .map((c) => ({ id: c.id, name: c.name, args: c.input || {} }));
    return { text, toolCalls };
  }
};

const PROVIDERS = { gemini: GEMINI, openai: OPENAI, anthropic: ANTHROPIC };
const PROVIDER_ORDER = ["gemini", "openai", "anthropic"];

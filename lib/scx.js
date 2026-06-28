// SCX.ai client. SCX is OpenAI compatible, so we just call /chat/completions.
const BASE = process.env.SCX_BASE_URL || "https://api.scx.ai/v1";
const KEY = process.env.SCX_API_KEY || "";
const MODEL = process.env.SCX_MODEL || "coder";

// Streaming chat. Calls onDelta(text) for each token chunk.
// Returns the final assistant message { content, tool_calls }.
async function chatStream(messages, tools, onDelta) {
  const body = {
    model: MODEL,
    messages: messages,
    stream: true,
    max_tokens: 8000
  };
  if (tools && tools.length) {
    body.tools = tools;
    body.tool_choice = "auto";
  }

  const res = await fetch(BASE + "/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": "Bearer " + KEY
    },
    body: JSON.stringify(body)
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error("SCX error " + res.status + ": " + text);
  }

  let content = "";
  const toolCalls = [];
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  // The upstream connection can drop mid-stream ("terminated"). If that happens
  // we keep whatever we received so far instead of failing the whole turn.
  while (true) {
    let chunk;
    try {
      chunk = await reader.read();
    } catch (e) {
      break;
    }
    if (chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop();

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const data = trimmed.slice(5).trim();
      if (data === "[DONE]") continue;

      let json;
      try { json = JSON.parse(data); } catch (e) { continue; }
      const delta = json.choices && json.choices[0] && json.choices[0].delta;
      if (!delta) continue;

      if (delta.content) {
        content += delta.content;
        if (onDelta) onDelta(delta.content);
      }

      if (delta.tool_calls) {
        for (const tc of delta.tool_calls) {
          const i = tc.index || 0;
          if (!toolCalls[i]) {
            toolCalls[i] = { id: tc.id || "", type: "function", function: { name: "", arguments: "" } };
          }
          if (tc.id) toolCalls[i].id = tc.id;
          if (tc.function && tc.function.name) toolCalls[i].function.name += tc.function.name;
          if (tc.function && tc.function.arguments) toolCalls[i].function.arguments += tc.function.arguments;
        }
      }
    }
  }

  // Keep only tool calls whose arguments arrived complete and parseable.
  const valid = toolCalls.filter(function (tc) {
    if (!tc || !tc.function.name) return false;
    try { JSON.parse(tc.function.arguments || "{}"); return true; }
    catch (e) { return false; }
  });

  return { content: content, tool_calls: valid };
}

// Non-streaming helper used for small background jobs (memory extraction).
async function chatPlain(messages) {
  const res = await fetch(BASE + "/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": "Bearer " + KEY
    },
    body: JSON.stringify({ model: MODEL, messages: messages, stream: false })
  });
  if (!res.ok) throw new Error("SCX error " + res.status);
  const json = await res.json();
  return json.choices[0].message.content || "";
}

module.exports = { chatStream, chatPlain };

// Persistent memory powered by Mem0.
// If MEM0_API_KEY is set, we use the hosted Mem0 platform.
// Otherwise we use a local store that mimics Mem0: an LLM extracts durable
// facts from a conversation, and search returns the most relevant ones.
const fs = require("fs");
const path = require("path");
const scx = require("./scx");

const DIR = path.join(__dirname, "..", "data", "memory");
const USE_CLOUD = !!process.env.MEM0_API_KEY;

let cloud = null;
if (USE_CLOUD) {
  try {
    const MemoryClient = require("mem0ai").MemoryClient;
    cloud = new MemoryClient({ apiKey: process.env.MEM0_API_KEY });
  } catch (e) {
    console.log("mem0ai not installed, falling back to local memory.");
  }
}

function filePath(userId) {
  fs.mkdirSync(DIR, { recursive: true });
  return path.join(DIR, userId + ".json");
}

function localLoad(userId) {
  const p = filePath(userId);
  if (!fs.existsSync(p)) return [];
  try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch (e) { return []; }
}

function localSave(userId, facts) {
  fs.writeFileSync(filePath(userId), JSON.stringify(facts, null, 2));
}

// Ask the LLM to pull durable facts out of the conversation, like Mem0 does.
async function extractFacts(messages) {
  const convo = messages.map(m => m.role + ": " + m.content).join("\n");
  const prompt = [
    { role: "system", content:
      "Extract durable facts about the user worth remembering long term " +
      "(preferences, identity, projects, decisions). Return one short fact " +
      "per line, no numbering. If nothing is worth keeping, return NONE." },
    { role: "user", content: convo }
  ];
  const out = await scx.chatPlain(prompt);
  if (!out || out.trim().toUpperCase().startsWith("NONE")) return [];
  return out.split("\n").map(s => s.replace(/^[-*\d.\s]+/, "").trim()).filter(Boolean);
}

async function add(userId, messages) {
  if (cloud) {
    const payload = messages.map(m => ({ role: m.role, content: m.content }));
    await cloud.add(payload, { user_id: userId });
    return;
  }
  const newFacts = await extractFacts(messages);
  if (!newFacts.length) return;
  const facts = localLoad(userId);
  for (const f of newFacts) {
    const exists = facts.some(x => x.memory.toLowerCase() === f.toLowerCase());
    if (!exists) facts.push({ id: "m" + Date.now() + Math.floor(Math.random() * 1000), memory: f, created: Date.now() });
  }
  localSave(userId, facts);
}

// Store a fact verbatim under a scope (used when promoting to global memory).
async function addFact(userId, text) {
  if (cloud) {
    await cloud.add([{ role: "user", content: "Remember this: " + text }], { user_id: userId });
    return;
  }
  const facts = localLoad(userId);
  const exists = facts.some(x => x.memory.toLowerCase() === text.toLowerCase());
  if (!exists) facts.push({ id: "m" + Date.now() + Math.floor(Math.random() * 1000), memory: text, created: Date.now() });
  localSave(userId, facts);
}

async function search(userId, query) {
  if (cloud) {
    const res = await cloud.search(query, { filters: { user_id: userId }, limit: 10 });
    const results = res.results || res;
    return results.map(m => m.memory);
  }
  const facts = localLoad(userId);
  const words = query.toLowerCase().split(/\s+/).filter(w => w.length > 3);
  const scored = facts.map(function (f) {
    const text = f.memory.toLowerCase();
    let score = 0;
    for (const w of words) if (text.indexOf(w) !== -1) score++;
    return { memory: f.memory, score: score };
  });
  scored.sort((a, b) => b.score - a.score);
  const top = scored.filter(s => s.score > 0).slice(0, 10).map(s => s.memory);
  // If nothing matched, fall back to the most recent facts.
  if (top.length) return top;
  return facts.slice(-6).map(f => f.memory);
}

async function getAll(userId) {
  if (cloud) {
    const res = await cloud.getAll({ filters: { user_id: userId } });
    const results = res.results || res;
    return results.map(m => ({ id: m.id, memory: m.memory }));
  }
  return localLoad(userId).map(f => ({ id: f.id, memory: f.memory }));
}

async function remove(userId, id) {
  if (cloud) {
    await cloud.delete(id);
    return;
  }
  const facts = localLoad(userId).filter(f => f.id !== id);
  localSave(userId, facts);
}

module.exports = { add, addFact, search, getAll, remove };

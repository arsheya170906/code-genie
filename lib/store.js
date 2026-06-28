// Stores chats on disk as JSON files so the sidebar can show past chats.
const fs = require("fs");
const path = require("path");

const DIR = path.join(__dirname, "..", "data", "chats");

function ensureDir() {
  fs.mkdirSync(DIR, { recursive: true });
}

function chatPath(id) {
  return path.join(DIR, id + ".json");
}

function listChats() {
  ensureDir();
  const files = fs.readdirSync(DIR).filter(f => f.endsWith(".json"));
  const chats = [];
  for (const f of files) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(DIR, f), "utf8"));
      chats.push({ id: data.id, title: data.title, folder: data.folder, updated: data.updated });
    } catch (e) {}
  }
  chats.sort((a, b) => (b.updated || 0) - (a.updated || 0));
  return chats;
}

function getChat(id) {
  ensureDir();
  const p = chatPath(id);
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

function saveChat(chat) {
  ensureDir();
  chat.updated = Date.now();
  fs.writeFileSync(chatPath(chat.id), JSON.stringify(chat, null, 2));
}

function deleteChat(id) {
  const p = chatPath(id);
  if (fs.existsSync(p)) fs.unlinkSync(p);
}

module.exports = { listChats, getChat, saveChat, deleteChat };

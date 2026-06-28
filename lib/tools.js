// Filesystem tools. Every path is resolved inside the selected folder so the
// agent cannot wander outside the project it was given.
const fs = require("fs");
const path = require("path");

function safePath(folder, rel) {
  const full = path.resolve(folder, rel || ".");
  const root = path.resolve(folder);
  if (full !== root && !full.startsWith(root + path.sep)) {
    throw new Error("Path is outside the selected folder: " + rel);
  }
  return full;
}

function listDir(folder, rel) {
  const full = safePath(folder, rel);
  const entries = fs.readdirSync(full, { withFileTypes: true });
  const lines = entries.map(function (e) {
    return (e.isDirectory() ? "[dir]  " : "[file] ") + e.name;
  });
  return lines.length ? lines.join("\n") : "(empty folder)";
}

function readFile(folder, rel) {
  const full = safePath(folder, rel);
  const text = fs.readFileSync(full, "utf8");
  // Keep very large files from blowing up the context window.
  if (text.length > 20000) return text.slice(0, 20000) + "\n... (truncated)";
  return text;
}

function writeFile(folder, rel, content) {
  const full = safePath(folder, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return "Wrote " + content.length + " characters to " + rel;
}

function editFile(folder, rel, oldText, newText) {
  const full = safePath(folder, rel);
  const text = fs.readFileSync(full, "utf8");
  if (text.indexOf(oldText) === -1) {
    return "Could not find the text to replace in " + rel;
  }
  const updated = text.replace(oldText, newText);
  fs.writeFileSync(full, updated);
  return "Edited " + rel;
}

module.exports = { listDir, readFile, writeFile, editFile };

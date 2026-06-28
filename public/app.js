// Code Genie frontend. Plain JS, no framework.

var state = { chatId: null, folder: "", browsePath: "", streaming: false, mode: "plan" };

function el(id) { return document.getElementById(id); }

// --- Sidebar / chats -----------------------------------------------------

async function loadChats() {
  var res = await fetch("/api/chats");
  var chats = await res.json();
  var list = el("chatList");
  list.innerHTML = "";
  chats.forEach(function (c) {
    var row = document.createElement("div");
    row.className = "chat-item" + (c.id === state.chatId ? " active" : "");
    var title = document.createElement("span");
    title.textContent = c.title || "New chat";
    var del = document.createElement("span");
    del.className = "del";
    del.textContent = "Delete";
    del.onclick = function (e) { e.stopPropagation(); deleteChat(c.id); };
    row.appendChild(title);
    row.appendChild(del);
    row.onclick = function () { openChat(c.id); };
    list.appendChild(row);
  });
}

async function newChat() {
  var res = await fetch("/api/chats", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ folder: state.folder })
  });
  var chat = await res.json();
  state.chatId = chat.id;
  el("messages").innerHTML = "";
  showMessages(false);
  await loadChats();
}

async function openChat(id) {
  var res = await fetch("/api/chats/" + id);
  var chat = await res.json();
  state.chatId = chat.id;
  state.folder = chat.folder || "";
  updateFolderTag();
  el("messages").innerHTML = "";
  chat.messages.forEach(function (m) {
    if (m.role === "user") addUserMessage(m.content);
    else addAssistantMessage(m.content);
  });
  showMessages(chat.messages.length > 0);
  loadChats();
}

async function deleteChat(id) {
  await fetch("/api/chats/" + id, { method: "DELETE" });
  if (state.chatId === id) { state.chatId = null; el("messages").innerHTML = ""; showMessages(false); }
  loadChats();
}

// --- Message rendering ---------------------------------------------------

function showMessages(show) {
  el("messages").className = show ? "messages show" : "messages";
  el("empty").style.display = show ? "none" : "flex";
}

function scrollDown() {
  var vp = el("viewport");
  vp.scrollTop = vp.scrollHeight;
}

function renderMarkdown(text) {
  if (window.marked) return window.marked.parse(text || "");
  return (text || "").replace(/</g, "&lt;");
}

// Inline markdown (no surrounding paragraph) for short strings like questions.
function renderInline(text) {
  if (window.marked && window.marked.parseInline) return window.marked.parseInline(text || "");
  return (text || "").replace(/</g, "&lt;");
}

function addUserMessage(text) {
  var row = document.createElement("div");
  row.className = "row-user";
  var d = document.createElement("div");
  d.className = "msg-user";
  d.textContent = text;
  row.appendChild(d);
  el("messages").appendChild(row);
  scrollDown();
}

// Returns the content element so streaming can keep updating it.
function addAssistantMessage(text) {
  var row = document.createElement("div");
  row.className = "row-assistant";
  var avatar = document.createElement("div");
  avatar.className = "avatar";
  avatar.innerHTML = "<img src='/lamp.png' alt='Code Genie' />";
  var d = document.createElement("div");
  d.className = "msg-assistant";
  d.innerHTML = renderMarkdown(text || "");
  row.appendChild(avatar);
  row.appendChild(d);
  el("messages").appendChild(row);
  scrollDown();
  return d;
}

// --- Sending a turn (streamed) -------------------------------------------

async function send() {
  var input = el("input");
  var text = input.value.trim();
  if (!text || state.streaming) return;
  if (!state.chatId) await newChat();

  input.value = "";
  input.style.height = "auto";
  showMessages(true);
  addUserMessage(text);
  state.streaming = true;
  el("sendBtn").disabled = true;

  var assistantEl = null;       // current assistant text element
  var assistantRaw = "";        // raw markdown accumulated for that element
  var currentAgent = null;      // current subagent body element

  var res = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chatId: state.chatId,
      message: text,
      folder: state.folder,
      memoryOn: el("memoryToggle").checked,
      mode: state.mode
    })
  });

  var reader = res.body.getReader();
  var decoder = new TextDecoder();
  var buffer = "";

  while (true) {
    var chunk = await reader.read();
    if (chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    var parts = buffer.split("\n\n");
    buffer = parts.pop();
    for (var i = 0; i < parts.length; i++) {
      var line = parts[i].trim();
      if (!line.startsWith("data:")) continue;
      var event = JSON.parse(line.slice(5).trim());
      handleEvent(event);
    }
  }

  function handleEvent(ev) {
    if (ev.type === "text") {
      if (!assistantEl) { assistantEl = addAssistantMessage(""); assistantRaw = ""; }
      assistantRaw += ev.text;
      assistantEl.innerHTML = renderMarkdown(assistantRaw);
      scrollDown();
    } else if (ev.type === "subtext") {
      if (currentAgent) { currentAgent.textContent += ev.text; scrollDown(); }
    } else if (ev.type === "agent") {
      if (ev.phase === "spawn") {
        assistantEl = null;
        var block = document.createElement("div");
        block.className = "agent-block";
        var head = document.createElement("div");
        head.className = "agent-head";
        head.textContent = "Spawning agent " + ev.name + " — " + ev.instructions;
        var body = document.createElement("div");
        body.className = "agent-body";
        block.appendChild(head);
        block.appendChild(body);
        el("messages").appendChild(block);
        currentAgent = body;
        block._head = head;
        block.dataset.name = ev.name;
        state._lastBlock = block;
        scrollDown();
      } else if (ev.phase === "done") {
        if (state._lastBlock) {
          state._lastBlock.className = "agent-block done";
          state._lastBlock._head.textContent = "Agent " + ev.name + " finished";
        }
        currentAgent = null;
        assistantEl = null;
      }
    } else if (ev.type === "todos") {
      renderTodos(ev.todos);
      assistantEl = null;
    } else if (ev.type === "tool") {
      addActivity(ev.label || ev.name);
      assistantEl = null;
    } else if (ev.type === "file") {
      addActivity(ev.action + " file " + ev.path, true);
      assistantEl = null;
    } else if (ev.type === "ask") {
      assistantEl = null;
      renderAsk(ev.requestId, ev.question);
    } else if (ev.type === "done") {
      loadChats();
    } else if (ev.type === "error") {
      addActivity("Error: " + ev.message);
    }
  }

  state.streaming = false;
  el("sendBtn").disabled = false;
}

function addActivity(text, gold) {
  var d = document.createElement("div");
  d.className = "activity";
  if (gold) d.innerHTML = "<span class='gold'>" + text + "</span>";
  else d.textContent = text;
  el("messages").appendChild(d);
  scrollDown();
}

function renderTodos(todos) {
  var box = document.createElement("div");
  box.className = "todos";
  var title = document.createElement("div");
  title.className = "todos-title";
  title.textContent = "Plan";
  box.appendChild(title);
  todos.forEach(function (t) {
    var row = document.createElement("div");
    row.className = "todo " + t.status;
    var dot = document.createElement("div");
    dot.className = "dot";
    var span = document.createElement("span");
    span.textContent = t.task;
    row.appendChild(dot);
    row.appendChild(span);
    box.appendChild(row);
  });
  el("messages").appendChild(box);
  scrollDown();
}

function renderAsk(requestId, question) {
  var box = document.createElement("div");
  box.className = "ask";
  var label = document.createElement("div");
  label.className = "ask-label";
  label.textContent = "Code Genie needs clarification";
  var q = document.createElement("div");
  q.className = "ask-q";
  q.innerHTML = renderInline(question);
  var row = document.createElement("div");
  row.className = "ask-row";
  var input = document.createElement("input");
  input.placeholder = "Type your answer...";
  var btn = document.createElement("button");
  btn.textContent = "Answer";
  function submit() {
    var answer = input.value.trim();
    if (!answer) return;
    fetch("/api/answer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestId: requestId, answer: answer })
    });
    box.className = "activity";
    box.textContent = "You answered: " + answer;
  }
  btn.onclick = submit;
  input.onkeydown = function (e) { if (e.key === "Enter") submit(); };
  row.appendChild(input);
  row.appendChild(btn);
  box.appendChild(label);
  box.appendChild(q);
  box.appendChild(row);
  el("messages").appendChild(box);
  input.focus();
  scrollDown();
}

// --- Folder browser ------------------------------------------------------

async function openFolderModal() {
  el("folderModal").classList.remove("hidden");
  browse(state.folder || "");
}

async function browse(p) {
  var res = await fetch("/api/dirs?path=" + encodeURIComponent(p));
  var data = await res.json();
  state.browsePath = data.path;
  el("folderPath").textContent = data.path || "Drives";
  var box = el("folderDirs");
  box.innerHTML = "";
  if (data.parent !== null && data.parent !== undefined) {
    var up = document.createElement("div");
    up.className = "dir-row up";
    up.textContent = "..  (up)";
    up.onclick = function () { browse(data.parent); };
    box.appendChild(up);
  }
  data.dirs.forEach(function (d) {
    var row = document.createElement("div");
    row.className = "dir-row";
    row.textContent = d.name;
    row.onclick = function () { browse(d.path); };
    box.appendChild(row);
  });
}

function selectFolder() {
  state.folder = state.browsePath;
  updateFolderTag();
  el("folderModal").classList.add("hidden");
}

function updateFolderTag() {
  var tag = state.folder || "No folder selected";
  el("folderTag").textContent = state.folder ? state.folder : "No folder selected";
  el("folderBtn").textContent = state.folder ? shortPath(state.folder) : "Select folder";
}

function shortPath(p) {
  if (p.length < 30) return p;
  return "..." + p.slice(p.length - 27);
}

// --- Memory --------------------------------------------------------------

async function openMemory() {
  el("memoryModal").classList.remove("hidden");
  await refreshMemory();
}

async function refreshMemory() {
  // Session memory for the current chat.
  var sessionBox = el("sessionMemoryList");
  sessionBox.innerHTML = "";
  if (state.chatId) {
    var sRes = await fetch("/api/memories/session/" + state.chatId);
    var sMems = await sRes.json();
    if (!sMems.length) {
      sessionBox.innerHTML = "<div class='memory-empty'>Nothing remembered in this chat yet.</div>";
    } else {
      sMems.forEach(function (m) {
        sessionBox.appendChild(memoryItem(m, "s_" + state.chatId, true));
      });
    }
  } else {
    sessionBox.innerHTML = "<div class='memory-empty'>Open or start a chat to see its memory.</div>";
  }

  // Global memory, shared across sessions.
  var globalBox = el("globalMemoryList");
  globalBox.innerHTML = "";
  var gRes = await fetch("/api/memories/global");
  var gMems = await gRes.json();
  if (!gMems.length) {
    globalBox.innerHTML = "<div class='memory-empty'>No global memories yet. Promote a fact from a chat to keep it everywhere.</div>";
  } else {
    gMems.forEach(function (m) {
      globalBox.appendChild(memoryItem(m, "global", false));
    });
  }
}

function memoryItem(m, scope, canPromote) {
  var item = document.createElement("div");
  item.className = "memory-item";
  var span = document.createElement("span");
  span.textContent = m.memory;
  var actions = document.createElement("div");
  actions.className = "actions";

  if (canPromote) {
    var promote = document.createElement("button");
    promote.className = "promote";
    promote.textContent = "Make global";
    promote.onclick = async function () {
      await fetch("/api/memories/promote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: m.memory })
      });
      promote.textContent = "Saved";
      setTimeout(refreshMemory, 1200);
    };
    actions.appendChild(promote);
  }

  var del = document.createElement("button");
  del.className = "forget";
  del.textContent = "Forget";
  del.onclick = async function () {
    await fetch("/api/memories/" + scope + "/" + m.id, { method: "DELETE" });
    refreshMemory();
  };
  actions.appendChild(del);

  item.appendChild(span);
  item.appendChild(actions);
  return item;
}

// --- Wiring --------------------------------------------------------------

el("sendBtn").onclick = send;
el("input").addEventListener("keydown", function (e) {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
});
el("input").addEventListener("input", function () {
  this.style.height = "auto";
  this.style.height = Math.min(this.scrollHeight, 200) + "px";
});
var modeOpts = document.querySelectorAll(".mode-opt");
for (var k = 0; k < modeOpts.length; k++) {
  modeOpts[k].onclick = function () {
    state.mode = this.dataset.mode;
    for (var j = 0; j < modeOpts.length; j++) modeOpts[j].classList.remove("active");
    this.classList.add("active");
  };
}

el("newChatBtn").onclick = newChat;
el("folderBtn").onclick = openFolderModal;
el("selectFolderBtn").onclick = selectFolder;
el("memoryBtn").onclick = openMemory;

var closers = document.querySelectorAll(".modal-close");
for (var i = 0; i < closers.length; i++) {
  closers[i].onclick = function () { el(this.dataset.close).classList.add("hidden"); };
}

loadChats();

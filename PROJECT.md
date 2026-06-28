# Code Genie — Project Description

An AI software factory with persistent memory. A web chat interface where an AI
agent plans tasks, reads and writes real files in a folder you choose, spawns
specialised subagents, pauses to ask you questions, and remembers facts about
you across sessions.

---

## 1. The intuitive picture

Think of Code Genie as a junior engineer that lives in your browser.

You give it a folder (your project) and tell it what you want in plain English.
Instead of replying with a wall of code you have to copy-paste, it actually:

- **Makes a plan** — a checklist you can watch tick off in real time.
- **Asks before assuming** — if your request is vague ("make a website"), it
  stops and asks the questions a good engineer would ask first.
- **Does the work** — it writes the files into your folder itself.
- **Brings in help** — for big chunks of work it spins up "subagents" (a
  Researcher, a Builder, a Reviewer) that work on a slice of the task and report
  back, so the main thread stays focused.
- **Remembers you** — preferences and facts ("I prefer FastAPI", "my name is
  Alex") are saved. Each chat has its own memory, and you can promote any fact to
  "global" so every future chat knows it.

Two safety dials:

- **Plan vs Auto** — in Plan mode it shows the plan and waits for your approval
  before touching any file. In Auto mode it just builds.
- **Memory on/off** — controls whether it recalls and stores facts for a turn.

The whole thing is themed around a genie: the lamp is the logo, the genie sits in
the corner. You make a wish; the genie builds it.

---

## 2. What it is built from (the three ideas)

Code Genie is a hands-on combination of three current agent concepts:

| Idea | Where it comes from | What it gives Code Genie |
|------|---------------------|--------------------------|
| **Deep agents** | LangChain's deepagents | Planning (todos), a virtual file system the agent operates, and subagents with isolated context |
| **Human in the loop** | LangGraph interrupts | The agent can pause mid-run, surface a question, and resume only after you answer |
| **Persistent memory** | Mem0 | Durable facts extracted from conversations, retrieved and injected on later turns |

None of these are bolted on — they are the core loop.

---

## 3. The technical architecture

### Stack

- **Backend:** Node.js + Express. Plain functions, no classes/decorators, minimal
  comments, no build step.
- **Frontend:** plain HTML / CSS / vanilla JS in `public/`. No framework, no
  bundler. Markdown rendered with `marked` from a CDN.
- **LLM:** SCX.ai, an OpenAI-compatible endpoint (`/v1/chat/completions`), model
  `coder`, called with streaming and tool calling.
- **Memory:** Mem0 cloud SDK (`mem0ai`) when `MEM0_API_KEY` is set, with a local
  LLM-extracted fact store as a fallback.
- **Persistence:** chats stored as JSON files on disk under `data/chats`.

### File map

```
server.js          Express app: routes, SSE streaming, the HITL pause/resume map
lib/scx.js         SCX client: streaming chat with tool calls + a plain helper
lib/agent.js       The agent loop: tool schemas, dispatch, subagents, plan gate
lib/tools.js       Filesystem tools, sandboxed to the selected folder
lib/memory.js      Mem0 cloud or local fallback: add / addFact / search / getAll / remove
lib/store.js       Chat persistence (list / get / save / delete)
lib/env.js         Tiny .env loader (avoids extra dependencies)
public/index.html  Layout: sidebar, chat, composer, modals, genie image
public/style.css   Midnight + lamp-gold + genie-blue theme
public/app.js      Chat UI, streaming parser, memory panel, folder browser, toggles
```

### The agent loop (lib/agent.js)

This is the heart. One "turn" runs `runLoop`, up to 25 steps:

1. Prepend a system prompt that sets the working style (plan first, write real
   files, delegate, ask when unsure) plus the project folder, any recalled
   memories, and the mode.
2. Call the model with the full tool list and stream the reply.
3. If the reply has **no tool calls**, that text is the final answer — done.
4. If it has **tool calls**, execute each and append the results, then loop.

Tools exposed to the model (OpenAI function-calling format):

- `list_dir`, `read_file`, `write_file`, `edit_file` — file operations, every
  path resolved inside the selected folder so the agent cannot escape it.
- `write_todos` — records the plan; surfaced to the UI as a live checklist.
- `ask_user` — the human-in-the-loop tool; pauses the run for a question.
- `spawn_agent` — runs a nested `runLoop` as a subagent with its own context;
  subagents cannot spawn further agents (no infinite recursion).

### Human in the loop (the pause/resume)

The same pattern as LangGraph's `interrupt()`:

1. The agent calls `ask_user(question)`.
2. The server's `askUser` returns a **Promise** and stores its resolver in a
   `pending` map keyed by a request id, then streams an `ask` event to the
   browser. The agent loop is now awaiting.
3. The browser shows the gold clarification card. You type an answer and
   `POST /api/answer`, which looks up the resolver and calls it.
4. The Promise resolves, the answer becomes the tool result, and the loop
   continues — all on the same still-open streamed response.

**Plan mode** adds a deterministic gate on top: before the first `write_file` or
`edit_file` of a turn, the loop fires an approval `ask_user` ("approve the plan
or tell me what to change"). A plain "yes" proceeds; anything else is fed back as
feedback so the model revises. Auto mode skips this gate.

### Streaming (server to browser)

`POST /api/chat` responds with `text/event-stream`. The server `emit`s typed
events as the turn progresses:

- `text` / `subtext` — assistant or subagent tokens
- `todos` — the current plan
- `agent` (`spawn` / `done`) — a subagent starting or finishing
- `file` — a write or edit happened
- `tool` — a read/list/approval activity line
- `ask` — a human-in-the-loop question (carries a `requestId`)
- `done` / `error`

The frontend reads the response body as a stream, splits on blank lines, parses
each `data:` line, and renders: assistant text re-rendered as markdown on every
delta, subagents shown as translucent blocks with their name, the plan as a
checklist, and questions as inline cards.

### Memory model (lib/memory.js + server scopes)

Two scopes, both backed by Mem0:

- **Session memory** — `s_<chatId>`: facts private to one chat. The chat's
  exchanges are added here automatically after each turn.
- **Global memory** — `global`: facts that apply everywhere.

On each turn (memory on), the server searches **both** scopes for facts relevant
to the message and injects them into the system prompt. After the turn it stores
the new exchange into the session scope. In the Memory panel you see both lists;
each session fact has a **Make global** button that promotes it (stored verbatim
under `global`), and any fact can be forgotten.

Mem0 itself does the heavy lifting: it uses an LLM to extract durable facts,
deduplicate/consolidate them, and rank them on semantic search. If no Mem0 key is
present, `lib/memory.js` mimics this locally by extracting facts with the same
SCX model and doing a keyword match.

### Robustness details

- The SCX stream can be closed by the provider mid-generation ("terminated").
  The client catches a dropped read and keeps what it received instead of failing
  the turn; truncated tool calls (incomplete JSON arguments) are discarded so a
  cut-off write cannot corrupt a file; the loop nudges itself to continue if a
  step produced nothing.
- `max_tokens` is capped to stay within SCX's output budget.
- Chat titles start as a placeholder and are replaced by a model-generated
  3–6 word summary after the first exchange.

---

## 4. End-to-end: what happens when you send a message

1. Browser `POST /api/chat` with the chat id, message, folder, mode, memory flag.
2. Server appends your message, searches global + session memory, and starts the
   agent loop, streaming events back.
3. The agent plans (`write_todos`), maybe asks a question (`ask_user`), in Plan
   mode waits for approval, then reads/writes files and possibly spawns
   subagents — every step streamed to the UI.
4. When the agent stops calling tools, its final text is the answer.
5. The server saves the chat, stores the exchange into session memory, generates
   a title on the first turn, and emits `done`.
6. The browser renders everything live; the sidebar updates with the new title.

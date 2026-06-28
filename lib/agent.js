// The Code Genie agent loop. It talks to SCX, runs tools, spawns subagents,
// and pauses to ask the user clarifying questions (human in the loop).
const scx = require("./scx");
const tools = require("./tools");

const MAX_STEPS = 25;

// Tool definitions handed to the model (OpenAI function-calling format).
function toolSchemas(allowSpawn) {
  const list = [
    {
      type: "function",
      function: {
        name: "list_dir",
        description: "List files and folders at a path inside the project folder.",
        parameters: {
          type: "object",
          properties: { path: { type: "string", description: "Relative path, '.' for root." } },
          required: ["path"]
        }
      }
    },
    {
      type: "function",
      function: {
        name: "read_file",
        description: "Read a file inside the project folder.",
        parameters: {
          type: "object",
          properties: { path: { type: "string" } },
          required: ["path"]
        }
      }
    },
    {
      type: "function",
      function: {
        name: "write_file",
        description: "Create or overwrite a file inside the project folder.",
        parameters: {
          type: "object",
          properties: { path: { type: "string" }, content: { type: "string" } },
          required: ["path", "content"]
        }
      }
    },
    {
      type: "function",
      function: {
        name: "edit_file",
        description: "Replace a snippet of text in an existing file.",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string" },
            old_text: { type: "string" },
            new_text: { type: "string" }
          },
          required: ["path", "old_text", "new_text"]
        }
      }
    },
    {
      type: "function",
      function: {
        name: "write_todos",
        description: "Record or update the task plan so the user can follow along.",
        parameters: {
          type: "object",
          properties: {
            todos: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  task: { type: "string" },
                  status: { type: "string", enum: ["pending", "in_progress", "completed"] }
                },
                required: ["task", "status"]
              }
            }
          },
          required: ["todos"]
        }
      }
    },
    {
      type: "function",
      function: {
        name: "ask_user",
        description: "Pause and ask the user a clarifying question when requirements " +
          "are ambiguous. Use this before making big assumptions.",
        parameters: {
          type: "object",
          properties: { question: { type: "string" } },
          required: ["question"]
        }
      }
    }
  ];

  if (allowSpawn) {
    list.push({
      type: "function",
      function: {
        name: "spawn_agent",
        description: "Delegate a focused subtask to a specialised subagent that works " +
          "independently and reports back. Good for research, a self-contained module, " +
          "or review.",
        parameters: {
          type: "object",
          properties: {
            name: { type: "string", description: "Short role name, e.g. Researcher, Builder, Reviewer." },
            instructions: { type: "string", description: "What the subagent should do." }
          },
          required: ["name", "instructions"]
        }
      }
    });
  }
  return list;
}

function systemPrompt(folder, memoryContext, isSub, subName, mode) {
  let p = "";
  if (isSub) {
    p += "You are " + subName + ", a focused subagent inside Code Genie. " +
      "Complete the task you are given and report a concise result. You may use file tools.\n";
  } else {
    p += "You are Code Genie, an expert software engineering agent.\n" +
      "Working style (always follow this):\n" +
      "1. For any task with more than one step, FIRST call write_todos to lay out the plan, " +
      "then update it as you go (mark items in_progress and completed). Make todos " +
      "concrete and specific: name the actual files to create and the real sections, " +
      "components, or functions each step covers (for example 'Build index.html: hero, " +
      "projects grid, contact form' rather than 'Create HTML structure'). Avoid vague " +
      "steps like 'add styling' or 'test the website'.\n" +
      "2. Use the file tools (list_dir, read_file, write_file, edit_file) to actually build " +
      "things in the user's selected folder. Do not just describe code, write the files.\n" +
      "3. Delegate focused, self-contained subtasks to subagents with spawn_agent " +
      "(for example a Researcher, a Builder, or a Reviewer) so heavy work runs in isolation.\n" +
      "4. When requirements are ambiguous, call ask_user instead of guessing.\n" +
      "Use Markdown in your replies. Be concise and never use emojis.\n";
  }
  if (folder) p += "\nProject folder: " + folder + "\n";
  else p += "\nNo folder is selected yet. If the task needs files, ask the user to pick one.\n";
  if (!isSub && mode === "plan") {
    p += "\nYou are in PLAN mode. First lay out the plan with write_todos, then wait for " +
      "the user to approve before you write or edit any files.\n";
  }
  if (memoryContext) p += "\nWhat you remember about this user:\n" + memoryContext + "\n";
  return p;
}

function parseArgs(raw) {
  try { return JSON.parse(raw || "{}"); } catch (e) { return {}; }
}

// Run a single agent (main or subagent) to completion.
async function runLoop(opts) {
  const messages = opts.messages;
  const folder = opts.folder;
  const emit = opts.emit;
  const askUser = opts.askUser;
  const isSub = opts.isSub;
  const subName = opts.subName;
  const mode = opts.mode || "auto";
  const allowSpawn = !isSub;

  // In plan mode the main agent must get approval before its first file change.
  let approved = isSub || mode !== "plan";

  messages.unshift({ role: "system", content: systemPrompt(folder, opts.memoryContext, isSub, subName, mode) });

  let finalText = "";

  for (let step = 0; step < MAX_STEPS; step++) {
    function onDelta(text) {
      emit({ type: isSub ? "subtext" : "text", name: subName, text: text });
    }

    let reply;
    try {
      reply = await scx.chatStream(messages, toolSchemas(allowSpawn), onDelta);
    } catch (e) {
      emit({ type: "tool", name: "retry", label: "connection dropped, retrying" });
      reply = { content: "", tool_calls: [] };
    }

    // If the stream dropped before producing anything, nudge the model to
    // continue instead of ending the run.
    if (!reply.content && !reply.tool_calls.length) {
      messages.push({ role: "user", content: "(continue)" });
      continue;
    }

    // No tool calls means the agent is done talking.
    if (!reply.tool_calls.length) {
      finalText = reply.content;
      messages.push({ role: "assistant", content: reply.content });
      break;
    }

    messages.push({ role: "assistant", content: reply.content || "", tool_calls: reply.tool_calls });

    // Plan mode: pause for approval before the first write or edit.
    if (!approved) {
      const wantsWrite = reply.tool_calls.some(function (c) {
        return c.function.name === "write_file" || c.function.name === "edit_file";
      });
      if (wantsWrite) {
        emit({ type: "tool", name: "approval", label: "waiting for plan approval" });
        const answer = await askUser(
          "Here is my plan above. Approve it so I can start making changes, " +
          "or tell me what to adjust.");
        approved = true;
        const lower = answer.trim().toLowerCase();
        const isYes = lower === "y" || lower === "yes" || lower === "ok" ||
          lower.startsWith("approve") || lower.startsWith("proceed") ||
          lower.startsWith("go") || lower.startsWith("sure") || lower.startsWith("yep");
        if (!isYes) {
          // Not a plain yes: send the feedback back and let the model revise.
          for (const call of reply.tool_calls) {
            messages.push({
              role: "tool",
              tool_call_id: call.id,
              content: "Plan not approved as-is. User feedback: " + answer +
                ". Revise the plan and continue."
            });
          }
          continue;
        }
      }
    }

    for (const call of reply.tool_calls) {
      const name = call.function.name;
      const args = parseArgs(call.function.arguments);
      let result = "";

      try {
        if (name === "list_dir") {
          if (!folder) result = "No folder selected. Ask the user to pick one.";
          else result = tools.listDir(folder, args.path);
        } else if (name === "read_file") {
          if (!folder) result = "No folder selected.";
          else result = tools.readFile(folder, args.path);
        } else if (name === "write_file") {
          if (!folder) result = "No folder selected.";
          else {
            result = tools.writeFile(folder, args.path, args.content);
            emit({ type: "file", action: "write", path: args.path });
          }
        } else if (name === "edit_file") {
          if (!folder) result = "No folder selected.";
          else {
            result = tools.editFile(folder, args.path, args.old_text, args.new_text);
            emit({ type: "file", action: "edit", path: args.path });
          }
        } else if (name === "write_todos") {
          emit({ type: "todos", todos: args.todos || [] });
          result = "Plan updated.";
        } else if (name === "ask_user") {
          emit({ type: "tool", name: "ask_user", label: "Asking for clarification" });
          const answer = await askUser(args.question);
          result = "User answered: " + answer;
        } else if (name === "spawn_agent") {
          result = await runSubagent(args.name, args.instructions, folder, emit, askUser);
        } else {
          result = "Unknown tool: " + name;
        }
      } catch (e) {
        result = "Error: " + e.message;
      }

      // Only emit a generic activity line for reads/lists. Writes and edits
      // already report themselves via the "file" event, and todos/ask/spawn
      // have their own events.
      if (name === "read_file" || name === "list_dir") {
        emit({ type: "tool", name: name, label: name + " " + (args.path || "") });
      }

      messages.push({ role: "tool", tool_call_id: call.id, content: String(result) });
    }
  }

  return finalText;
}

async function runSubagent(name, instructions, folder, emit, askUser) {
  emit({ type: "agent", phase: "spawn", name: name, instructions: instructions });
  const messages = [{ role: "user", content: instructions }];
  const text = await runLoop({
    messages: messages,
    folder: folder,
    emit: emit,
    askUser: askUser,
    isSub: true,
    subName: name,
    memoryContext: ""
  });
  emit({ type: "agent", phase: "done", name: name });
  return name + " reported: " + text;
}

// Public entry point used by the server for the main agent turn.
async function run(opts) {
  return runLoop({
    messages: opts.messages,
    folder: opts.folder,
    emit: opts.emit,
    askUser: opts.askUser,
    memoryContext: opts.memoryContext,
    mode: opts.mode,
    isSub: false,
    subName: ""
  });
}

module.exports = { run };

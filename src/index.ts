import { Agent, callable, routeAgentRequest } from "agents";

// ─── Types ────────────────────────────────────────────────────────────────────

type Priority = "high" | "medium" | "low";

interface Task {
  id: string;
  text: string;
  priority: Priority;
  dueDate: string;
  completed: boolean;
  completedOn?: string;
  createdAt: string;
}

type TaskDict = Record<string, Task[]>;

interface Message {
  role: "user" | "assistant";
  content: string;
}

interface Session {
  id: string;
  name: string;
  messages: Message[];
  createdAt: string;
}

interface BriefingState {
  userName: string;
  sessions: Session[];
  tasks: TaskDict;
  checkInDates: string[];
}

// DurableObjectNamespace without type param avoids the circular reference
// (BriefingAgent extends Agent<Env,...> while Env references BriefingAgent).
interface Env {
  BRIEFING_AGENT: DurableObjectNamespace;
  AI: Ai;
  ASSETS: Fetcher;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function today(): string { return new Date().toISOString().split("T")[0]; }
function tomorrow(): string {
  const d = new Date(); d.setDate(d.getDate() + 1);
  return d.toISOString().split("T")[0];
}

/** Returns a human-readable date reference block for the system prompt, e.g.:
 *  Today (Monday) = 2026-04-20
 *  Tuesday        = 2026-04-21
 *  Wednesday      = 2026-04-22
 *  ...
 *  Next Monday    = 2026-04-27
 */
function weekDateContext(): string {
  const DAY_NAMES = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
  const base = new Date();
  const todayName = DAY_NAMES[base.getDay()];
  const lines: string[] = [`Today (${todayName}) = ${base.toISOString().split("T")[0]}`];
  for (let i = 1; i <= 7; i++) {
    const d = new Date(base);
    d.setDate(base.getDate() + i);
    const name = DAY_NAMES[d.getDay()];
    const label = i === 7 ? `Next ${name}` : name;
    lines.push(`${label.padEnd(15)}= ${d.toISOString().split("T")[0]}`);
  }
  return lines.join("\n");
}
function shortId(): string { return Math.random().toString(36).slice(2, 7); }

function calcStreak(dates: string[]): number {
  if (!dates.length) return 0;
  const unique = [...new Set(dates)].sort().reverse();
  let streak = 0, cursor = today();
  for (const d of unique) {
    if (d === cursor) {
      streak++;
      const dt = new Date(cursor);
      dt.setDate(dt.getDate() - 1);
      cursor = dt.toISOString().split("T")[0];
    } else break;
  }
  return streak;
}

function allTasks(td: TaskDict): Task[] {
  return Object.values(td).flat();
}

const KNOWN_TOOLS = ["add_task", "bulk_add_tasks", "complete_task", "delete_task", "edit_task", "list_tasks", "get_briefing", "set_name"];

// Parses tool calls the model emitted as plain text instead of structured tool_calls.
// Handles JSON format AND Python-style calls like: add_task('buy milk', '2026-04-20', 'medium')
function parseTextToolCalls(text: string): Array<{ name: string; args: Record<string, any> }> {
  if (!text) return [];
  const t = text.trim();

  // ── JSON format: {"name":"add_task","arguments":{...}} ──────────────────────
  if (t.startsWith("{") || t.startsWith("[")) {
    const calls: Array<{ name: string; args: Record<string, any> }> = [];
    const segments = t.split(/\}\s*[;,]?\s*\{/);
    for (let seg of segments) {
      seg = seg.trim();
      if (!seg.startsWith("{")) seg = "{" + seg;
      if (!seg.endsWith("}")) seg = seg + "}";
      try {
        const obj = JSON.parse(seg);
        const name: string | undefined = obj.name ?? obj.function?.name;
        const rawArgs = obj.arguments ?? obj.function?.arguments;
        if (name && KNOWN_TOOLS.includes(name) && rawArgs) {
          calls.push({ name, args: typeof rawArgs === "string" ? JSON.parse(rawArgs) : rawArgs });
        }
      } catch { /* skip */ }
    }
    if (calls.length) return calls;
  }

  // ── Bare no-arg tool name: "list_tasks" or "get_briefing" ───────────────────
  if (KNOWN_TOOLS.includes(t)) return [{ name: t, args: {} }];

  // ── Python-style call: add_task('buy milk', '2026-04-20', 'medium') ─────────
  for (const toolName of KNOWN_TOOLS) {
    if (!t.startsWith(toolName + "(")) continue;
    const inner = t.slice(toolName.length + 1, t.lastIndexOf(")"));
    // Extract all quoted strings and bare values
    const vals: string[] = [];
    const re = /['"]([^'"]*)['"]/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(inner)) !== null) vals.push(m[1]);

    if (toolName === "add_task" && vals.length >= 1) {
      const text_  = vals[0];
      const date   = vals.find(v => /^\d{4}-\d{2}-\d{2}$/.test(v)) ?? today();
      const prio   = (vals.find(v => ["high","medium","low"].includes(v)) ?? "medium") as Priority;
      return [{ name: "add_task", args: { text: text_, priority: prio, dueDate: date } }];
    }
    if ((toolName === "complete_task" || toolName === "delete_task") && vals.length >= 1) {
      return [{ name: toolName, args: { id: vals[0] } }];
    }
    if (toolName === "set_name" && vals.length >= 1) {
      return [{ name: "set_name", args: { name: vals[0] } }];
    }
    // For other tools with args just return no-op so the loop can continue
  }

  return [];
}

function looksLikeToolCalls(text: string): boolean {
  if (!text) return false;
  const t = text.trim();
  // JSON-wrapped tool call
  if ((t.startsWith("{") || t.startsWith("[")) && t.includes('"name"') &&
      (t.includes('"arguments"') || t.includes('"function"'))) return true;
  // Bare tool name or Python-style call
  return KNOWN_TOOLS.some(name => t === name || t.startsWith(name + "("));
}

// Returns true if a string looks like raw tool call syntax that shouldn't be
// shown to the user or stored in session history.
function isRawToolCallText(text: string): boolean {
  return looksLikeToolCalls(text);
}

// ─── Tool Definitions (sent to the LLM) ──────────────────────────────────────

const TOOLS = [
  {
    type: "function",
    function: {
      name: "add_task",
      description:
        "Add a new task. Call this whenever the user mentions anything they need to do, buy, finish, study, fix, eat, watch, play, or complete — even without the word task.",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string", description: "The task description written naturally" },
          priority: { type: "string", enum: ["high", "medium", "low"], description: "Priority inferred from context, default medium" },
          dueDate: { type: "string", description: "Due date YYYY-MM-DD. Infer from today/tomorrow/this weekend etc. Default to today." },
        },
        required: ["text", "priority", "dueDate"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "complete_task",
      description: "Mark a task as completed by its ID",
      parameters: {
        type: "object",
        properties: { id: { type: "string", description: "The task ID" } },
        required: ["id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "delete_task",
      description: "Delete a task permanently by its ID",
      parameters: {
        type: "object",
        properties: { id: { type: "string", description: "The task ID to delete" } },
        required: ["id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_tasks",
      description: "Get all active tasks grouped by due date",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "get_briefing",
      description: "Generate a daily briefing with streak, overdue, today's tasks, and motivation",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "edit_task",
      description: "Edit an existing task — change its text, priority, or due date. Use list_tasks first to get the task ID if you don't have it. Call this when the user wants to update, change, move, reschedule, or rename a task.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", description: "The task ID to edit" },
          text: { type: "string", description: "New task description (omit to keep unchanged)" },
          priority: { type: "string", enum: ["high", "medium", "low"], description: "New priority (omit to keep unchanged)" },
          dueDate: { type: "string", description: "New due date YYYY-MM-DD (omit to keep unchanged)" },
        },
        required: ["id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "bulk_add_tasks",
      description:
        "Add multiple tasks at once. Use this whenever the user pastes a paragraph, list, brain-dump, or description containing more than one thing to do. Extract every actionable item — do not merge them.",
      parameters: {
        type: "object",
        properties: {
          tasks: {
            type: "array",
            description: "Array of tasks to add",
            items: {
              type: "object",
              properties: {
                text:     { type: "string", description: "Task description" },
                priority: { type: "string", enum: ["high", "medium", "low"] },
                dueDate:  { type: "string", description: "Due date YYYY-MM-DD. Default to today if unclear." },
              },
              required: ["text", "priority", "dueDate"],
            },
          },
        },
        required: ["tasks"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "set_name",
      description: "Set the user's name",
      parameters: {
        type: "object",
        properties: { name: { type: "string", description: "The user's name" } },
        required: ["name"],
      },
    },
  },
];

// ─── Agent ────────────────────────────────────────────────────────────────────

export class BriefingAgent extends Agent<Env, BriefingState> {
  // Default state — Agent SDK persists this to SQLite automatically.
  initialState: BriefingState = {
    userName: "friend",
    sessions: [],
    tasks: {},
    checkInDates: [],
  };

  // Called once when the agent first starts (and on every cold start).
  // Safe to call schedule() here — the SDK deduplicates recurring schedules.
  async onStart() {
    // Send a daily reminder to check in at 9 AM every day.
    this.schedule("0 9 * * *", "scheduledDailyReminder");
  }

  // Scheduled method — called by the agents SDK at the scheduled time.
  async scheduledDailyReminder() {
    const draft: BriefingState = JSON.parse(JSON.stringify(this.state));
    const data = JSON.parse(this.draftGetBriefing(draft));
    console.log(
      `[${this.state.userName}] Daily reminder — streak: ${data.streak}, ` +
      `overdue: ${data.overdue.length}, today: ${data.dueToday.length}`
    );
  }

  // ── Tool execution (all methods operate on a mutable `draft` — never call
  //    setState directly so we can do ONE setState at the end of chat) ──────────

  private draftAddTask(draft: BriefingState, text: string, priority: Priority, dueDate: string): string {
    if (dueDate === "today" || !dueDate) dueDate = today();
    if (dueDate === "tomorrow") dueDate = tomorrow();
    const task: Task = { id: shortId(), text, priority, dueDate, completed: false, createdAt: today() };
    if (!draft.tasks[dueDate]) draft.tasks[dueDate] = [];
    draft.tasks[dueDate].push(task);
    return JSON.stringify({ success: true, task });
  }

  private draftCompleteTask(draft: BriefingState, id: string): string {
    for (const date of Object.keys(draft.tasks)) {
      const idx = draft.tasks[date].findIndex(t => t.id === id);
      if (idx !== -1) {
        draft.tasks[date][idx] = { ...draft.tasks[date][idx], completed: true, completedOn: today() };
        return JSON.stringify({ success: true });
      }
    }
    return JSON.stringify({ success: false, error: "Task not found" });
  }

  private draftEditTask(draft: BriefingState, id: string, text?: string, priority?: Priority, dueDate?: string): string {
    for (const date of Object.keys(draft.tasks)) {
      const idx = draft.tasks[date].findIndex(t => t.id === id);
      if (idx === -1) continue;
      const original = draft.tasks[date][idx];
      const newDueDate = dueDate === "today" ? today()
        : dueDate === "tomorrow" ? tomorrow()
        : (dueDate ?? original.dueDate);
      const updated: Task = { ...original, text: text ?? original.text, priority: priority ?? original.priority, dueDate: newDueDate };
      if (newDueDate !== date) {
        draft.tasks[date].splice(idx, 1);
        if (draft.tasks[date].length === 0) delete draft.tasks[date];
        if (!draft.tasks[newDueDate]) draft.tasks[newDueDate] = [];
        draft.tasks[newDueDate].push(updated);
      } else {
        draft.tasks[date][idx] = updated;
      }
      return JSON.stringify({ success: true, task: updated });
    }
    return JSON.stringify({ success: false, error: "Task not found" });
  }

  private draftDeleteTask(draft: BriefingState, id: string): string {
    for (const date of Object.keys(draft.tasks)) {
      const idx = draft.tasks[date].findIndex(t => t.id === id);
      if (idx !== -1) {
        draft.tasks[date].splice(idx, 1);
        if (draft.tasks[date].length === 0) delete draft.tasks[date];
        return JSON.stringify({ success: true });
      }
    }
    return JSON.stringify({ success: false, error: "Task not found" });
  }

  private draftListTasks(draft: BriefingState): string {
    const active = allTasks(draft.tasks).filter(t => !t.completed);
    const grouped: Record<string, Task[]> = {};
    for (const t of active) {
      if (!grouped[t.dueDate]) grouped[t.dueDate] = [];
      grouped[t.dueDate].push(t);
    }
    return JSON.stringify({ tasks: grouped, total: active.length });
  }

  private draftGetBriefing(draft: BriefingState): string {
    const active = allTasks(draft.tasks).filter(t => !t.completed);
    return JSON.stringify({
      streak: calcStreak(draft.checkInDates),
      overdue: active.filter(t => t.dueDate < today()),
      dueToday: active.filter(t => t.dueDate === today()),
      upcoming: active.filter(t => t.dueDate > today()),
      userName: draft.userName,
    });
  }

  private executeTool(draft: BriefingState, name: string, args: Record<string, any>): string {
    switch (name) {
      case "add_task":       return this.draftAddTask(draft, args.text, args.priority, args.dueDate);
      case "bulk_add_tasks": {
        let raw = args.tasks ?? [];
        if (typeof raw === "string") { try { raw = JSON.parse(raw); } catch { raw = []; } }
        if (!Array.isArray(raw)) raw = Object.values(raw);
        const items: Array<{ text: string; priority: string; dueDate: string }> = raw;
        const ids = items.map(t => this.draftAddTask(draft, t.text, t.priority as Priority, t.dueDate));
        return JSON.stringify({ added: ids.length, ids });
      }
      case "complete_task":  return this.draftCompleteTask(draft, args.id);
      case "delete_task":    return this.draftDeleteTask(draft, args.id);
      case "edit_task":      return this.draftEditTask(draft, args.id, args.text, args.priority, args.dueDate);
      case "list_tasks":     return this.draftListTasks(draft);
      case "get_briefing":   return this.draftGetBriefing(draft);
      case "set_name":       draft.userName = args.name; return JSON.stringify({ success: true, name: args.name });
      default:               return JSON.stringify({ error: "Unknown tool" });
    }
  }

  // Still needed for the public completeTask / deleteTask / editTask / clearAllTasks DO methods
  // (called directly from the fetch handler, not through chat).
  private applyAndSave(fn: (draft: BriefingState) => void) {
    const draft: BriefingState = JSON.parse(JSON.stringify(this.state));
    fn(draft);
    this.setState(draft);
  }

  // ── Public methods — called via DO RPC from the worker fetch handler ─────────

  async chat(sessionId: string, userMessage: string): Promise<string> {
    // Deep-copy current state into a draft. All mutations happen here.
    // We call setState exactly ONCE at the end so no update overwrites another.
    const draft: BriefingState = JSON.parse(JSON.stringify(this.state));

    // Record check-in on the draft
    const t = today();
    if (!draft.checkInDates.includes(t)) draft.checkInDates.push(t);

    // Find or create session in the draft
    let session = draft.sessions.find(s => s.id === sessionId);
    if (!session) {
      session = { id: sessionId, name: "Chat", messages: [], createdAt: today() };
      draft.sessions.push(session);
    }

    // Keep rolling window to bound token usage
    if (session.messages.length > 30) session.messages = session.messages.slice(-30);

    session.messages.push({ role: "user", content: userMessage });

    const system = `You are a smart personal productivity assistant for ${draft.userName}.

DATE REFERENCE (use these exact dates when the user says day names):
${weekDateContext()}

You have tools to manage tasks and generate briefings.
Understand the user's intent from natural language and act on it.
If the user describes a single thing to do, call add_task.
If the user sends a paragraph, list, brain-dump, or describes multiple things to do at once, call bulk_add_tasks with ALL of them in one shot — extract every actionable item individually, do not merge them.
If no due date is mentioned, use today. If no priority is clear, use medium.
Never refuse. Always interpret charitably. Be friendly and concise.

IMPORTANT RULES:
- Tasks are flat — there are NO subtasks, sub-items, or nested tasks. Every task is top-level.
- Never claim you added a subtask or nested something under another task. Just add it as a regular task.
- When editing a task, call list_tasks first if you need IDs, then call edit_task with the correct ID.
- Only call one tool per response turn.
- NEVER write tool names or function calls as plain text (e.g. do NOT write "add_task(...)" or "list_tasks" in your reply). Use the tools API only. Your reply to the user must always be a natural language sentence.`;

    let messages: any[] = [
      { role: "system", content: system },
      ...session.messages.slice(-10),
    ];

    let finalReply = "";
    let iterations = 0;
    const MAX_ITERATIONS = 5;
    const toolsExecuted: string[] = [];
    let lastAddedTask: Task | null = null;

    while (iterations < MAX_ITERATIONS) {
      iterations++;

      // Only offer tools on the first call. Once tools have been executed,
      // drop them from the next call so the model is forced to give a text
      // reply instead of calling the same tool again (llama-3.1-8b tends to
      // repeat tool calls indefinitely if tools remain in scope).
      const response = await this.env.AI.run(
        "@cf/meta/llama-3.1-8b-instruct" as any,
        { messages, tools: toolsExecuted.length === 0 ? TOOLS : undefined, max_tokens: 600 } as any
      );

      const raw = response as any;

      if (raw.tool_calls && raw.tool_calls.length > 0) {
        messages.push({ role: "assistant", content: raw.response || "", tool_calls: raw.tool_calls });

        for (const toolCall of raw.tool_calls) {
          // Handle both {function:{name,arguments}} and flat {name,arguments} shapes
          const fnName: string | undefined = toolCall?.function?.name ?? toolCall?.name;
          const rawArgs = toolCall?.function?.arguments ?? toolCall?.arguments;

          let result: string;
          if (!fnName) {
            result = JSON.stringify({ error: "Missing tool name" });
          } else if (!rawArgs) {
            result = JSON.stringify({ error: "No arguments provided" });
            toolsExecuted.push(fnName);
          } else {
            const args = typeof rawArgs === "string" ? JSON.parse(rawArgs) : rawArgs;
            result = this.executeTool(draft, fnName, args);
            if (fnName === "add_task") {
              const parsed = JSON.parse(result);
              if (parsed.success) lastAddedTask = parsed.task;
            }
            toolsExecuted.push(fnName);
          }

          messages.push({ role: "tool", tool_call_id: toolCall.id || "0", content: result });
        }
      } else if (looksLikeToolCalls(raw.response)) {
        // Model printed tool calls as plain text — parse, execute, then stop.
        const textCalls = parseTextToolCalls(raw.response);
        if (textCalls.length === 0) { finalReply = raw.response; break; }
        for (const { name, args } of textCalls) {
          const result = this.executeTool(draft, name, args);
          if (name === "add_task") {
            const parsed = JSON.parse(result);
            if (parsed.success) lastAddedTask = parsed.task;
          }
          toolsExecuted.push(name);
        }
        break; // fallback reply block below handles the confirmation message
      } else {
        finalReply = raw.response || "";
        break;
      }
    }

    // Build a fallback reply when the LLM never produced a text response
    if (!finalReply && toolsExecuted.length > 0) {
      if (toolsExecuted.includes("add_task")) {
        finalReply = lastAddedTask
          ? `Got it! I've added "${lastAddedTask.text}" to your tasks for ${lastAddedTask.dueDate} (${lastAddedTask.priority} priority).`
          : "Task added!";
      } else if (toolsExecuted.includes("complete_task")) {
        finalReply = "Task marked as complete!";
      } else if (toolsExecuted.includes("edit_task")) {
        finalReply = "Task updated!";
      } else if (toolsExecuted.includes("get_briefing")) {
        const briefing = JSON.parse(this.draftGetBriefing(draft));
        finalReply = `Here's your briefing! You're on a ${briefing.streak}-day streak. ` +
          `Overdue: ${briefing.overdue.length}. Due today: ${briefing.dueToday.length}. Upcoming: ${briefing.upcoming.length}.`;
      } else {
        finalReply = "Done!";
      }
    }

    if (!finalReply) finalReply = "How can I help?";

    // Never store raw tool call syntax in history — it poisons future context.
    const safeReply = isRawToolCallText(finalReply) ? "Done!" : finalReply;
    session.messages.push({ role: "assistant", content: safeReply });

    // ONE setState with the fully-updated draft — tasks + sessions + checkInDates all together.
    this.setState(draft);

    return finalReply;
  }

  async createSession(name: string): Promise<Session> {
    const session: Session = { id: shortId(), name, messages: [], createdAt: today() };
    this.setState({ ...this.state, sessions: [...this.state.sessions, session] });
    return session;
  }

  async deleteSession(sessionId: string): Promise<void> {
    this.setState({
      ...this.state,
      sessions: this.state.sessions.filter(s => s.id !== sessionId),
    });
  }

  async clearSession(sessionId: string): Promise<void> {
    this.setState({
      ...this.state,
      sessions: this.state.sessions.map(s =>
        s.id === sessionId ? { ...s, messages: [] } : s
      ),
    });
  }

  async deleteTask(id: string): Promise<void> {
    this.applyAndSave(d => this.draftDeleteTask(d, id));
  }

  async completeTask(id: string): Promise<void> {
    this.applyAndSave(d => this.draftCompleteTask(d, id));
  }

  async editTask(id: string, text?: string, priority?: Priority, dueDate?: string): Promise<void> {
    this.applyAndSave(d => this.draftEditTask(d, id, text, priority, dueDate));
  }

  async clearAllTasks(): Promise<void> {
    this.applyAndSave(d => { d.tasks = {}; });
  }

  // ── fetch override — handles our REST API routes inside the DO so that
  //    this.name is always set (via routeAgentRequest) before setState fires ────
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // Strip the agent-routing prefix so we can match clean paths like "/api/chat"
    const path = url.pathname.replace(/^\/agents\/[^/]+\/[^/]+/, "");

    if (path.startsWith("/api/")) {
      try {
        if (path === "/api/state") {
          return Response.json(this.state);
        }
        if (path === "/api/chat" && request.method === "POST") {
          const { sessionId, message } = await request.json<{ sessionId: string; message: string }>();
          const reply = await this.chat(sessionId, message);
          return Response.json({ reply });
        }
        if (path === "/api/session/create" && request.method === "POST") {
          const { name } = await request.json<{ name: string }>();
          return Response.json(await this.createSession(name));
        }
        if (path === "/api/session/delete" && request.method === "POST") {
          const { sessionId } = await request.json<{ sessionId: string }>();
          await this.deleteSession(sessionId);
          return Response.json({ ok: true });
        }
        if (path === "/api/session/clear" && request.method === "POST") {
          const { sessionId } = await request.json<{ sessionId: string }>();
          await this.clearSession(sessionId);
          return Response.json({ ok: true });
        }
        if (path === "/api/tasks/clear" && request.method === "POST") {
          await this.clearAllTasks();
          return Response.json({ ok: true });
        }
        if (path === "/api/task/delete" && request.method === "POST") {
          const { id } = await request.json<{ id: string }>();
          await this.deleteTask(id);
          return Response.json({ ok: true });
        }
        if (path === "/api/task/complete" && request.method === "POST") {
          const { id } = await request.json<{ id: string }>();
          await this.completeTask(id);
          return Response.json({ ok: true });
        }
        if (path === "/api/task/edit" && request.method === "POST") {
          const body = await request.json<{ id: string; text?: string; priority?: string; dueDate?: string }>();
          await this.editTask(body.id, body.text, body.priority as Priority | undefined, body.dueDate);
          return Response.json({ ok: true });
        }
        return new Response("Not found", { status: 404 });
      } catch (err: any) {
        console.error("[api error]", err);
        return Response.json({ error: err?.message ?? "Internal error" }, { status: 500 });
      }
    }

    // Delegate everything else (WebSocket, agents protocol) to the SDK
    return super.fetch(request);
  }
}

// ─── Worker entry point ───────────────────────────────────────────────────────

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/api/")) {
      // Rewrite /api/... → /agents/briefing-agent/user-default/api/...
      // so routeAgentRequest initialises the agent (sets this.name) before
      // any setState call — required by the agents SDK.
      const rewritten = new Request(
        request.url.replace(url.pathname, `/agents/briefing-agent/user-default${url.pathname}`),
        request
      );
      return (await routeAgentRequest(rewritten, env)) ?? new Response("Not found", { status: 404 });
    }

    return (await routeAgentRequest(request, env)) ?? env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;

# AI Prompts Used During Development

This project was built with the assistance of [Cursor](https://cursor.sh/) (Claude Sonnet). Below are the key prompts and questions used throughout development, roughly in chronological order.

---

## 1. Initial Bug Triage

**Prompt:**
> "don't look at the venv files they are env files. The code isn't working as intended look at index.ts, index.html and workforce files. rest all not needed I think. do u see bugs? tasks are not being added as intended"

**What it produced:**
- Identified five separate bugs: missing `renderSessions()` call after state refresh, `renderLog()` reading non-existent `appState.dailyLogs`, silent tool execution skips when LLM returned `null` arguments, dead code in `sendMsg()`, and an incorrect "latest task" reference.
- Fixed all five bugs across `index.ts` and `index.html`.

---

## 2. Migrating to the Cloudflare Agents SDK

**Prompt:**
> "I want to do something like this for an assignment" *(sharing the LunchAgent example using `@callable()`, `onStart()`, `setState()`)*

**What it produced:**
- Refactored `BriefingAgent` to extend `Agent<Env, BriefingState>` from the `agents` SDK
- Replaced manual `ctx.storage.get/put` with `initialState` + `this.setState()`
- Added `onStart()` with a cron schedule for daily reminders
- Updated `tsconfig.json` to remove `experimentalDecorators` (incompatible with the new TC39 decorator API used by `@callable`)
- Updated `worker-configuration.d.ts` to break a circular type reference

---

## 3. Fixing the SQLite Migration Error

**Prompt:**
> *(pasting the error)*  `SqlError: This Durable Object is not backed by SQLite storage`

**What it produced:**
- Explained that an already-deployed non-SQLite Durable Object class cannot be converted in-place
- Added `v2` (`deleted_classes`) and `v3` (`new_sqlite_classes`) migrations to `wrangler.jsonc` to delete and recreate the class

---

## 4. Fixing Duplicate Task Adds

**Prompt:**
> "everything is getting added 5 times"

**What it produced:**
- Identified that the LLM was re-calling `add_task` on every loop iteration because `TOOLS` was always passed
- Changed tool invocation to `tools: toolsExecuted.length === 0 ? TOOLS : undefined` so tools are only offered on the first turn

---

## 5. Fixing LLM Context Issues (stale replies, hallucinated subtasks)

**Prompt:**
> "LLM not having context" / "responding to old messages"

**What it produced:**
- Implemented `isRawToolCallText()` to detect when the LLM emitted raw tool call syntax as its reply text
- Replaced raw tool syntax in `session.messages` with `"Done!"` to prevent poisoning future context
- Strengthened system prompt rules: no subtasks, no plain-text tool calls, only natural language replies

---

## 6. Fixing Tasks Not Appearing in the Sidebar

**Prompt:**
> "tasks are not showing up in the sidebar after being added"

**What it produced:**
- Identified that the Agents SDK batches `setState` calls per request, so intermediate calls were being overwritten by the final one
- Refactored `chat()` to use a single `draft: BriefingState` deep-copy, mutated by all tool executions, with one `this.setState(draft)` at the very end
- Added `applyAndSave()` helper for direct DO methods (`completeTask`, `deleteTask`, etc.) using the same pattern

---

## 7. Fixing the `this.name` / setState Error

**Prompt:**
> *(pasting the error)* `Error: Attempting to read .name on BriefingAgent before it was set`

**What it produced:**
- Explained that `setState` internally reads `this.name` (the agent's string ID), which is only initialised when requests go through `routeAgentRequest`
- Direct DO RPC calls bypass that setup, so `this.name` was always undefined
- Fixed by: moving all API route handlers into a `fetch()` override on `BriefingAgent`, and rewriting `/api/*` paths in the worker to `/agents/briefing-agent/user-default/api/*` so `routeAgentRequest` initialises the agent before any handler runs

---

## 8. Bulk Task Extraction from a Paragraph

**Prompt:**
> "can my code extract tasks from a paragraph?"

**What it produced:**
- Added a `bulk_add_tasks` tool with an array parameter so the LLM can extract all actionable items from a paragraph in a single tool call
- Updated the system prompt to instruct the LLM to use `bulk_add_tasks` for multi-item messages vs `add_task` for single items
- Added defensive argument normalisation (handles JSON strings, plain objects, and arrays)

---

## 9. Precise Day-Name to Date Resolution

**Prompt:**
> "when it said 'Friday meeting' we should increment the day right"

**What it produced:**
- Added `weekDateContext()` helper that generates an explicit Mon → Next Mon date reference block (e.g. `Friday = 2026-04-24`) injected into the system prompt on every request
- Ensures "Wednesday", "this weekend", "next Monday" etc. always resolve to the correct `YYYY-MM-DD` date without the LLM guessing

---

## 10. GitHub Setup and README

**Prompt:**
> "push it to github and create readme"

**What it produced:**
- Created `README.md` with project overview, tech stack, local dev instructions, deployment steps, and API reference
- Created `.gitignore` excluding `node_modules/`, `.wrangler/`, and `.env*`
- Initialised git repo and committed all files

---

## Tools & Models Used

| Tool | Purpose |
|---|---|
| [Cursor](https://cursor.sh/) | AI-assisted code editing (Claude Sonnet) |
| [Cloudflare Agents SDK docs](https://developers.cloudflare.com/agents/) | Reference for `Agent`, `setState`, `routeAgentRequest` |
| [Workers AI model catalog](https://developers.cloudflare.com/workers-ai/models/) | Chose `llama-3.1-8b-instruct` for tool calling support |

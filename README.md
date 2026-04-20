# cf_ai_daily_briefing_agent

An AI-powered daily planner built on [Cloudflare Workers](https://workers.cloudflare.com/) using the [Cloudflare Agents SDK](https://developers.cloudflare.com/agents/). Chat naturally to manage tasks, get a daily briefing, and track your productivity streak — all backed by a persistent Durable Object with SQLite storage.

## Live Demo

> Deploy your own in ~2 minutes — see [Deployment](#deployment) below.

<img width="2872" height="1462" alt="image" src="https://github.com/user-attachments/assets/54a30e6f-12a7-4e94-958e-ee8bef57f3ad" />


## Features

- **Conversational task management** — add, complete, edit, and delete tasks by chatting naturally
- **Paragraph / brain-dump extraction** — paste a paragraph and the agent extracts every task automatically (`bulk_add_tasks`)
- **Smart date resolution** — day names like "Wednesday", "Friday", "this weekend" are resolved to exact dates
- **Daily briefing** — ask for a summary of overdue, today's, and upcoming tasks with your streak
- **Multiple sessions** — create named chat sessions, clear or delete them independently
- **Scheduled reminders** — automatic daily briefing fired at 9 AM via Cloudflare Cron Triggers
- **Persistent state** — powered by Cloudflare Durable Objects (SQLite-backed), survives worker restarts

## Tech Stack

| Layer | Technology |
|---|---|
| Runtime | Cloudflare Workers |
| Agent framework | [Cloudflare Agents SDK](https://www.npmjs.com/package/agents) (`agents` npm package) |
| Persistent state | Durable Objects (SQLite storage) |
| LLM | `@cf/meta/llama-3.1-8b-instruct` via [Workers AI](https://developers.cloudflare.com/workers-ai/) |
| Frontend | Vanilla HTML/CSS/JS (served as static assets) |
| Language | TypeScript |
| Config | Wrangler v4 (`wrangler.jsonc`) |

## Project Structure

```
cf_ai_daily_briefing_agent/
├── src/
│   └── index.ts          # BriefingAgent (Durable Object + Agent) + worker entry point
├── public/
│   └── index.html        # Single-page frontend (chat, task list, sessions, log)
├── wrangler.jsonc         # Cloudflare config — DO bindings, AI, asset serving, migrations
├── tsconfig.json
├── worker-configuration.d.ts
├── PROMPTS.md            # AI prompts used during development
└── README.md
```

## Prerequisites

- [Node.js](https://nodejs.org/) 18 or later
- A free [Cloudflare account](https://dash.cloudflare.com/sign-up)
- Wrangler CLI authenticated:

```bash
npx wrangler login
```

## Running Locally

```bash
# 1. Clone the repo
git clone https://github.com/apoorva-chavali/cf_ai_daily_briefing_agent.git
cd cf_ai_daily_briefing_agent

# 2. Install dependencies
npm install

# 3. Start the local dev server
npm run dev
```

Open **http://localhost:8787** in your browser.

> **Note:** The `AI` binding always calls Cloudflare's remote Workers AI service even in local dev. You will see a warning about this — it is expected and won't affect functionality. You must be logged in with `wrangler login` for it to work.

### Things to try

1. **Single task** — type `"buy milk"` → agent adds it due today
2. **Paragraph extraction** — paste something like:
   > *"I have a busy week — finish the report by Wednesday, call the dentist tomorrow, buy groceries today, and prep slides for Friday's meeting."*
   The agent calls `bulk_add_tasks` and adds all four tasks with correct dates.
3. **Daily briefing** — type `"give me my daily briefing"` → see overdue, today's tasks, and your streak
4. **Edit a task** — `"move the report to Thursday"` → agent fetches the task ID and updates it
5. **Complete a task** — click the checkmark on any task card, or say `"I finished the groceries"`

## Deployment

```bash
npm run deploy
```

Wrangler builds, uploads static assets, applies pending Durable Object migrations, and returns a live `*.workers.dev` URL. No other configuration needed.

To add a **custom domain**, go to your Cloudflare dashboard → Workers & Pages → your worker → Settings → Domains & Routes.

## API Reference

All API endpoints are handled inside the `BriefingAgent` Durable Object's `fetch` override.

| Method | Path | Body | Description |
|---|---|---|---|
| `GET` | `/api/state` | — | Full agent state (tasks, sessions, streak, username) |
| `POST` | `/api/chat` | `{ sessionId, message }` | Send a chat message, receive AI reply |
| `POST` | `/api/session/create` | `{ name }` | Create a named session |
| `POST` | `/api/session/delete` | `{ sessionId }` | Delete a session and its history |
| `POST` | `/api/session/clear` | `{ sessionId }` | Clear a session's message history |
| `POST` | `/api/task/complete` | `{ id }` | Mark a task complete |
| `POST` | `/api/task/delete` | `{ id }` | Delete a task permanently |
| `POST` | `/api/task/edit` | `{ id, text?, priority?, dueDate? }` | Update a task's fields |
| `POST` | `/api/tasks/clear` | — | Delete all tasks |

## Architecture Notes

- **Single agent instance** — all requests are routed to one `BriefingAgent` Durable Object named `"user-default"`. Requests are proxied through `routeAgentRequest` so the SDK correctly initialises `this.name` before any `setState` call.
- **Atomic state updates** — the `chat` method deep-copies state into a `draft` at the start, all tool executions mutate the draft, and a single `this.setState(draft)` is called at the end. This prevents the SDK's setState-batching behaviour from silently dropping intermediate updates.
- **Cron trigger** — `onStart()` schedules `scheduledDailyReminder` at `0 9 * * *` using the Agents SDK scheduler.

## License

MIT

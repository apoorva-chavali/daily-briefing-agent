# Daily Briefing Agent

An AI-powered daily planner built on [Cloudflare Workers](https://workers.cloudflare.com/) using the [Cloudflare Agents SDK](https://developers.cloudflare.com/agents/). Chat naturally to manage tasks, get a daily briefing, and track streaks — all backed by a persistent Durable Object.

<img width="2872" height="1462" alt="image" src="https://github.com/user-attachments/assets/54a30e6f-12a7-4e94-958e-ee8bef57f3ad" />


## Features

- **Conversational task management** — add, complete, edit, and delete tasks by chatting
- **Daily briefing** — ask for a summary of overdue, today's, and upcoming tasks
- **Streak tracking** — counts how many days in a row you've checked in
- **Session history** — multiple named chat sessions with scrolling message history
- **Scheduled reminders** — automatically fires a daily briefing at 9 AM via cron
- **Persistent state** — powered by Cloudflare Durable Objects (SQLite-backed)

## Tech Stack

| Layer | Technology |
|---|---|
| Runtime | Cloudflare Workers |
| Agent framework | [Cloudflare Agents SDK](https://www.npmjs.com/package/agents) |
| Persistent state | Durable Objects (SQLite) |
| LLM | `@cf/meta/llama-3.1-8b-instruct` via Workers AI |
| Frontend | Vanilla HTML/CSS/JS (served as static assets) |
| Config | Wrangler (`wrangler.jsonc`) |

## Project Structure

```
daily-briefing-agent/
├── src/
│   └── index.ts          # BriefingAgent (Durable Object) + worker entry point
├── public/
│   └── index.html        # Single-page frontend
├── wrangler.jsonc         # Cloudflare config (DO bindings, AI, migrations)
├── tsconfig.json
└── worker-configuration.d.ts
```

## Prerequisites

- [Node.js](https://nodejs.org/) 18+
- A [Cloudflare account](https://dash.cloudflare.com/sign-up) (free tier works)
- Wrangler CLI authenticated: `npx wrangler login`

## Local Development

```bash
# Install dependencies
npm install

# Start the local dev server (with remote AI binding)
npm run dev
```

Open [http://localhost:8787](http://localhost:8787).

> **Note:** The `AI` binding always hits Cloudflare's remote AI service even in local dev. You may see a warning about this — it's expected and won't affect functionality.

## Deployment

```bash
npm run deploy
```

Wrangler will build, upload assets, apply any pending Durable Object migrations, and give you a `*.workers.dev` URL.

## API Reference

All endpoints are handled internally by the `BriefingAgent` Durable Object.

| Method | Path | Body | Description |
|---|---|---|---|
| `GET` | `/api/state` | — | Full agent state (tasks, sessions, streak) |
| `POST` | `/api/chat` | `{ sessionId, message }` | Send a chat message, get AI reply |
| `POST` | `/api/session/create` | `{ name }` | Create a new session |
| `POST` | `/api/session/delete` | `{ sessionId }` | Delete a session |
| `POST` | `/api/session/clear` | `{ sessionId }` | Clear a session's message history |
| `POST` | `/api/task/complete` | `{ id }` | Mark a task complete |
| `POST` | `/api/task/delete` | `{ id }` | Delete a task |
| `POST` | `/api/task/edit` | `{ id, text?, priority?, dueDate? }` | Edit a task |
| `POST` | `/api/tasks/clear` | — | Delete all tasks |

## Configuration

Edit `wrangler.jsonc` to change the worker name, compatibility date, or add custom domains. The Durable Object migration history (`v1`–`v3`) must be preserved to avoid data loss on redeployment.

## License

MIT

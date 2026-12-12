# ConnectSphere AI

AI-powered video meetings. Create custom AI agents, invite them to a live call, and get an automatic transcript and summary when the meeting ends.

## Features

- 🤖 AI-powered video calls with custom agents (Gemini Live)
- 📞 Real-time video and chat using Stream SDK
- 📝 Automatic meeting transcripts and AI summaries
- 🔍 Transcript search and call recording playback
- 💬 "Ask AI" chat about a finished meeting
- 💳 Subscriptions with Polar (free trial limits, upgrade, billing portal)
- 🔐 Authentication with Better Auth
- ⚙️ Background jobs with Inngest
- 📱 Mobile responsive design

## Tech Stack

- Next.js 15, React 19, TypeScript
- Tailwind CSS v4, shadcn/ui
- tRPC, TanStack Query
- Drizzle ORM, Neon (Postgres)
- Stream Video and Stream Chat
- Better Auth
- Inngest
- Polar
- Google Gemini (summaries, chat replies, live voice agent)
- Python AI agent (Vision Agents), deployed with Docker

## Architecture

| Part                      | Where it runs |
| ------------------------- | ------------- |
| Web app and API (Next.js) | Vercel        |
| AI agent (Python)         | Render        |
| Background jobs           | Inngest Cloud |
| Database                  | Neon          |

## Getting Started

### 1. Install

```bash
npm install --legacy-peer-deps
```

`--legacy-peer-deps` is needed for React 19 compatibility.

# Start development servers

npm run dev # Start Next.js development server
npm run dev:webhook # Start webhook server (requires ngrok static domain in package.json)
npx inngest-cli@latest dev # Start Inngest development server

### 2. Database

```bash
npm run db:push      # Push the schema
npm run db:studio    # Open Drizzle Studio
```

### 3. Run locally

Use four terminals:

```bash
# 1. Next.js app
npm run dev

# 2. Public URL for Stream webhooks (needs an ngrok static domain)
ngrok http --url=<YOUR_NGROK_DOMAIN> 3000

# 3. Inngest dev server
npx inngest-cli@latest dev --no-discovery -u http://localhost:3000/api/inngest

# 4. AI agent
cd agent
uv sync
uv run agent.py serve
```

Set the Stream webhook URL (Chat and Video) to `https://<YOUR_NGROK_DOMAIN>/api/webhook`.

### 5. Production

```bash
npm run build
npm run start
```

For production, set `INNGEST_EVENT_KEY` and `INNGEST_SIGNING_KEY` instead of `INNGEST_DEV`, and point `AGENT_SERVER_URL` at your hosted agent.

## How it works

1. A user creates an agent with custom instructions.
2. When a meeting starts, the app asks the agent server to join the Stream call.
3. When the call ends, a Stream webhook fires and Inngest processes the transcript.
4. Gemini writes the summary, which is saved to the database.
5. The meeting page shows the summary, transcript, recording and an "Ask AI" chat.

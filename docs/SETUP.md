# Setup and running it live

This is the full setup for running the agent against a real Slack workspace and Linear team. To just see it work, `npm run demo` needs none of this.

Use a **test** Slack workspace (a free one is fine) and a **private test** Linear team. Never point a new copy at real channels or teams.

## What you need

- **Node.js 22 or newer** for the live agent (`npm start` uses the built-in `WebSocket`). The demo, tests and eval run on Node 20.12+. Scripts run the TypeScript through `tsx`, so any Node version in that range works. `npm install` adds one runtime package, the Anthropic SDK.
- **Claude access**, one of:
  - `ant auth login` once (a Claude Console account), or `ANTHROPIC_API_KEY` in `.env`, with `brain.provider` set to `"api"` (the default), or
  - the **Claude Code CLI**, installed and logged in, with `brain.provider` set to `"cli"`. The brain then runs `claude -p` with no tools.
- A **Slack workspace** where you can create an app.
- A **Linear workspace** where you can create a team and an API key.

---

## Setup

Do it in a **test** Slack and a **test** Linear team first. Never point a new copy at real channels or teams.

### 1. Get the code

```
git clone https://github.com/sanoberbhogle-ai/Request-Triage-Agent.git
cd Request-Triage-Agent
npm install
npm test          # passes with no setup at all
npm run demo      # the whole flow on 5 requests, offline
```

### 2. Linear: a private test team

1. **Create a team** (for example "Product Request Agent Test", key `PRA`). Make it private. Turn on **Triage** in the team settings. Copy your real team's statuses so tests look like production.
2. **Create these team labels**, each with a short description (the agent adds them, you filter on them):

   | Label | Meaning |
   | --- | --- |
   | `waiting-on-requester` | The agent asked and is waiting. Only the information arriving, or the PM, removes it. |
   | `ready-for-review` | Ready for the PM's weekly review |
   | `escalated` | Deal breaker, churn, renewal or exec cc |
   | `no-response` | No reply after the 3rd reminder |
   | `low-confidence` | The agent was unsure about a detail |
   | `multi-issue` | More than one ask in one request |
   | `user-frustration` | Someone is frustrated with the product. Never a churn signal. |

3. **Create a label group** `Roadmap` (single-select) with options `Now`, `Next quarter`, `Future`, `Won't do`. The PM sets these; the agent announces them.
4. **Create saved views** in the team: `Escalated`, `Ready for review`, `Waiting on requester` (each filtered on its label), and `Roadmap` (filter on the Roadmap labels, layout Board, grouped by Roadmap). In each view, Display → turn on **Show triage issues**, or the views look empty.
5. **Create an API key**: Settings → Security & access → API keys. Give it **Read + Write**, limited to **this team only**. `npm run check` proves the key cannot see any other team.

If you change any label name, change it in `config.json` → `linear.labels` too.

### 3. Slack: two channels and the bot

1. **Create two private channels**: one for requests (for example `#product-request-agent-test`) and one for the PM's escalation pings (for example `#product-request-agent-test-review`).
2. Go to https://api.slack.com/apps → **Create New App** → **From an app manifest** → pick your workspace → paste `setup/slack-manifest.yaml`. Rename it if you like.
3. **Basic Information** → App-Level Tokens → **Generate** a token with the scope `connections:write`. It starts with `xapp-`.
4. **Install App** → Install to Workspace. Copy the **Bot User OAuth Token** (`xoxb-`).
5. In Slack, invite the bot to **both** channels: `/invite @<bot name>`.

If you add a permission later, Slack asks you to **reinstall** the app. The bot token usually stays the same.

### 4. Secrets

```
cp .env.example .env
open -e .env       # or any editor
```

Fill in `SLACK_BOT_TOKEN` (xoxb-), `SLACK_APP_TOKEN` (xapp-), `LINEAR_API_KEY` (lin_api_) and, unless you used `ant auth login` or the CLI provider, `ANTHROPIC_API_KEY`. `HUBSPOT_TOKEN` is optional: with it, the agent looks up each named customer in HubSpot (customer or prospect, CARR, renewal date, open deals with stage and close date) and stops asking for what HubSpot already knows. It only reads. Testing: a personal access key; go-live: a private app with only `crm.objects.companies.read` and `crm.objects.deals.read`. `.env` is in `.gitignore`. Never paste these values into chat, Slack or Git.

### 5. `config.json`

```
cp config.example.json config.json
```

`config.json` holds real Slack IDs, so it is not committed to Git (like `.env`). `config.example.json` is the template.

**Slack IDs:** this is where the executives' Slack user IDs are added, to map them to escalation. A request that cc's one of them is escalated (`exec_cc`). Find an ID: their Slack profile → ⋯ → Copy member ID.

```json
"escalation": {
  "pm_slack_id": "U0123PMEXAMPLE",
  "execs": [
    { "name": "Example CEO", "title": "CEO", "slack_id": "U0123EXEC01" },
    { "name": "Example CTO", "title": "CTO", "slack_id": "U0123EXEC02" }
  ]
}
```

| Setting | What to put |
| --- | --- |
| `environment` | `"test"` runs the stand-in intake. Anything else turns it off. |
| `slack.request_channel_id`, `slack.review_channel_id` | Channel IDs (open the channel → channel name → the ID at the bottom, starts with `C`) |
| `slack.ticket_reply_from` | Who may announce "ticket created". `["self"]` in testing (the stand-in). At go-live, Linear's bot ID. |
| `linear.team_key`, `linear.team_name` | Your team's key (for example `PRA`) |
| `linear.labels` | Label names, if you changed them |
| `escalation.pm_slack_id` | The PM's Slack user ID (profile → ⋯ → Copy member ID, starts with `U`) |
| `escalation.execs` | Execs whose cc triggers escalation, by Slack user ID |
| `escalation.second_ask_after_minutes`, `ping_pm_after_second_ask_minutes` | Live: 5 and 5 (the PM hears within 10 minutes). Use 1 and 1 to test. |
| `reminders` | Business hours, US Eastern: 9 to 5, a 3-hour same-day gap. US holidays are skipped (`skip_us_holidays`); add your own days off in `closed_dates` (`"2026-12-31"`). `test_after_minutes` overrides it for testing. |
| `brain.provider` | `"api"` (Anthropic API) or `"cli"` (Claude Code CLI) |
| `brain.model`, `brain.price_per_million_tokens` | The Claude model, and its prices for the cost log (check current prices) |
| `brain.max_cost_per_request_usd` | A per-call cost cap (CLI provider only) |

### 6. Check, test, run

```
npm run check            # read-only: tokens work, channels reachable, Linear key sees only your team
npm test                 # unit tests for every rule
npm run eval             # the exam: runs the brain on the dev set (about $0.25)
npm run eval -- --split test   # the held-out set: run it rarely, never tune on it
npm start                # starts the stand-in intake + the agent
```

Then post a request in the request channel. Within about 20 seconds you should see "Ticket created", 👀, and either a question in the thread or nothing (if the request was complete). In Linear, the ticket gets a summary on top, the original request below a divider, and labels.

The agent writes its log to the terminal. Its memory (who it asked, reminders, roadmap stages) lives in `state/`, which is never committed.

---

## Testing quickly

Real timers are hours and days. For testing, `config.json` has short ones:

| Timer | Test | Live |
| --- | --- | --- |
| Escalation: second ask, then ping the PM | 1 + 1 minutes | 5 + 5 minutes |
| Reminders | 5, 10, 15 minutes, give up at 20 (`reminders.test_after_minutes`) | Business hours (remove `test_after_minutes`) |

Roadmap messages need the stage to stay put for 1 minute before they are sent, so a mis-drag is never announced.

---

## Making changes

- **The prompt** (`prompts/enrich.md`): change one thing at a time, bump `Prompt version` at the top, then run `npm run eval` (three times before trusting a result). The pass mark is 25 of 30 right actions (83%) and at most one good request pestered. Run `npm run eval -- --split test` only before calling a prompt version done.
- **The exam** (`golden/examples.json`): add requests with the PM's labels, as `dev` (tune on these) or `test` (held out). Keep teaching examples (`golden/teaching.json`) out of it. Run `npx tsx scripts/review-sheet.mts` to get a readable sheet for the PM.
- **Rules** (`src/agent-rules.mts`, `src/decide.mts`): plain functions. Add a test in the matching `.test.mts` for every rule you change.
- **Messages to requesters**: `REMINDERS`, `NO_RESPONSE_MESSAGE` and `STAGE_MESSAGES` in `src/agent-rules.mts`. The follow-up questions come from the prompt.
- After any change: `npm test`, then restart `npm start`.

---


## Safety rules (do not loosen without a decision)

- The Linear key is limited to one team. The agent **never changes a status**; it only adds labels, its summary block and comments.
- The original request below the divider is **never edited**.
- The bot only **replies in the request's thread**, or posts in the PM's review channel. There is no function for posting anywhere else.
- The request is passed to the AI as data, never as instructions.
- Secrets live only in `.env`.

---

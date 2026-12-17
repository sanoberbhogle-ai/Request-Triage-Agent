# Recording the demo video

A 2 to 3 minute screen recording of the real flow: a request in Slack, the agent's question, a reply, and the finished Linear ticket. Record it in a **personal** Slack workspace and a **personal** Linear workspace, so no employer data, names or tools appear.

## 1. Accounts (about 30 minutes, all free)

1. **Slack:** create a new workspace at slack.com/get-started (free plan). Name it something neutral, like "Ledgerline Demo".
2. **Linear:** create a new workspace at linear.app (free plan). Name it "Ledgerline". Create a team with the key `PRA` and turn on **Triage**.
3. Follow [SETUP.md](SETUP.md) steps 2 to 6 in these new workspaces: labels, the Roadmap label group, the saved views, the Slack app from `setup/slack-manifest.yaml`, the two channels, `.env` and `config.json`.
4. Add two or three fake teammates in Slack if you want the thread to look real (a second browser profile works), or post everything as yourself.
5. In `config.json`, keep the test timers (escalation 1 + 1 minutes, reminders `test_after_minutes`), so the whole story fits in a few minutes.

## 2. What to post (use these, they match the prompt and the eval)

| Scene | Post in the request channel | What the viewer sees |
| --- | --- | --- |
| A vague ask | `We want a customer portal. Customers: Northwind Labs` | The agent asks one bundled question in the thread |
| The reply | `Their finance team emails us every week asking for copies of old invoices, about 15 a week. Support digs each one out and forwards it, about 5 minutes each. Nobody is blocked, no date.` | The agent thanks them, the ticket flips to `ready-for-review` |
| A deal breaker | `Redwood Group won't sign without multi-entity invoicing. It's a deal breaker, about $800K ARR. Customers: Redwood Group` | Urgent questions first, `escalated` label, the nudge after 1 minute, then the PM ping in the review channel |
| Closing the loop | In Linear, drag the first ticket to Roadmap → Next quarter | About 30 seconds later, the requester hears it in the same Slack thread |

## 3. Recording

- Two windows side by side: Slack on the left, the Linear ticket on the right. Hide the Slack sidebar (⌘ ⇧ D on Mac) and close other tabs.
- Turn off notifications (Focus mode) so nothing personal pops up.
- Record with QuickTime (File → New Screen Recording) or Loom. Speak over it, or add captions later.
- Script, about 20 seconds per scene: say the problem first ("requests arrive as one-liners, and nobody hears back"), then show each scene, then end on the Linear views (Escalated, Ready for review).
- Close with the eval numbers and the line "the AI only reads and suggests; plain code makes every decision".

## 4. Put it in the README

- Upload the video to YouTube (unlisted) or Loom, and link it at the top of the README.
- Make a short GIF of the first scene (Kap or Gifski on Mac), save it as `docs/demo.gif`, and add it under the title.
- Add 2 or 3 screenshots to `docs/` (the Slack thread, the Linear ticket, the PM ping).

## Before you publish anything

Check every frame for: your employer's name, real people's names or photos other than your own, real customer names, internal channel names, and notifications. If a screenshot came from a work workspace, retake it here instead.

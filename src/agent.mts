// THE AGENT. Two jobs:
//   1. Sees "ticket created" in a request thread -> enriches that one ticket -> asks in the thread.
//   2. Sees the requester reply in that thread -> re-reads everything -> updates the ticket (decision 47).
// It never changes a ticket's status (decision 31) and never edits the original request (decision 36).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { config, optionalSecret } from "./env.mts";
import { lookup } from "./hubspot.mts";
import { slack, replyInThread, permalink, postToReviewChannel, threadParent, react } from "./slack.mts";
import { getTicket, updateTicket, addComment, linkCustomer, stagedTickets, setLabels, agentTickets, type Ticket } from "./linear.mts";
import { enrich, type BrainAnswer } from "./brain.mts";
import { escalationReasons, finalAsk } from "./decide.mts";
import { plainText } from "./intake-rules.mts";
import {
  findTicketId, isFromApprovedBot, isHumanThreadReply, mentionedUserIds, customersLine, hasSummary,
  summaryBlock, mergeDescription, chooseLabels, noteComment, afterReply, nextLabelNames, MANAGED, MAX_ROUNDS,
  escalationStep, keepEscalation, stageStep, stageMessage, statusMessage, threadTsFromPermalink, SETTLE_SECONDS, reminderStep, reminderTimes, remindersFor, REMINDER_COUNTS, REMINDERS, NO_RESPONSE_MESSAGE,
  type SlackEvent, type Escalation, type StageSeen,
} from "./agent-rules.mts";
import { log } from "./socket.mts";

const channel = config.slack.request_channel_id;
const rules = { triggers: config.escalation.triggers, execIds: config.escalation.execs.map((x: any) => x.slack_id) };
const labelName = (key: string) => config.linear.labels[key];
const REPLY_WAIT_SECONDS = 5; // PM's choice: short. Wait for a second message before acting, so a split reply is read as one

// How many times the agent has asked on each ticket. A local file in testing; state/ is never shared.
type Asked = { rounds: number; threadTs: string; escalation?: Escalation;
  askedAt?: number; remindersSent?: number; reminderDone?: boolean; // reminders (decision 55)
  reminderCount?: number; reminderKind?: "hard" | "soft" }; // how many, and which messages (decision 68)
const statePath = new URL("../state/agent.json", import.meta.url).pathname;
const asked: Record<string, Asked> = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : {};
// Which roadmap stage the agent has seen and announced for each ticket (decision 54).
const stagesPath = new URL("../state/stages.json", import.meta.url).pathname;
const stages: Record<string, StageSeen> = existsSync(stagesPath) ? JSON.parse(readFileSync(stagesPath, "utf8")) : {};
// Which status the agent has seen and announced for each ticket (decision 61).
const statusPath = new URL("../state/statuses.json", import.meta.url).pathname;
const statuses: { baseline?: boolean; seen: Record<string, StageSeen> } =
  existsSync(statusPath) ? JSON.parse(readFileSync(statusPath, "utf8")) : { seen: {} };
function saveStatuses() {
  mkdirSync(dirname(statusPath), { recursive: true });
  writeFileSync(statusPath, JSON.stringify(statuses, null, 2) + "\n");
}

function saveStages() {
  mkdirSync(dirname(stagesPath), { recursive: true });
  writeFileSync(stagesPath, JSON.stringify(stages, null, 2) + "\n");
}

function saveAsked(id: string, a: Asked) {
  asked[id] = { ...asked[id], ...a };
  mkdirSync(dirname(statePath), { recursive: true });
  writeFileSync(statePath, JSON.stringify(asked, null, 2) + "\n");
}

export async function makeAgent(run: (job: () => Promise<unknown>) => void) {
  // "self" means our own bot (the stand-in, in testing). At go-live this becomes Linear's bot ID.
  const me = await slack("auth.test", {});
  const approved: string[] = config.slack.ticket_reply_from.map((id: string) => (id === "self" ? me.bot_id : id));
  const inProgress = new Set<string>();
  const waitingTimers = new Map<string, ReturnType<typeof setTimeout>>();

  // Runs the brain and the plain-code rules on the request (plus the thread replies, if any).
  // HubSpot facts for the customers named on the request (decision 62). Off when there is no HUBSPOT_TOKEN.
  const hubspotToken = optionalSecret("HUBSPOT_TOKEN");
  async function crmFacts(raw: string): Promise<string[]> {
    const names = (customersLine(raw) ?? "").split(",").map((n) => n.trim()).filter(Boolean).slice(0, 5);
    if (!hubspotToken || !names.length) return [];
    return (await Promise.all(names.map((n) => lookup(hubspotToken, n)))).flat();
  }

  async function analyse(raw: string, thread?: string) {
    const crm = await crmFacts(raw);
    const result = await enrich(plainText(raw), { customers: customersLine(raw), thread, crm });
    if (!result.answer) return { ...result, reasons: [], ask: null, crm };
    const reasons = escalationReasons(result.answer, mentionedUserIds(raw), rules);
    return { ...result, reasons, ask: finalAsk(result.answer, reasons), crm };
  }

  // Writes the summary (original untouched) and swaps the recalculated labels. Never sends a status.
  async function writeTicket(ticket: Ticket, answer: BrainAnswer, ask: { type: string; fields: string[] }, wantedKeys: string[], threadTs: string, crm: string[] = []) {
    const link = await permalink(channel, threadTs);
    const byId = new Map(ticket.teamLabels.map((l) => [l.id, l.name]));
    const byName = new Map(ticket.teamLabels.map((l) => [l.name, l.id]));
    const current = ticket.labelIds.map((id) => byId.get(id)).filter(Boolean) as string[];
    const wanted = wantedKeys.map(labelName);
    for (const n of wanted) if (!byName.has(n)) log(`agent: label "${n}" does not exist in ${config.linear.team_key}, skipped`);
    const names = nextLabelNames(current, wanted.filter((n) => byName.has(n)), MANAGED.map(labelName));
    // Keep labels that belong to the workspace (not in the team list) exactly as they were.
    const outside = ticket.labelIds.filter((id) => !byId.has(id));
    await updateTicket(ticket.id, {
      description: mergeDescription(ticket.description, summaryBlock(answer, ask, link, crm)),
      labelIds: [...outside, ...names.map((n) => byName.get(n)!)],
    });
    return wanted;
  }

  // ---------- Job 1: a new ticket ----------
  async function enrichTicket(identifier: string, threadTs: string) {
    if (inProgress.has(identifier)) return;
    inProgress.add(identifier);
    let lookingAt: string | null = null;
    try {
      const ticket = await getTicket(identifier);
      if (hasSummary(ticket.description)) return; // already done: the summary block is the "done" marker

      const raw = (await threadParent(channel, threadTs))?.text ?? "";
      log(`agent: enriching ${identifier}`);
      await react(channel, threadTs, true);
      lookingAt = threadTs;
      const { answer, problems, cost, reasons, ask, crm } = await analyse(raw);
      if (!answer || !ask) {
        await postToReviewChannel(`⚠️ I could not read ${identifier} properly (${problems.join("; ")}). Please triage it by hand: ${ticket.url}`);
        return log(`agent: brain failed on ${identifier}: ${problems.join("; ")}`);
      }

      const wanted = await writeTicket(ticket, answer, ask, chooseLabels(answer, ask, reasons), threadTs, crm);

      // Customers (decisions 23, 42). A failure here must not stop the rest.
      const notLinked: string[] = [];
      for (const name of answer.accounts) {
        try { await linkCustomer(ticket.id, name); } catch (err) { notLinked.push(`${name} (${(err as Error).message})`); }
      }
      const note = noteComment(answer, reasons);
      const extra = notLinked.length ? `\n\n**Could not link customers:** ${notLinked.join("; ")}` : "";
      if (note || extra) await addComment(ticket.id, (note ?? "🤖 Agent notes") + extra);

      // Ask in the request's thread, never anywhere else (decision 37). A hard ask is round 1.
      if (ask.type !== "none" && ask.message) await replyInThread(channel, threadTs, ask.message);
      if (ask.type === "hard") saveAsked(identifier, { rounds: 1, threadTs, askedAt: Date.now(), remindersSent: 0, reminderCount: REMINDER_COUNTS.first, reminderKind: "hard" });

      // Escalation (decisions 30, 31, 50): start the clock. The PM is pinged by tick(), below.
      if (reasons.length) {
        saveAsked(identifier, { rounds: ask.type === "hard" ? 1 : 0, threadTs, escalation: keepEscalation(asked[identifier]?.escalation, {
          reasons,
          evidence: answer.risk_signals.filter((s) => reasons.includes(s.type)).map((s) => s.evidence),
          askMessage: ask.type === "hard" ? ask.message : null, // a soft or no ask needs no reply, so no waiting
          followUp: answer.urgent_followup ?? null,
          crm,
          startedAt: Date.now(),
        }) });
      }

      log(`agent: ${identifier} done. ask=${ask.type}${ask.upgraded ? " (upgraded)" : ""} labels=${wanted.join(",")} reasons=${reasons.join(",") || "none"} customers=${answer.accounts.join(",") || "none"}${notLinked.length ? " (some not linked)" : ""} cost=$${cost.toFixed(3)}`);
    } finally {
      if (lookingAt) await react(channel, lookingAt, false);
      inProgress.delete(identifier);
    }
  }

  // ---------- Job 2: the requester replied (decision 47) ----------
  async function handleReply(threadTs: string) {
    const thread = await slack("conversations.replies", { channel, ts: threadTs, limit: "100" });
    const [parent, ...replies] = thread.messages ?? [];
    if (!parent) return;
    const created = replies.find((m: SlackEvent) => isFromApprovedBot({ ...m, type: "message", channel }, channel, approved) && findTicketId(m, config.linear.team_key));
    if (!created) return; // not a request thread the agent knows
    const identifier = findTicketId(created, config.linear.team_key)!;
    if (inProgress.has(identifier)) return;

    const ticket = await getTicket(identifier);
    if (!hasSummary(ticket.description)) return; // job 1 has not run yet; it will read the reply anyway
    const waitingId = ticket.teamLabels.find((l) => l.name === labelName("waiting"))?.id;
    const waiting = Boolean(waitingId && ticket.labelIds.includes(waitingId));
    const softFollowUpOpen = asked[identifier]?.reminderKind === "soft" && !asked[identifier]?.reminderDone;
    if (!waiting && !softFollowUpOpen) return; // the agent is not waiting on this one

    inProgress.add(identifier);
    const latest = [...replies].reverse().find((m: any) => !m.bot_id && m.user === parent.user);
    if (latest) await react(channel, latest.ts, true);
    try {
      // The conversation after "ticket created", in order. Only the requester's words count as answers.
      const after = replies.slice(replies.indexOf(created) + 1);
      const conversation = after.map((m: any) =>
        `${m.bot_id ? "Agent" : m.user === parent.user ? "Requester" : "Someone else"}: ${plainText(m.text ?? "")}`).join("\n");

      log(`agent: re-reading ${identifier} after a reply`);
      const { answer, problems, cost, reasons, ask, crm } = await analyse(parent.text ?? "", conversation);
      if (!answer || !ask) {
        await postToReviewChannel(`⚠️ I could not read the reply on ${identifier} (${problems.join("; ")}). Please check it: ${ticket.url}`);
        return;
      }

      const rounds = asked[identifier]?.rounds ?? 1;
      const next = afterReply(ask.type, rounds);
      let keys = chooseLabels(answer, ask, reasons);
      if (next !== "ask_again") keys = keys.filter((k) => k !== "waiting").concat("ready");
      if (next === "give_up") keys.push("low_confidence");
      keys = [...new Set(keys)];

      const shownAsk = next === "ask_again" || next === "soft_followup" ? ask : { type: "answered", fields: [] };
      await writeTicket(ticket, answer, shownAsk, keys, threadTs, crm);

      if (next === "ask_again" && ask.message) {
        // Must-haves still missing: one more question, 2 reminders (decision 68).
        await replyInThread(channel, threadTs, ask.message);
        saveAsked(identifier, { rounds: rounds + 1, threadTs, askedAt: Date.now(), remindersSent: 0, reminderDone: false,
          reminderCount: REMINDER_COUNTS.mustHavesMissing, reminderKind: "hard" });
      } else if (next === "soft_followup" && ask.message) {
        // Must-haves in: the ticket is ready; one short question for the rest, 1 reminder (decision 68).
        await replyInThread(channel, threadTs, ask.message);
        saveAsked(identifier, { rounds: rounds + 1, threadTs, askedAt: Date.now(), remindersSent: 0, reminderDone: false,
          reminderCount: REMINDER_COUNTS.mustHavesIn, reminderKind: "soft" });
      } else if (next === "done" || next === "soft_followup") {
        await replyInThread(channel, threadTs, "Thanks, that covers it. I've passed this to the product team for review.");
        saveAsked(identifier, { rounds, threadTs, reminderDone: true });
      } else {
        await replyInThread(channel, threadTs, "Thanks! I've passed this to the product team. They'll follow up if they need anything else.");
        await addComment(ticket.id, `🤖 Agent notes\n\nAsked ${MAX_ROUNDS} times. Still unclear: ${ask.fields.join(", ")}. Passed to the PM with low confidence.`);
        saveAsked(identifier, { rounds, threadTs, reminderDone: true });
      }
      log(`agent: ${identifier} after reply: ${next} (round ${rounds}). labels=${keys.map(labelName).join(",")} cost=$${cost.toFixed(3)}`);
    } finally {
      if (latest) await react(channel, latest.ts, false);
      inProgress.delete(identifier);
    }
  }

  async function handle(msg: SlackEvent) {
    if (isHumanThreadReply(msg, channel)) {
      // Wait a little in case the requester sends a second message, then read them together.
      const key = msg.thread_ts!;
      clearTimeout(waitingTimers.get(key));
      waitingTimers.set(key, setTimeout(() => { waitingTimers.delete(key); run(() => handleReply(key)); }, REPLY_WAIT_SECONDS * 1000));
      return log(`agent: reply seen in a thread, reading it in ${REPLY_WAIT_SECONDS} seconds`);
    }
    if (!isFromApprovedBot(msg, channel, approved)) return;
    const id = findTicketId(msg, config.linear.team_key);
    if (id) return enrichTicket(id, msg.thread_ts!);
    // A trusted bot that is not us said something with no ticket link. Never fail silently (decision 45).
    if (msg.bot_id !== me.bot_id) {
      await postToReviewChannel(`⚠️ A ticket reply in ${config.slack.request_channel_name} had no ticket link I could read. Please check: ${await permalink(channel, msg.ts!)}`);
    }
  }

  // Catch-up (decision 45): the agent may have been off. Look at the last 24 hours for NEW TICKETS it missed.
  // Old replies are not replayed, so a restart never asks anyone the same question twice.
  async function catchUp() {
    const oldest = String(Date.now() / 1000 - 24 * 60 * 60);
    const history = await slack("conversations.history", { channel, limit: "30", oldest });
    for (const top of history.messages ?? []) {
      if (!top.reply_count) continue;
      const replies = await slack("conversations.replies", { channel, ts: top.ts, limit: "20" });
      for (const r of replies.messages ?? []) {
        const msg = { ...r, type: "message", channel };
        const id = isFromApprovedBot(msg, channel, approved) ? findTicketId(msg, config.linear.team_key) : null;
        if (id) await enrichTicket(id, top.ts);
      }
    }
  }

  // ---------- Escalation clock (decision 50): checked every 15 seconds ----------
  const clock = { secondAskMin: config.escalation.second_ask_after_minutes, pingAfterMin: config.escalation.ping_pm_after_second_ask_minutes };

  // Reminders (decisions 55, 58): test timing in minutes from config, otherwise days 2, 3, 4 in BUSINESS days.

  async function remind() {
    for (const [identifier, state] of Object.entries(asked)) {
      if (state.askedAt === undefined || state.reminderDone) continue; // only questions asked since reminders exist
      if (inProgress.has(identifier) || waitingTimers.has(state.threadTs)) continue;
      const sent = state.remindersSent ?? 0;
      const kind = state.reminderKind ?? "hard", count = state.reminderCount ?? REMINDER_COUNTS.first;
      const messages = remindersFor(kind, count);
      const due = reminderTimes(state.askedAt, { ...config.reminders, count: messages.length });
      if (reminderStep(due, sent, Date.now(), false) === "wait") continue; // nothing due: no API calls

      const thread = await slack("conversations.replies", { channel, ts: state.threadTs, limit: "100" });
      const [parent, ...replies] = thread.messages ?? [];
      const replied = replies.some((m: any) => !m.bot_id && m.user === parent?.user && Number(m.ts) * 1000 > state.askedAt!);
      const step = reminderStep(due, sent, Date.now(), replied);

      if (step === "remind") {
        // If the laptop slept through several, send only the latest one due, never a burst.
        const dueNow = due.slice(0, -1).filter((t) => Date.now() >= t).length;
        await replyInThread(channel, state.threadTs, messages.at(dueNow - 1) ?? messages.at(-1)!);
        saveAsked(identifier, { ...state, remindersSent: dueNow });
        log(`agent: ${identifier} ${kind} reminder ${dueNow} of ${messages.length} sent`);
      }
      if (step === "no_response" && kind === "soft") {
        // The must-haves were already in, so the ticket is ready. Nothing more to send (decision 68).
        saveAsked(identifier, { ...state, reminderDone: true });
        log(`agent: ${identifier} soft follow-up finished, no further reminders`);
        continue;
      }
      if (step === "no_response") {
        const ticket = await getTicket(identifier);
        const byId = new Map(ticket.teamLabels.map((l) => [l.id, l.name]));
        const byName = new Map(ticket.teamLabels.map((l) => [l.name, l.id]));
        const current = ticket.labelIds.map((id) => byId.get(id)).filter(Boolean) as string[];
        // Decision 56: waiting-on-requester stays. Only the information arriving (agent) or the PM removes it.
        const names = nextLabelNames(current, [labelName("no_response"), labelName("ready")].filter((n) => byName.has(n)), []);
        const outside = ticket.labelIds.filter((id) => !byId.has(id));
        await setLabels(ticket.id, [...outside, ...names.map((n) => byName.get(n)!)]);
        await replyInThread(channel, state.threadTs, NO_RESPONSE_MESSAGE);
        await addComment(ticket.id, `🤖 Agent notes\n\nNo reply after ${messages.length} reminders. Marked no-response and passed to the PM.`);
        saveAsked(identifier, { ...state, reminderDone: true });
        log(`agent: ${identifier} no reply after ${messages.length} reminders: no-response + ready-for-review`);
      }
    }
  }

  async function tick() {
    await remind();
    for (const [identifier, state] of Object.entries(asked)) {
      const e = state.escalation;
      if (!e || e.pingedAt) continue;
      if (inProgress.has(identifier) || waitingTimers.has(state.threadTs)) continue; // let a reply be read first

      const thread = await slack("conversations.replies", { channel, ts: state.threadTs, limit: "100" });
      const [parent, ...replies] = thread.messages ?? [];
      const replied = replies.some((m: any) => !m.bot_id && m.user === parent?.user && Number(m.ts) * 1000 > e.startedAt);
      const step = escalationStep(e, Date.now(), clock, replied);

      if (step === "ask_again" && e.askMessage) {
        // Decision 51: the nudge repeats only the urgent questions, never the whole first message.
        await replyInThread(channel, state.threadTs, e.followUp || `Following up, since this one is time-sensitive. Even a short answer to the first question above helps. The rest can wait.`);
        saveAsked(identifier, { ...state, escalation: { ...e, secondAskAt: Date.now() } });
        log(`agent: ${identifier} escalation: asked again`);
      }
      if (step === "ping_confirmed" || step === "ping_unconfirmed") {
        const ticket = await getTicket(identifier);
        const summary = ticket.description.match(/\*\*Summary:\*\* (.+)/)?.[1] ?? "";
        const status = step === "ping_confirmed"
          ? (e.askMessage ? "✅ Confirmed: the requester answered. Details are in the ticket." : "✅ The request already had the details.")
          : `⚠️ Unconfirmed: no reply after asking twice.`;
        await postToReviewChannel([
          `🚨 Escalation for <@${config.escalation.pm_slack_id}>: *${identifier}* (${e.reasons.join(", ")})`,
          ...e.evidence.map((q) => `> "${q}"`),
          status,
          summary ? `*Summary:* ${summary}` : "",
          e.crm?.length ? `*HubSpot:* ${e.crm.join(" ")}` : "",
          `Ticket: ${ticket.url}  |  Thread: ${await permalink(channel, state.threadTs)}`,
        ].filter(Boolean).join("\n"));
        saveAsked(identifier, { ...state, escalation: { ...e, pingedAt: Date.now() } });
        log(`agent: ${identifier} escalation: pinged the PM (${step === "ping_confirmed" ? "confirmed" : "unconfirmed"})`);
      }
    }
  }

  // ---------- Closing the loop: the PM set a roadmap stage (decision 54). Checked every 30 seconds. ----------
  async function checkStages() {
    const now = Date.now();
    let changed = false;
    for (const t of await stagedTickets(config.linear.team_key)) {
      const step = stageStep(t.stage, stages[t.identifier], now);
      if (step.action === "nothing") continue;
      if (step.action === "announce") {
        const threadTs = threadTsFromPermalink(t.description);
        const text = stageMessage(t.stage!, t, t.pmCommented);
        if (!threadTs || !text) { log(`agent: ${t.identifier} is "${t.stage}" but has no Slack thread to tell`); }
        else {
          await replyInThread(channel, threadTs, text);
          log(`agent: ${t.identifier} told the requester: ${t.stage}${t.pmCommented ? " (with link to PM comment)" : ""}`);
        }
      } else {
        log(`agent: ${t.identifier} roadmap stage is now "${t.stage}", announcing in ${SETTLE_SECONDS} seconds if it stays`);
      }
      stages[t.identifier] = step.next!;
      changed = true;
    }
    if (changed) saveStages();
  }

  // ---------- Closing the loop: the PM changed the status (decision 61). Checked every 30 seconds. ----------
  async function checkStatuses() {
    const now = Date.now();
    const tickets = await agentTickets(config.linear.team_key);
    if (!statuses.baseline) {
      // First run: today's statuses count as already announced, so old moves never send surprise messages.
      for (const t of tickets) statuses.seen[t.identifier] = { stage: t.status, since: now, announced: t.status };
      statuses.baseline = true;
      saveStatuses();
      return log(`agent: status watch started for ${tickets.length} tickets (current statuses are not announced)`);
    }
    let changed = false;
    for (const t of tickets) {
      // A ticket new to this watch starts in Triage, so a move out of it is announced.
      const seen = statuses.seen[t.identifier] ?? { stage: "Triage", since: now, announced: "Triage" };
      const step = stageStep(t.status, seen, now);
      if (step.action === "nothing") { if (!statuses.seen[t.identifier]) { statuses.seen[t.identifier] = seen; changed = true; } continue; }
      if (step.action === "announce") {
        const threadTs = threadTsFromPermalink(t.description);
        const text = statusMessage(t.status, t, t.pmCommented, config.status_updates?.skip ?? []);
        if (threadTs && text) {
          await replyInThread(channel, threadTs, text);
          log(`agent: ${t.identifier} told the requester: status ${t.status}${t.pmCommented ? " (with link to PM comment)" : ""}`);
        }
      } else {
        log(`agent: ${t.identifier} status is now "${t.status}", announcing in ${SETTLE_SECONDS} seconds if it stays`);
      }
      statuses.seen[t.identifier] = step.next!;
      changed = true;
    }
    if (changed) saveStatuses();
  }

  return { handle, catchUp, tick, checkStages, checkStatuses };
}

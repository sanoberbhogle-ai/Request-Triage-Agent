// The agent's rules, as plain functions with no network calls, so they can be tested.

import type { BrainAnswer } from "./brain.mts";

export const DIVIDER = "──────────── Original request (unchanged) ────────────";
export const SUMMARY_HEADING = "🤖 Agent summary (Product Request Agent)";

export type SlackEvent = {
  type?: string; subtype?: string; channel?: string; ts?: string; thread_ts?: string;
  text?: string; user?: string; bot_id?: string; blocks?: unknown; attachments?: unknown;
};

// Decision 45: the agent starts when the approved bot replies "ticket created" in a request thread.
// It looks for the ticket's Linear link anywhere in the message (text, blocks or attachments),
// not for an exact sentence, so a wording change by Linear does not break it.
export function findTicketId(msg: SlackEvent, teamKey: string): string | null {
  const everything = JSON.stringify([msg.text ?? "", msg.blocks ?? null, msg.attachments ?? null]);
  const pattern = new RegExp(`linear\\.app/[^/\\s"|>]+/issue/(${teamKey}-\\d+)`, "i");
  return everything.match(pattern)?.[1]?.toUpperCase() ?? null;
}

// Is this a reply in a request thread from a bot we trust to announce tickets?
export function isFromApprovedBot(msg: SlackEvent, channel: string, approvedBotIds: string[]): boolean {
  if (msg.type !== "message" || msg.channel !== channel) return false;
  if (!msg.bot_id || !approvedBotIds.includes(msg.bot_id)) return false;
  return Boolean(msg.thread_ts && msg.thread_ts !== msg.ts); // a thread reply, not a top-level post
}

// Slack user IDs mentioned in the request, for the exec check (plain code, decision 21).
export function mentionedUserIds(text: string): string[] {
  return [...text.matchAll(/<@([A-Z0-9]+)>/g)].map((m) => m[1]);
}

// Until the real form exists, a "Customers:" line in the message stands in for the form's box (decision 42).
export function customersLine(text: string): string | null {
  return text.match(/^\s*\**customers?\**\s*:\s*\**(.+)$/im)?.[1]?.trim() || null;
}

export function hasSummary(description: string): boolean {
  return description.includes(SUMMARY_HEADING);
}

function show(field?: { state: string; value: string | null }): string {
  if (!field) return "⚠️ missing";
  const v = field.value?.trim();
  if (field.state === "complete") return v || "(stated)";
  if (field.state === "answered_none") return `None${v ? ` (${v})` : ""}`;
  if (field.state === "too_vague") return `⚠️ unclear${v ? `: ${v}` : ""}`;
  return "⚠️ missing";
}

// Decision 23 + 36: the summary block that sits on top of the ticket.
export function summaryBlock(a: BrainAnswer, ask: { type: string; fields: string[] }, slackLink: string, crm: string[] = []): string {
  const f = a.fields;
  const lines = [
    `## ${SUMMARY_HEADING}`,
    "",
    `**Summary:** ${a.summary}`,
    `**The ask:** ${a.the_ask}`,
    `**Why (problem):** ${show(f.problem)}`,
    `**Who:** ${show(f.who)}`,
    `**Customers:** ${a.accounts.length ? a.accounts.join(", ") : "⚠️ none named"}`,
    ...(crm.length ? [`**HubSpot:** ${crm.join(" ")}`] : []),
    `**Workaround:** ${show(f.workaround)}`,
    `**Impact:** ${show(f.impact)}`,
    `**Blocked:** ${show(f.blocked)}`,
    `**Need-by:** ${show(f.need_by)}`,
  ];
  if (a.proposed_solution) lines.push(`**Proposed solution:** ${a.proposed_solution}`);
  lines.push(
    `**Asked the requester:** ${ask.type === "answered" ? "asked in the thread, and the requester answered" : ask.type === "none" ? "nothing, all details are there" : `${ask.type} ask about ${ask.fields.join(", ")}`}`,
    `**Agent confidence:** ${a.confidence}`,
    `**Slack thread:** ${slackLink}`,
  );
  return lines.join("\n");
}

// Decision 36: the agent only ever replaces its own block. Everything from the divider down is never touched.
// A ticket made by Linear's own integration has no divider yet, so the whole description becomes "the original".
export function mergeDescription(existing: string, block: string): string {
  const at = existing.indexOf(DIVIDER);
  const original = at >= 0 ? existing.slice(at) : `${DIVIDER}\n\n${existing}`;
  return `${block}\n\n${original}`;
}

// Labels are the review board (decision 33). Status never changes (decision 31).
export function chooseLabels(a: BrainAnswer, ask: { type: string }, reasons: string[]): string[] {
  const labels = [ask.type === "hard" ? "waiting" : "ready"];
  if (reasons.length) labels.push("escalated");
  if (a.low_confidence_fields.length) labels.push("low_confidence");
  if (a.sub_issues.length > 1) labels.push("multi_issue");
  if (a.risk_signals.some((s) => s.type === "frustration")) labels.push("frustration");
  return labels; // keys from config.linear.labels
}

// The NOTE comment: things to read, not filter (decision 23). Null when there is nothing to say.
export function noteComment(a: BrainAnswer, reasons: string[]): string | null {
  const parts: string[] = [];
  if (a.end_client) parts.push(`**End client:** ${a.end_client}`);
  for (const bug of a.possible_bugs) parts.push(`**This ask could be a bug:** ${bug}`);
  if (a.sub_issues.length > 1) parts.push(`**More than one ask in this request:**\n${a.sub_issues.map((s) => `- ${s}`).join("\n")}`);
  if (a.low_confidence_fields.length) parts.push(`**Low confidence, please check:** ${a.low_confidence_fields.join(", ")}`);
  for (const s of a.risk_signals) parts.push(`**Signal: ${s.type}.** "${s.evidence}"`);
  if (reasons.length) parts.push(`**Escalation reasons:** ${reasons.join(", ")}`);
  if (a.possible_duplicate_of) parts.push(`**Possible duplicate of:** ${a.possible_duplicate_of}`);
  return parts.length ? `🤖 Agent notes\n\n${parts.join("\n\n")}` : null;
}

// ---------- Replies (decision 47) ----------

export const MAX_ROUNDS = 2; // round 1 bundles every missing field; round 2 is the one extra try

// What to do after the requester replies.
// Decision 68 (PM): after a reply, how hard to follow up depends on what the reply gave.
//   must-haves still missing (hard)       -> one more question, 2 reminders
//   must-haves in, only blocked/need-by missing (soft) -> one short question, 1 reminder, ticket already ready
//   nothing missing                        -> done
export function afterReply(askType: string, roundsSoFar: number): "ask_again" | "soft_followup" | "done" | "give_up" {
  if (askType === "hard") return roundsSoFar < MAX_ROUNDS ? "ask_again" : "give_up";
  if (askType === "soft") return roundsSoFar < MAX_ROUNDS ? "soft_followup" : "done";
  return "done";
}

export const REMINDER_COUNTS = { first: 3, mustHavesMissing: 2, mustHavesIn: 1 };
export const SOFT_REMINDER = "Just checking in on the question above. If it doesn't apply, no need to reply.";

// Which reminder messages to send. With fewer reminders, the last one is always the "Last reminder" message.
export function remindersFor(kind: "hard" | "soft", count: number): string[] {
  if (kind === "soft") return [SOFT_REMINDER];
  if (count >= REMINDERS.length) return REMINDERS;
  return [...REMINDERS.slice(0, count - 1), REMINDERS.at(-1)!];
}

// Is this a person replying in a request thread (not a bot, not an edit, not a new post)?
export function isHumanThreadReply(msg: SlackEvent, channel: string): boolean {
  if (msg.type !== "message" || msg.channel !== channel) return false;
  if (msg.subtype || msg.bot_id || !msg.user) return false;
  return Boolean(msg.thread_ts && msg.thread_ts !== msg.ts);
}

// The labels the agent recalculates each time. Others it added (escalated, multi-issue, user-frustration) stay,
// and labels a person added are never removed.
// no_response is here so a late reply with the information clears it (decision 56).
export const MANAGED = ["waiting", "ready", "low_confidence", "no_response"];

export function nextLabelNames(current: string[], wanted: string[], managed: string[]): string[] {
  return [...new Set([...current.filter((n) => !managed.includes(n)), ...wanted])];
}

// ---------- Escalation clock (decisions 30, 31) ----------

export type Escalation = {
  reasons: string[]; evidence: string[]; askMessage: string | null;
  followUp?: string | null;     // the short urgent-only nudge (decision 51)
  crm?: string[];               // HubSpot facts for the PM's ping (decision 62)
  startedAt: number;            // when the agent first asked (ms)
  secondAskAt?: number;         // when it asked again (ms)
  pingedAt?: number;            // when it pinged the PM (ms). Set = finished.
};

// One escalation ping per ticket, ever (decision 66). A later reply only updates and re-enriches the ticket.
export function keepEscalation(existing: Escalation | undefined, fresh: Escalation): Escalation {
  return existing ?? fresh; // an escalation already started (or pinged) is never restarted
}

// Next step, checked every few seconds. A requester reply ends the wait at once ("confirmed").
export function escalationStep(e: Escalation, now: number, cfg: { secondAskMin: number; pingAfterMin: number }, requesterReplied: boolean):
  "wait" | "ask_again" | "ping_confirmed" | "ping_unconfirmed" | "finished" {
  if (e.pingedAt) return "finished";
  if (requesterReplied || !e.askMessage) return "ping_confirmed"; // they answered, or there was nothing to ask
  if (!e.secondAskAt) return now - e.startedAt >= cfg.secondAskMin * 60_000 ? "ask_again" : "wait";
  return now - e.secondAskAt >= cfg.pingAfterMin * 60_000 ? "ping_unconfirmed" : "wait";
}

// ---------- Closing the loop: roadmap stages (decisions 53, 54) ----------

export const STAGE_MESSAGES: Record<string, string> = {
  "Now": "The PM has reviewed this and prioritized it for this quarter.",
  "Next quarter": "The PM has reviewed this and targeted it for next quarter.",
  "Future": "The PM has reviewed this. It's on the radar but not planned yet. If anything changes, like a deal or a renewal, reply here.",
  "Won't do": "The PM has reviewed this and decided not to build it for now.",
};
export const SETTLE_SECONDS = 20; // a stage or status must stay put this long, so a mis-drag is never announced (PM: 60 s felt slow)

export function stageMessage(stage: string, ticket: { identifier: string; url: string }, pmCommented: boolean): string | null {
  const base = STAGE_MESSAGES[stage];
  if (!base) return null;
  return pmCommented ? `${base}\nThe PM left a note. Click here to view the PM's comment: <${ticket.url}|${ticket.identifier}>` : base;
}

// A Slack permalink ends in p1797352605063429, which is the message time 1797352605.063429.
export function threadTsFromPermalink(text: string): string | null {
  const m = text.match(/slack\.com\/archives\/[A-Z0-9]+\/p(\d{10})(\d{6})/);
  return m ? `${m[1]}.${m[2]}` : null;
}

// What to do with a ticket's stage this check. `seen` is what the agent noted last time.
export type StageSeen = { stage: string; since: number; announced?: string };
export function stageStep(current: string | null, seen: StageSeen | undefined, now: number):
  { action: "nothing" | "note" | "announce"; next?: StageSeen } {
  if (!current) return { action: "nothing" };
  if (!seen || seen.stage !== current) return { action: "note", next: { stage: current, since: now, announced: seen?.announced } };
  if (seen.announced === current) return { action: "nothing" };
  if (now - seen.since >= SETTLE_SECONDS * 1000) return { action: "announce", next: { ...seen, announced: current } };
  return { action: "nothing" };
}

// ---------- Reminders (decisions 12, 32, 52) ----------

export const REMINDERS = [
  "Just checking in. When you get a chance, could you answer the question above? It helps the product team review this.",
  "Friendly reminder about the question above. Even a short answer helps.",
  // Decision 57 (PM chose Draft B): say plainly that missing context means lower priority.
  "Last reminder: without the details above, this will likely be prioritized lower, because the PM can't size it. A quick answer helps it get the right priority. If I don't hear back, I'll pass it on as it is.",
];
// Decision 58 (PM's choice): say what silence costs, and that a late reply still counts (true since decision 56).
export const NO_RESPONSE_MESSAGE = "I've passed this to the product team as it is. Without more context it will likely be prioritized lower. You can still reply here with details at any time, and I'll update the ticket.";

// ---- Business hours, US East Coast (decision 58) ----
type Hours = { timezone: string; start_hour: number; end_hour: number; same_day_gap_hours: number;
  skip_us_holidays?: boolean; closed_dates?: string[] };

// US holidays when nobody will reply (decision 59). Weekend holidays move to the Friday or Monday they are observed.
// Columbus Day and Veterans Day are left out: most companies stay open.
export function usHolidays(y: number): Set<string> {
  const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
  const day = (m: number, d: number) => Date.UTC(y, m - 1, d);
  const nth = (n: number, weekday: number, m: number) => { const first = new Date(day(m, 1)).getUTCDay(); return day(m, 1 + ((weekday - first + 7) % 7) + 7 * (n - 1)); };
  const lastOf = (weekday: number, m: number) => { const end = Date.UTC(y, m, 0), dow = new Date(end).getUTCDay(); return end - ((dow - weekday + 7) % 7) * 86_400_000; };
  const observed = (t: number) => { const dow = new Date(t).getUTCDay(); return dow === 6 ? t - 86_400_000 : dow === 0 ? t + 86_400_000 : t; };
  const thanksgiving = nth(4, 4, 11);
  return new Set([
    observed(day(1, 1)), observed(Date.UTC(y + 1, 0, 1)), // New Year's Day (next year's can be observed on Dec 31)
    nth(3, 1, 1), nth(3, 1, 2), lastOf(1, 5),             // MLK Day, Presidents' Day, Memorial Day
    observed(day(6, 19)), observed(day(7, 4)), nth(1, 1, 9), // Juneteenth, Independence Day, Labor Day
    thanksgiving, thanksgiving + 86_400_000, observed(day(12, 25)), // Thanksgiving + the Friday after, Christmas
  ].map(iso).filter((d) => d.startsWith(String(y))));
}

// The local date, hour and weekday of a moment, in the team's timezone.
function local(t: number, timeZone: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short" }).formatToParts(t).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), hour: Number(p.hour) + Number(p.minute) / 60, weekday: p.weekday };
}
function isOpen(p: { y: number; m: number; d: number; weekday: string }, h: Hours): boolean {
  if (p.weekday === "Sat" || p.weekday === "Sun") return false;
  const date = `${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
  if (h.closed_dates?.includes(date)) return false;
  return !(h.skip_us_holidays ?? true) || !usHolidays(p.y).has(date);
}

// The moment it is `hour` o'clock on that local date, in the team's timezone (handles daylight saving).
function at(y: number, m: number, d: number, hour: number, timeZone: string): number {
  const guess = Date.UTC(y, m - 1, d, hour);
  const seen = local(guess, timeZone);
  const offset = Date.UTC(seen.y, seen.m - 1, seen.d, Math.floor(seen.hour), Math.round((seen.hour % 1) * 60)) - guess;
  return guess - offset;
}

// The next business morning (start hour). Before opening on a business day, that same morning.
export function nextBusinessMorning(t: number, h: Hours): number {
  const now = local(t, h.timezone);
  if (isOpen(now, h) && now.hour < h.start_hour) return at(now.y, now.m, now.d, h.start_hour, h.timezone);
  let probe = t;
  for (;;) {
    probe += 86_400_000;
    const p = local(probe, h.timezone);
    if (isOpen(p, h)) return at(p.y, p.m, p.d, h.start_hour, h.timezone);
  }
}

// One step: a few hours later if it fits in the same business day (and the last step was not already same-day),
// otherwise the next business morning. So never two reminders on the same day.
export function nextReminder(prev: number, prevWasSameDay: boolean, h: Hours): { at: number; sameDay: boolean } {
  const p = local(prev, h.timezone);
  if (isOpen(p, h) && !prevWasSameDay) {
    const begin = p.hour < h.start_hour ? at(p.y, p.m, p.d, h.start_hour, h.timezone) : prev;
    const later = begin + h.same_day_gap_hours * 3_600_000;
    if (later <= at(p.y, p.m, p.d, h.end_hour, h.timezone)) return { at: later, sameDay: true };
  }
  return { at: nextBusinessMorning(prev, h), sameDay: false };
}

// When each reminder is due, and (last) when the agent gives up. Decisions 12, 55, 58.
// Test timing: minutes after the question. Live: business-hours steps; give up the next business morning after the last reminder.
export function reminderTimes(askedAt: number, cfg: Hours & { count: number; test_after_minutes?: number[] }): number[] {
  if (cfg.test_after_minutes?.length) {
    const m = cfg.test_after_minutes.slice(0, cfg.count), last = m.at(-1)!, gap = m.length > 1 ? last - m.at(-2)! : last;
    return [...m, last + gap].map((x) => askedAt + x * 60_000);
  }
  const times: number[] = [];
  let step = { at: askedAt, sameDay: false };
  for (let i = 0; i < cfg.count; i++) { step = nextReminder(step.at, step.sameDay, cfg); times.push(step.at); }
  times.push(nextBusinessMorning(step.at, cfg));
  return times;
}

// `due` = reminderTimes(...). The last entry is the give-up time.
export function reminderStep(due: number[], sent: number, now: number, replied: boolean):
  "wait" | "remind" | "no_response" | "stopped" {
  if (replied) return "stopped"; // reply handling takes over
  if (sent < due.length - 1) return now >= due.at(sent)! ? "remind" : "wait";
  return now >= due.at(-1)! ? "no_response" : "wait";
}

// ---------- Closing the loop: status changes (decision 61) ----------

export const STATUS_MESSAGES: Record<string, string> = {
  "Backlog": "The PM has reviewed this and added it to the backlog. It isn't scheduled yet.",
  "Candidate": "The PM has reviewed this and marked it as a candidate for the roadmap.",
  "In Progress": "Good news: work on this has started.",
  "Done": "This has been completed.",
  "Won't Do": "The PM has reviewed this and decided not to build it for now.",
  "Duplicate": "The PM has marked this as a duplicate of an existing request.",
  "Needs More Info": "The PM needs a bit more information on this. Please check the questions above or the ticket's comments.",
  // Triage and Pending Deletion are internal: no message.
};

export function statusMessage(status: string, ticket: { identifier: string; url: string }, pmCommented: boolean, skip: string[] = []): string | null {
  const base = skip.includes(status) ? undefined : STATUS_MESSAGES[status];
  if (!base) return null;
  return pmCommented ? `${base}\nThe PM left a note. Click here to view the PM's comment: <${ticket.url}|${ticket.identifier}>` : base;
}

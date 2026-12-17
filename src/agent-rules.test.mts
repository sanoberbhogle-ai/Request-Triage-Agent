import { test } from "node:test";
import assert from "node:assert/strict";
import {
  findTicketId, isFromApprovedBot, mentionedUserIds, customersLine,
  mergeDescription, hasSummary, chooseLabels, DIVIDER, SUMMARY_HEADING,
} from "./agent-rules.mts";

test("finds the ticket id from the link, whatever the wording", () => {
  assert.equal(findTicketId({ text: "Ticket created: <https://linear.app/ledgerline/issue/PRA-7/some-title|PRA-7>" }, "PRA"), "PRA-7");
  assert.equal(findTicketId({ text: "Done! <https://linear.app/ledgerline/issue/PRA-12>" }, "PRA"), "PRA-12");
  // Linear's bot may put the link in blocks instead of text.
  assert.equal(findTicketId({ text: "", blocks: [{ url: "https://linear.app/ledgerline/issue/PRA-3/x" }] }, "PRA"), "PRA-3");
});

test("ignores other teams' tickets and plain mentions without a link", () => {
  assert.equal(findTicketId({ text: "<https://linear.app/ledgerline/issue/PROD-99|PROD-99>" }, "PRA"), null);
  assert.equal(findTicketId({ text: "Is this the same as PRA-12?" }, "PRA"), null);
});

test("only thread replies from an approved bot count", () => {
  const base = { type: "message", channel: "C1", ts: "2", thread_ts: "1", bot_id: "BOK" };
  assert.equal(isFromApprovedBot(base, "C1", ["BOK"]), true);
  assert.equal(isFromApprovedBot({ ...base, bot_id: "BOTHER" }, "C1", ["BOK"]), false);
  assert.equal(isFromApprovedBot({ ...base, bot_id: undefined, user: "U1" }, "C1", ["BOK"]), false);
  assert.equal(isFromApprovedBot({ ...base, thread_ts: undefined }, "C1", ["BOK"]), false);
  assert.equal(isFromApprovedBot({ ...base, channel: "C2" }, "C1", ["BOK"]), false);
});

test("finds mentioned people and the Customers line", () => {
  assert.deepEqual(mentionedUserIds("cc <@U0EXAMPLE01> and <@U123>"), ["U0EXAMPLE01", "U123"]);
  assert.equal(customersLine("Ask: bulk wipe\nCustomers: Acme Dental, Northwind Labs\nWhy: ..."), "Acme Dental, Northwind Labs");
  assert.equal(customersLine("*Customers:* Acme Dental"), "Acme Dental");
  assert.equal(customersLine("no customer here"), null);
});

test("the original request below the divider is never changed", () => {
  const original = `${DIVIDER}\n\nPlease add bulk wipe.\n\nSlack thread: x`;
  const first = mergeDescription(original, `## ${SUMMARY_HEADING}\nv1`);
  const second = mergeDescription(first, `## ${SUMMARY_HEADING}\nv2`);
  assert.ok(second.endsWith(original));
  assert.ok(second.includes("v2") && !second.includes("v1"));
  assert.ok(hasSummary(second));
});

test("a ticket without our divider (Linear's own integration) keeps all its text below the divider", () => {
  const merged = mergeDescription("Text written by Linear's integration", `## ${SUMMARY_HEADING}`);
  assert.ok(merged.endsWith(`${DIVIDER}\n\nText written by Linear's integration`));
});

test("labels follow the decisions", () => {
  const a: any = { low_confidence_fields: ["impact"], sub_issues: ["a", "b"], risk_signals: [{ type: "frustration", evidence: "x" }] };
  assert.deepEqual(chooseLabels(a, { type: "hard" }, ["exec_cc"]), ["waiting", "escalated", "low_confidence", "multi_issue", "frustration"]);
  const b: any = { low_confidence_fields: [], sub_issues: [], risk_signals: [] };
  assert.deepEqual(chooseLabels(b, { type: "soft" }, []), ["ready"]);
});

import { afterReply, isHumanThreadReply, nextLabelNames } from "./agent-rules.mts";

test("after a reply: done if nothing important is missing, one extra try, then hand to the PM", () => {
  assert.equal(afterReply("none", 1), "done");
  assert.equal(afterReply("soft", 1), "soft_followup");  // must-haves in: one short question
  assert.equal(afterReply("soft", 2), "done");
  assert.equal(afterReply("hard", 1), "ask_again");      // must-haves still missing: one more question
  assert.equal(afterReply("hard", 2), "give_up");
});

test("only a person's thread reply counts, never a bot", () => {
  const base = { type: "message", channel: "C1", ts: "2", thread_ts: "1", user: "U1" };
  assert.equal(isHumanThreadReply(base, "C1"), true);
  assert.equal(isHumanThreadReply({ ...base, bot_id: "B1" }, "C1"), false);
  assert.equal(isHumanThreadReply({ ...base, thread_ts: undefined }, "C1"), false);
  assert.equal(isHumanThreadReply({ ...base, subtype: "message_changed" }, "C1"), false);
});

test("recalculated labels swap out, others stay", () => {
  const names = nextLabelNames(["waiting-on-requester", "escalated", "Bug"], ["ready-for-review"], ["waiting-on-requester", "ready-for-review", "low-confidence"]);
  assert.deepEqual(names.sort(), ["Bug", "escalated", "ready-for-review"]);
});

import { escalationStep } from "./agent-rules.mts";

test("escalation clock: ask, wait, ask again, wait, ping unconfirmed", () => {
  const cfg = { secondAskMin: 120, pingAfterMin: 15 };
  const t0 = 1_000_000;
  const e: any = { reasons: ["churn"], evidence: [], askMessage: "How big is the account?", startedAt: t0 };
  assert.equal(escalationStep(e, t0 + 119 * 60_000, cfg, false), "wait");
  assert.equal(escalationStep(e, t0 + 120 * 60_000, cfg, false), "ask_again");
  e.secondAskAt = t0 + 120 * 60_000;
  assert.equal(escalationStep(e, t0 + 134 * 60_000, cfg, false), "wait");
  assert.equal(escalationStep(e, t0 + 135 * 60_000, cfg, false), "ping_unconfirmed");
  e.pingedAt = t0 + 135 * 60_000;
  assert.equal(escalationStep(e, t0 + 999 * 60_000, cfg, true), "finished");
});

test("escalation: a reply, or nothing to ask, pings the PM right away", () => {
  const cfg = { secondAskMin: 120, pingAfterMin: 15 };
  assert.equal(escalationStep({ reasons: ["churn"], evidence: [], askMessage: "q", startedAt: 0 }, 1, cfg, true), "ping_confirmed");
  assert.equal(escalationStep({ reasons: ["deal_breaker"], evidence: [], askMessage: null, startedAt: 0 }, 1, cfg, false), "ping_confirmed");
});

import { stageMessage, threadTsFromPermalink, stageStep } from "./agent-rules.mts";

test("stage messages, with a link only when the PM left a comment", () => {
  const t = { identifier: "PRA-4", url: "https://linear.app/ledgerline/issue/PRA-4" };
  assert.equal(stageMessage("Next quarter", t, false), "The PM has reviewed this and targeted it for next quarter.");
  assert.match(stageMessage("Next quarter", t, true)!, /view the PM's comment: <https:\/\/linear\.app\/ledgerline\/issue\/PRA-4\|PRA-4>/);
  assert.equal(stageMessage("Something else", t, false), null);
});

test("finds the thread from the Slack link in the ticket", () => {
  assert.equal(threadTsFromPermalink("Slack thread: https://ledgerline.slack.com/archives/C0123REQUEST/p1797352605063429?x"), "1797352605.063429");
  assert.equal(threadTsFromPermalink("no link"), null);
});

test("a stage is announced once, only after it stays put for 20 seconds", () => {
  let s = stageStep("Next quarter", undefined, 0);
  assert.equal(s.action, "note");
  assert.equal(stageStep("Next quarter", s.next, 10_000).action, "nothing");       // not settled yet
  const a = stageStep("Next quarter", s.next, 20_000);
  assert.equal(a.action, "announce");
  assert.equal(stageStep("Next quarter", a.next, 999_000).action, "nothing");      // never twice
  const moved = stageStep("Future", a.next, 1_000_000);                             // PM changes it later
  assert.equal(moved.action, "note");
  assert.equal(stageStep("Future", moved.next, 1_020_000).action, "announce");
});

test("a mis-drag that is fixed within 20 seconds is never announced", () => {
  const s = stageStep("Won't do", undefined, 0);
  const fixed = stageStep("Next quarter", s.next, 10_000);
  assert.equal(fixed.action, "note");
  assert.equal(stageStep("Next quarter", fixed.next, 30_000).action, "announce");
});

import { reminderStep, reminderTimes } from "./agent-rules.mts";

const HOURS = { timezone: "America/New_York", start_hour: 9, end_hour: 17, same_day_gap_hours: 3, count: 3 };
const ny = (t: number) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", hour: "numeric", minute: "2-digit" }).format(t);

test("test timing: reminders at 5, 10, 15 minutes, give up at 20", () => {
  const due = reminderTimes(0, { ...HOURS, test_after_minutes: [5, 10, 15] });
  assert.deepEqual(due.map((t) => t / 60_000), [5, 10, 15, 20]);
  assert.equal(reminderStep(due, 0, 4 * 60_000, false), "wait");
  assert.equal(reminderStep(due, 0, 5 * 60_000, false), "remind");
  assert.equal(reminderStep(due, 3, 20 * 60_000, false), "no_response");
  assert.equal(reminderStep(due, 1, 99 * 60_000, true), "stopped");
});

test("Monday morning: +3 hours, Tuesday morning, +3 hours, give up Wednesday morning", () => {
  const due = reminderTimes(Date.parse("2026-12-14T09:30:00-05:00"), HOURS);
  assert.deepEqual(due.map(ny), ["Mon 12:30 PM", "Tue 9:00 AM", "Tue 12:00 PM", "Wed 9:00 AM"]);
});

test("Monday end of day: Tuesday morning, +3 hours, Wednesday morning, give up Thursday", () => {
  const due = reminderTimes(Date.parse("2026-12-14T16:30:00-05:00"), HOURS);
  assert.deepEqual(due.map(ny), ["Tue 9:00 AM", "Tue 12:00 PM", "Wed 9:00 AM", "Thu 9:00 AM"]);
});

test("Friday end of day: Monday morning, +3 hours, Tuesday morning, give up Wednesday", () => {
  const due = reminderTimes(Date.parse("2026-12-11T16:30:00-05:00"), HOURS);
  assert.deepEqual(due.map(ny), ["Mon 9:00 AM", "Mon 12:00 PM", "Tue 9:00 AM", "Wed 9:00 AM"]);
});

test("weekend and early-morning asks start from the next opening", () => {
  assert.deepEqual(reminderTimes(Date.parse("2026-12-12T11:00:00-05:00"), HOURS).map(ny), ["Mon 9:00 AM", "Mon 12:00 PM", "Tue 9:00 AM", "Wed 9:00 AM"]);
  assert.deepEqual(reminderTimes(Date.parse("2026-12-14T07:00:00-05:00"), HOURS).map(ny), ["Mon 12:00 PM", "Tue 9:00 AM", "Tue 12:00 PM", "Wed 9:00 AM"]);
});

import { usHolidays } from "./agent-rules.mts";

test("US holidays: 2026 dates, weekend holidays observed on Friday or Monday", () => {
  const h = usHolidays(2026);
  for (const d of ["2026-01-01", "2026-01-19", "2026-02-16", "2026-05-25", "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-11-27", "2026-12-25"]) assert.ok(h.has(d), d);
  assert.ok(!h.has("2026-07-04"), "July 4 2026 is a Saturday, observed Friday July 3");
  assert.ok(usHolidays(2027).has("2027-12-31"), "Jan 1 2028 is a Saturday, observed Dec 31 2027");
});

test("reminders skip holidays: asked the day before Thanksgiving, and on Christmas Eve", () => {
  const day = (t: number) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric" }).format(t);
  assert.deepEqual(reminderTimes(Date.parse("2026-11-25T16:30:00-05:00"), HOURS).map(day), ["Nov 30, 9 AM", "Nov 30, 12 PM", "Dec 1, 9 AM", "Dec 2, 9 AM"]);
  assert.deepEqual(reminderTimes(Date.parse("2026-12-24T16:30:00-05:00"), HOURS).slice(0, 1).map(day), ["Dec 28, 9 AM"]);
  assert.deepEqual(reminderTimes(Date.parse("2026-12-24T16:30:00-05:00"), { ...HOURS, closed_dates: ["2026-12-28"] }).slice(0, 1).map(day), ["Dec 29, 9 AM"]);
});

import { statusMessage } from "./agent-rules.mts";

test("status messages: known statuses, no message for internal ones or ones switched off", () => {
  const t = { identifier: "PRA-4", url: "https://linear.app/ledgerline/issue/PRA-4" };
  assert.equal(statusMessage("Backlog", t, false), "The PM has reviewed this and added it to the backlog. It isn't scheduled yet.");
  assert.match(statusMessage("Won't Do", t, true)!, /view the PM's comment: <https:\/\/linear\.app\/ledgerline\/issue\/PRA-4\|PRA-4>/);
  assert.equal(statusMessage("Triage", t, false), null);
  assert.equal(statusMessage("Pending Deletion", t, false), null);
  assert.equal(statusMessage("Done", t, false, ["Done", "Duplicate"]), null); // at go-live, Linear posts these itself
});

import { keepEscalation } from "./agent-rules.mts";

test("one escalation ping per ticket: a started or pinged escalation is never restarted", () => {
  const pinged: any = { reasons: ["deal_breaker"], evidence: [], askMessage: "q", startedAt: 0, pingedAt: 60_000 };
  const fresh: any = { reasons: ["deal_breaker"], evidence: [], askMessage: "q", startedAt: 999_000 };
  assert.equal(keepEscalation(pinged, fresh), pinged);
  assert.equal(keepEscalation(undefined, fresh), fresh);
  assert.equal(escalationStep(keepEscalation(pinged, fresh), 999_999, { secondAskMin: 5, pingAfterMin: 5 }, true), "finished");
});

import { remindersFor, REMINDERS, SOFT_REMINDER, REMINDER_COUNTS } from "./agent-rules.mts";

test("reminder counts: 3 first, 2 when must-haves are still missing, 1 when only the rest is missing", () => {
  assert.deepEqual(remindersFor("hard", REMINDER_COUNTS.first), REMINDERS);
  assert.deepEqual(remindersFor("hard", REMINDER_COUNTS.mustHavesMissing), [REMINDERS[0], REMINDERS[2]]); // ends with "Last reminder"
  assert.deepEqual(remindersFor("soft", REMINDER_COUNTS.mustHavesIn), [SOFT_REMINDER]);
  const test = { ...HOURS, test_after_minutes: [5, 10, 15] };
  assert.deepEqual(reminderTimes(0, { ...test, count: 2 }).map((t) => t / 60_000), [5, 10, 15]);
  assert.deepEqual(reminderTimes(0, { ...test, count: 1 }).map((t) => t / 60_000), [5, 10]);
});

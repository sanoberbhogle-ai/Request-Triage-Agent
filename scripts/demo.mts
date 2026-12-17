// THE DEMO. Shows the whole agent on five synthetic requests, with no Slack, no Linear and no API key.
//
//   npm run demo             uses the saved brain answers in demo/recorded/ (free, offline)
//   npm run demo -- --live   asks Claude for fresh answers (needs ANTHROPIC_API_KEY or `ant auth login`)
//   npm run demo -- --record same as --live, and saves the answers to demo/recorded/
//
// Everything after the brain is the real code the live agent runs: decide.mts (escalation and the
// final ask) and agent-rules.mts (labels, the ticket summary, the notes comment, reminders).
// Only Slack and Linear are printed instead of called.

import { readFileSync, writeFileSync } from "node:fs";
import { config } from "../src/env.mts";
import { enrich, type BrainAnswer } from "../src/brain.mts";
import { escalationReasons, finalAsk } from "../src/decide.mts";
import { chooseLabels, summaryBlock, noteComment, mentionedUserIds, customersLine, DIVIDER, REMINDERS, NO_RESPONSE_MESSAGE } from "../src/agent-rules.mts";
import { plainText } from "../src/intake-rules.mts";

const live = process.argv.includes("--live") || process.argv.includes("--record");
const record = process.argv.includes("--record");
const only = process.argv.slice(2).filter((a) => !a.startsWith("--"));

const rules = { triggers: config.escalation.triggers, execIds: config.escalation.execs.map((x: any) => x.slack_id) };
const label = (key: string) => config.linear.labels[key] ?? key;
const scenarios = JSON.parse(readFileSync(new URL("../demo/scenarios.json", import.meta.url), "utf8"));
const recordedFile = (name: string) => new URL(`../demo/recorded/${name}.json`, import.meta.url);

// ANSI colours, skipped when the output is not a terminal (for example piped to a file).
const tty = process.stdout.isTTY;
const c = (code: number) => (s: string) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = c(1), dim = c(2), cyan = c(36), yellow = c(33), magenta = c(35), green = c(32);
const indent = (s: string, pad = "    ") => s.split("\n").map((l) => pad + l).join("\n");

async function brain(name: string, text: string, customers: string | null, thread?: string): Promise<{ answer: BrainAnswer; cost: number }> {
  if (!live) return { answer: JSON.parse(readFileSync(recordedFile(name), "utf8")).answer, cost: 0 };
  const result = await enrich(text, { customers, thread });
  if (!result.answer) throw new Error(`the brain's answer was not valid: ${result.problems.join("; ")}`);
  if (record) writeFileSync(recordedFile(name), JSON.stringify({ _note: `Recorded from ${config.brain.model} on ${new Date().toISOString().slice(0, 10)}`, answer: result.answer }, null, 2) + "\n");
  return { answer: result.answer, cost: result.cost };
}

function slack(who: string, text: string) {
  console.log(`  ${cyan(bold(who))}\n${indent(text)}\n`);
}

const unknown = only.filter((id) => !scenarios.some((x: any) => x.id === id));
if (unknown.length) {
  console.error(`Unknown scenario id: ${unknown.join(", ")}. Pick from ${scenarios.map((x: any) => x.id).join(", ")}, or give none to run them all.`);
  process.exit(1);
}

let ticketNo = 40;
let totalCost = 0;
console.log(bold(`\nProduct Request Agent demo: ${live ? `live answers from ${config.brain.model}` : "saved brain answers (offline)"}`));
console.log(dim("Fictional product: Ledgerline, a B2B invoicing app. Slack and Linear are printed, not called.\n"));

for (const s of scenarios.filter((x: any) => !only.length || only.includes(x.id))) {
  const id = `${config.linear.team_key}-${++ticketNo}`;
  console.log(bold(`━━━ ${s.id}: ${s.title} ━━━\n`));
  console.log(magenta("  Slack, request channel"));
  slack(s.requester, s.text);
  slack("Linear", `Ticket created: ${id}`);

  const raw = s.text;
  const { answer, cost } = await brain(s.id, plainText(raw), customersLine(raw));
  totalCost += cost;
  const reasons = escalationReasons(answer, mentionedUserIds(raw), rules);
  const ask = finalAsk(answer, reasons);

  if (ask.type !== "none" && ask.message) slack("Product Request Agent", ask.message);
  let final = { answer, ask: ask as { type: string; fields: string[] } };

  if (s.reply && ask.type === "hard") {
    slack(s.requester, s.reply);
    const thread = `Agent: ${ask.message}\n\nRequester: ${s.reply}`;
    const again = await brain(`${s.id}-reply`, plainText(raw), customersLine(raw), thread);
    totalCost += again.cost;
    const reasons2 = escalationReasons(again.answer, mentionedUserIds(raw), rules);
    const ask2 = finalAsk(again.answer, reasons2);
    slack("Product Request Agent", ask2.type === "none" ? "Thanks, that's everything the PM needs. I've updated the ticket." : ask2.message ?? "");
    final = { answer: again.answer, ask: ask2.type === "none" ? { type: "answered", fields: [] } : ask2 };
  } else if (ask.type === "hard" && !reasons.length) {
    console.log(dim(`  No reply? Reminders in business hours, then: "${NO_RESPONSE_MESSAGE.slice(0, 60)}..."`));
    console.log(dim(`  First reminder: "${REMINDERS[0]}"\n`));
  }

  if (reasons.length) {
    console.log(yellow(`  Escalation clock (${reasons.join(", ")}): code checks first, it never escalates on a keyword alone.`));
    if (ask.type === "hard") {
      console.log(yellow(`  +${config.escalation.second_ask_after_minutes} min, no reply → nudge in the thread:`));
      console.log(indent(answer.urgent_followup ?? "(the urgent questions again)", "      "));
      console.log(yellow(`  +${config.escalation.ping_pm_after_second_ask_minutes} more min, still no reply → ping the PM in the review channel, marked UNCONFIRMED`));
    } else {
      console.log(yellow("  Details already there → ping the PM in the review channel now, marked CONFIRMED"));
    }
    console.log(indent(`Evidence: "${answer.risk_signals.find((r) => reasons.includes(r.type))?.evidence ?? "exec cc"}"`, "      ") + "\n");
  }

  const labels = chooseLabels(final.answer, final.ask, reasons).map(label);
  console.log(magenta(`  Linear ${id}`) + `   labels: ${green(labels.join(", "))}   status: Triage ${dim("(the agent never changes a status)")}`);
  console.log(indent(summaryBlock(final.answer, final.ask, `https://example.slack.com/archives/C0123/p${ticketNo}`)));
  console.log(indent(`\n${DIVIDER}\n${raw}`));
  const note = noteComment(final.answer, reasons);
  if (note) console.log(`\n  ${magenta("Linear comment")}\n${indent(note)}`);
  console.log("");
}

console.log(dim(live ? `Brain cost for this run: $${totalCost.toFixed(3)}` : "Run `npm run demo -- --live` to get fresh answers from Claude."));

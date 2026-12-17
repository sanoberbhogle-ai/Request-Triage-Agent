// THE BRAIN'S EXAM. Runs the enrich prompt on every test example and scores it against the PM's answer key.
// Writes nothing to Slack or Linear. Teaching examples are never tested (decision 24).
//
// Run:   npm run eval                    the dev set (use it while changing the prompt)
//        npm run eval -- --split test    the held-out set (run it rarely, never tune on it)
//        npm run eval -- --split all
// Only some examples:  npm run eval -- r001 s003

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { enrich, type BrainAnswer } from "../src/brain.mts";
import { config } from "../src/env.mts";
import { escalationReasons, finalAsk } from "../src/decide.mts";

const rules = { triggers: config.escalation.triggers, execIds: config.escalation.execs.map((x: any) => x.slack_id) };

const FIELDS = ["problem", "who", "workaround", "impact", "blocked", "need_by"];
const examples = JSON.parse(readFileSync(new URL("../golden/examples.json", import.meta.url), "utf8"));
const teachingIds = new Set(JSON.parse(readFileSync(new URL("../golden/teaching.json", import.meta.url), "utf8")).map((t: any) => t.id));
const promptText = readFileSync(new URL(`../${config.brain.prompt_file}`, import.meta.url), "utf8");
const promptVersion = promptText.match(/Prompt version:\s*(\S+)/)?.[1] ?? "unknown";

const args = process.argv.slice(2);
const splitAt = args.indexOf("--split");
const split = splitAt >= 0 ? args[splitAt + 1] : "dev";
const only = args.filter((a, i) => !a.startsWith("--") && i !== splitAt + 1);
const toRun = examples.filter((e: any) => !teachingIds.has(e.id) && (only.length ? only.includes(e.id) : split === "all" || e.split === split));

// The answer key's ask type: hard, soft or none.
function expectedAsk(e: any): string {
  return e.expected.action === "none" ? "none" : e.expected.ask_type;
}

// Answer-key risk labels, mapped to the brain's signal names. Exec visibility is plain code's job, not the brain's.
function expectedSignals(e: any): string[] {
  const map: Record<string, string> = { "deal-breaker": "deal_breaker", "renewal-risk": "renewal", churn: "churn", competitor: "competitor", frustration: "frustration" };
  return (e.expected.risk_signals ?? []).map((s: string) => map[s]).filter(Boolean);
}

// Customers: compared only when the answer key lists them. Case and spacing don't matter.
function accountsCheck(e: any, answer: BrainAnswer | null): string {
  if (!e.expected.accounts) return "";
  const norm = (l: string[]) => l.map((s) => s.toLowerCase().trim()).sort().join(", ");
  const want = norm(e.expected.accounts), got = norm(answer?.accounts ?? []);
  return want === got ? "" : `you said [${want}], agent said [${got}]`;
}

type Row = {
  id: string; group: string; pass: boolean; pestered: boolean;
  askExpected: string; askGot: string; fieldsRight: number; fieldMisses: string[];
  accountsWrong: string;
  upgraded: boolean;
  signalsMissed: string[]; signalsExtra: string[]; problems: string[]; cost: number; answer: BrainAnswer | null;
};

async function score(e: any): Promise<Row> {
  const { answer, problems, cost } = await enrich(e.text, { customers: e.account });
  const askExpected = expectedAsk(e);
  // Score the FINAL decision: the brain's suggestion after plain-code rules (decision 44).
  // "<any-exec>" in an example's cc = whichever exec is first in config.json, so examples never hold real Slack IDs.
  const cc = (e.cc ?? []).map((id: string) => (id === "<any-exec>" ? rules.execIds[0] : id));
  const final = answer ? finalAsk(answer, escalationReasons(answer, cc, rules)) : null;
  const askGot = final?.type ?? "invalid";
  const fieldMisses = FIELDS.filter((f) => answer?.fields[f]?.state !== e.expected.fields[f].label)
    .map((f) => `${f}: you said ${e.expected.fields[f].label}, agent said ${answer?.fields[f]?.state ?? "nothing"}`);
  const got = new Set((answer?.risk_signals ?? []).map((s) => s.type));
  const want = expectedSignals(e);
  return {
    id: e.id,
    group: e.group,
    // Pass = the agent took the right action (decision 14).
    pass: askGot === askExpected,
    // The worse mistake: a good request (soft or none) treated as incomplete (hard).
    pestered: askGot === "hard" && askExpected !== "hard",
    askExpected, askGot,
    fieldsRight: FIELDS.length - fieldMisses.length,
    fieldMisses,
    accountsWrong: accountsCheck(e, answer),
    upgraded: final?.upgraded ?? false,
    signalsMissed: want.filter((s) => !got.has(s)),
    signalsExtra: [...got].filter((s) => !want.includes(s)),
    problems, cost, answer,
  };
}

// Run a few at a time to keep it quick.
async function runAll(items: any[], parallel = 4): Promise<Row[]> {
  const results: Row[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await score(items[i]);
      process.stdout.write(`${results[i].pass ? "." : "x"}`);
    }
  }
  await Promise.all(Array.from({ length: parallel }, worker));
  console.log();
  return results;
}

console.log(`Prompt ${promptVersion}, model ${config.brain.model}, ${toRun.length} examples (split: ${only.length ? "picked by id" : split})`);
const rows = await runAll(toRun);

console.log("\n id     result  ask (yours -> agent)   fields  notes");
for (const r of rows) {
  const notes = [
    r.pestered ? "PESTERED a good request" : "",
    r.problems.length ? `invalid answer: ${r.problems.join("; ")}` : "",
    r.upgraded ? "code upgraded to hard (escalation + unclear impact)" : "",
    r.accountsWrong ? `customers: ${r.accountsWrong}` : "",
    r.signalsMissed.length ? `missed signal: ${r.signalsMissed.join(", ")}` : "",
    r.signalsExtra.length ? `extra signal: ${r.signalsExtra.join(", ")}` : "",
  ].filter(Boolean).join(" | ");
  console.log(` ${r.id.padEnd(6)} ${r.pass ? "PASS" : "MISS"}    ${(r.askExpected + " -> " + r.askGot).padEnd(20)}  ${r.fieldsRight}/6     ${notes}`);
}

const passed = rows.filter((r) => r.pass).length;
const pestered = rows.filter((r) => r.pestered).length;
const fieldTotal = rows.reduce((n, r) => n + r.fieldsRight, 0);
const cost = rows.reduce((n, r) => n + r.cost, 0);
const passMark = Math.ceil((25 / 30) * rows.length);

console.log(`
Right action:        ${passed}/${rows.length}   (pass mark ${passMark}, from 25 of 30)
Pestered good ones:  ${pestered}        (must be 1 or fewer)
Field states right:  ${fieldTotal}/${rows.length * 6}
Cost:                $${cost.toFixed(3)} total, $${(cost / rows.length).toFixed(3)} per request
Verdict:             ${passed >= passMark && pestered <= 1 ? "PASS" : "NOT YET"}`);

console.log("\nField misses, for reading together:");
for (const r of rows) for (const m of r.fieldMisses) console.log(`  ${r.id}  ${m}`);

mkdirSync(new URL("../results/", import.meta.url), { recursive: true });
const file = new URL(`../results/eval-${promptVersion}-${only.length ? "picked" : split}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.json`, import.meta.url);
writeFileSync(file, JSON.stringify({ promptVersion, model: config.brain.model, split: only.length ? "picked" : split, rows }, null, 2));
console.log(`\nFull answers saved to ${file.pathname}`);

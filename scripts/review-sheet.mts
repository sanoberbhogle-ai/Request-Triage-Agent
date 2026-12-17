// Writes golden/REVIEW.md: a readable sheet for the PM to check the answer keys.
// Run: npx tsx scripts/review-sheet.mts
import { readFileSync, writeFileSync } from "node:fs";

const examples = JSON.parse(readFileSync(new URL("../golden/examples.json", import.meta.url), "utf8"));
const FIELDS = ["problem", "who", "workaround", "impact", "blocked", "need_by"];
const out: string[] = [
  "# Answer key review",
  "",
  "For each example: read the request, then check my labels. Write your verdict on the **Your verdict** line: `ok`, or what should change.",
  "States: complete, answered_none (they said there is none), missing (nothing said), too_vague (said, but not usable).",
  "Ask: hard (must reply, gets waiting-on-requester), soft (optional, goes to ready-for-review), none.",
  "",
];
for (const e of examples) {
  const k = e.expected;
  const draft = String(e.labeled_by ?? "").includes("claude-draft");
  out.push(`---`, ``, `## ${e.id} [${e.split}]: ${e.group}${draft ? "  (Claude's draft, please check)" : "  (your labels)"}`, ``);
  out.push(`**Customers on the form:** ${e.account ?? "(empty)"}${e.cc ? `  |  **cc:** ${e.cc.join(", ")}` : ""}`, ``);
  out.push("**Request:**", "", ...String(e.text).split("\n").map((l: string) => `> ${l}`), "");
  out.push("| Field | My label | Why / value |", "|---|---|---|");
  for (const f of FIELDS) out.push(`| ${f} | ${k.fields[f].label} | ${(k.fields[f].value ?? "").toString().replace(/\|/g, "/")} |`);
  out.push("");
  out.push(`**Ask:** ${k.action === "none" ? "none" : k.ask_type}${k.ask_about?.length ? ` (about: ${k.ask_about.join(", ")})` : ""}`);
  out.push(`**Signals:** ${(k.risk_signals ?? []).join(", ") || "none"}${k.accounts ? `  |  **Customers:** ${k.accounts.join(", ") || "none named"}` : ""}`);
  if (e.notes) out.push(`**Notes:** ${e.notes}`);
  out.push("", "**Your verdict:** ", "");
}
writeFileSync(new URL("../golden/REVIEW.md", import.meta.url), out.join("\n"));
console.log(`Wrote golden/REVIEW.md (${examples.length} examples)`);

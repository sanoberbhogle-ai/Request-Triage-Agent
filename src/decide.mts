// PLAIN CODE that turns the brain's suggestion into the final decision.
// The brain suggests; this file decides (decision 7). No AI here, so it is predictable and testable.

import type { BrainAnswer } from "./brain.mts";

export type Rules = {
  triggers: string[];             // config.escalation.triggers
  execIds: string[];              // Slack user IDs from config.escalation.execs
};

// Why this ticket should be escalated, if at all. Exec cc comes from code (the brain never sees the exec list).
export function escalationReasons(answer: BrainAnswer, ccIds: string[], rules: Rules): string[] {
  const reasons = new Set<string>();
  for (const s of answer.risk_signals) if (rules.triggers.includes(s.type)) reasons.add(s.type);
  if (rules.triggers.includes("exec_cc") && ccIds.some((id) => rules.execIds.includes(id))) reasons.add("exec_cc");
  return [...reasons];
}

const FALLBACK_IMPACT_QUESTION =
  "To help PM judge how urgent this is: who is affected, how often does it happen, and what does it cost (time, money, risk) if it is not built?";

// Decision 44: if a ticket would escalate and impact is not clear, always ask properly (hard ask).
// Check first, then escalate (decision 30).
export function finalAsk(answer: BrainAnswer, reasons: string[]): { type: string; fields: string[]; message: string | null; upgraded: boolean } {
  const ask = answer.ask;
  const impactState = answer.fields.impact?.state;
  const impactUnclear = impactState === "too_vague" || impactState === "missing";
  if (!reasons.length || !impactUnclear || (ask.type === "hard" && ask.fields.includes("impact"))) {
    return { ...ask, upgraded: false };
  }
  const question = answer.impact_question || FALLBACK_IMPACT_QUESTION;
  return {
    type: "hard",
    fields: ["impact", ...ask.fields.filter((f) => f !== "impact")],
    // A hard ask may already open with urgent deal questions, so the impact question goes after it.
    // A soft or no ask had nothing important, so the impact question leads.
    message: !ask.message ? question : ask.type === "hard" ? `${ask.message}\n\n${question}` : `${question}\n\n${ask.message}`,
    upgraded: true,
  };
}

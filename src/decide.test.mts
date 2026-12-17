import { test } from "node:test";
import assert from "node:assert/strict";
import { escalationReasons, finalAsk } from "./decide.mts";

const rules = { triggers: ["deal_breaker", "churn", "renewal", "exec_cc"], execIds: ["UEXEC"] };

function answer(impact: string, askType: string, signals: string[] = []): any {
  return {
    fields: { impact: { state: impact, value: null } },
    risk_signals: signals.map((type) => ({ type, evidence: "quote" })),
    impact_question: "How many tickets a week, and what does it cost?",
    ask: { type: askType, fields: askType === "soft" ? ["blocked", "need_by"] : [], message: askType === "soft" ? "Anyone blocked? If not, no need to reply." : null },
  };
}

test("an exec in cc is an escalation reason; other people are not", () => {
  assert.deepEqual(escalationReasons(answer("complete", "none"), ["UEXEC"], rules), ["exec_cc"]);
  assert.deepEqual(escalationReasons(answer("complete", "none"), ["USOMEONE"], rules), []);
});

test("competitor and frustration are labels, not escalation reasons", () => {
  assert.deepEqual(escalationReasons(answer("complete", "none", ["competitor", "frustration"]), [], rules), []);
});

test("escalation + vague impact upgrades a soft ask to hard, impact question first", () => {
  const a = answer("too_vague", "soft");
  const out = finalAsk(a, escalationReasons(a, ["UEXEC"], rules));
  assert.equal(out.type, "hard");
  assert.equal(out.upgraded, true);
  assert.deepEqual(out.fields, ["impact", "blocked", "need_by"]);
  assert.match(out.message!, /^How many tickets a week.*\n\nAnyone blocked/s);
});

test("a hard ask that already has urgent questions keeps them first; impact goes after", () => {
  const a = answer("too_vague", "hard");
  a.ask = { type: "hard", fields: ["who"], message: "Is Northwind a prospect?" };
  const out = finalAsk(a, ["deal_breaker"]);
  assert.match(out.message!, /^Is Northwind a prospect\?\n\nHow many tickets/);
});

test("escalation with clear impact is left alone", () => {
  const a = answer("complete", "soft", ["deal_breaker"]);
  assert.equal(finalAsk(a, escalationReasons(a, [], rules)).upgraded, false);
});

test("vague impact without escalation is left alone (low-confidence label instead)", () => {
  const a = answer("too_vague", "soft");
  assert.equal(finalAsk(a, escalationReasons(a, [], rules)).type, "soft");
});

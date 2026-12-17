# Eval results

`npm run eval` writes one JSON file per run here (ignored by Git). Each file has the prompt version, the model, the split, and every example's answer and score.

## Prompt history on the original dataset

The agent was first tuned on 15 real requests from a product team (kept private). Same model throughout (Claude Sonnet 5.5). "Right action" means the final decision (hard ask, soft ask or nothing) matched the PM's answer key. "Pestered" counts good requests the agent wrongly asked for more.

| Prompt | What changed | Right action | Pestered | Field states right | Cost per request |
| --- | --- | --- | --- | --- | --- |
| v2 | First full prompt (2 runs) | 9 to 10 of 14 | 4 to 5 | 70 of 84 (83%) | $0.76, then $0.015 after the hidden-context fix (decision 41) |
| v3 | "No customer named = ask", answer key relabeled (decision 42) | 14 of 15 | 1 | 81 of 90 (90%) | $0.017 |
| v4 | Company glossary (decision 43), 2 runs | 14 to 15 of 15 | 0 | 82 to 84 of 90 | $0.010 |
| v5 to v8 | Urgent questions first, churn and renewal wording (decision 51), 5 runs | 15 of 15 | 0 | 81 to 84 of 90 | $0.011 to $0.018 |
| v9 | HubSpot facts | 15 of 15 | 0 | 81 of 90 (90%) | $0.018 |

**Read with care:** 15 examples is small, and the prompt was tuned on those same 15. That is why the public set adds a held-out `test` split.

## Synthetic Ledgerline set (this repo)

Prompt v10 is v9 with the company words swapped for Ledgerline's. The set has 30 `dev` examples (15 rewritten from the original cases, plus 15 new ones: exec cc, renewal, bugs, competitors, end clients, multi-issue, thin answers and more) and 10 held-out `test` examples (prompt injection, jargon, churn, frustration, customers split by spaces, and more).

| Prompt | Split | Runs | Right action | Pestered | Field states right | Cost per request |
| --- | --- | --- | --- | --- | --- | --- |
| v10 | dev | 1 | 29 of 30 | 1 | 166 of 180 (92%) | $0.015 |
| v10 | test (held out) | 1 | 9 of 10 | 1 | 58 of 60 (97%) | $0.012 |

Both splits pass (pass mark: 25 of 30 right on dev, 9 of 10 on test, and at most 1 good request pestered). Run on Dec 17, 2026 through the Claude Code CLI provider.

**What the misses show.** Both misses are the same kind: the agent asked a hard question where the answer key wanted a soft one, because it judged one field too vague.

- a009 (dev): a two-part onboarding request from Bluepeak Legal. The agent called "who" too vague even though the customer is named. "Bluepeak's onboarding call" doesn't say which users hit the bug, so this is a judgment call, not a clear error.
- h006 (test): "Their approvers click approve on each one. It's annoying." The agent called the problem too vague and also flagged frustration. The answer key says the problem is clear and only the impact is vague, so the agent should flag it, not chase it.

The held-out split scoring close to dev suggests the prompt isn't overfit to the dev examples. One run per split is thin, though. Answers vary a little between runs, so the next step is 3 dev runs to see the spread, then a prompt fix for "don't escalate to a hard ask over one vague field" checked against both splits.

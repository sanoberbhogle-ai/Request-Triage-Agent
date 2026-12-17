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

| Prompt | Split | Runs | Right action | Pestered | Field states right |
| --- | --- | --- | --- | --- | --- |
| v10 | dev | not run yet | | | |
| v10 | test | not run yet | | | |

Run `npm run eval` three times and `npm run eval -- --split test` once, then fill this in.

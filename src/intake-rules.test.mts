import { test } from "node:test";
import assert from "node:assert/strict";
import { isNewRequest, makeTitle, makeDescription, plainText, sameWords } from "./intake-rules.mts";

const CH = "C0123REQUEST";
const base = { type: "message", channel: CH, ts: "100.1", text: "Customers want bulk approve", user: "U1" };

test("a new top-level message from a person is a request", () => {
  assert.equal(isNewRequest(base, CH), true);
});

test("ignored: other channels, bots, edits, thread replies, empty text", () => {
  assert.equal(isNewRequest({ ...base, channel: "COTHER" }, CH), false);
  assert.equal(isNewRequest({ ...base, bot_id: "B1" }, CH), false);
  assert.equal(isNewRequest({ ...base, subtype: "message_changed" }, CH), false);
  assert.equal(isNewRequest({ ...base, thread_ts: "99.0" }, CH), false);
  assert.equal(isNewRequest({ ...base, text: "   " }, CH), false);
});

test("a thread's own parent message still counts", () => {
  assert.equal(isNewRequest({ ...base, thread_ts: "100.1" }, CH), true);
});

test("title is the first line, cleaned and shortened", () => {
  assert.equal(makeTitle("\n\n*Bulk approve*\nmore detail"), "Bulk approve");
  assert.equal(makeTitle("• Ask: export to CSV"), "Ask: export to CSV");
  assert.equal(makeTitle("x".repeat(100)).length, 80);
  assert.equal(makeTitle("   "), "Request from Slack");
});

test("Slack markup becomes plain text", () => {
  assert.equal(plainText("hi <@U123> see <https://a.com|docs> &amp; <https://b.com>"), "hi @someone see docs & https://b.com");
});

test("description keeps the original under the divider, with the thread link", () => {
  const d = makeDescription("Line one\nLine two", "https://slack/link");
  assert.match(d, /^─+ Original request \(unchanged\) ─+/);
  assert.match(d, /Line one\nLine two/);
  assert.match(d, /Slack thread: https:\/\/slack\/link$/);
});

test("same words ignores case and spacing", () => {
  assert.equal(sameWords("Bulk  approve\nplease", "bulk approve please"), true);
  assert.equal(sameWords("Bulk approve", "Bulk export"), false);
});

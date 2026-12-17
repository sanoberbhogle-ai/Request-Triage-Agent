import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "./store.mts";

test("a handled message is remembered, even after a restart", () => {
  const path = join(mkdtempSync(join(tmpdir(), "store-")), "intake.json");
  const first = new Store(path);
  assert.equal(first.get("C1", "100.1"), undefined);
  first.save("C1", "100.1", { ticket: "PRA-1", url: "u", text: "t", at: "now" });

  const afterRestart = new Store(path);
  assert.equal(afterRestart.get("C1", "100.1")?.ticket, "PRA-1");
  assert.equal(afterRestart.get("C1", "100.2"), undefined);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { pickCompany, kindOf, money, describe, type Company, type Deal } from "./hubspot.mts";

const co = (props: Record<string, string | null>, id = "1"): Company => ({ id, properties: props });
const deal = (props: Record<string, string | null>): Deal => ({ id: "d", properties: props });
const labels = (id: string) => ({ s6: "6 - Negotiate/Contract/Close", s3: "3 - Scoping" })[id] ?? id;

test("picks the exact name, accepts a single hit, refuses to guess between several", () => {
  const nw = co({ name: "Northwind" }), nwd = co({ name: "Northwind Dental" }, "2");
  assert.equal(pickCompany([nwd, nw], "northwind "), nw);
  assert.equal(pickCompany([nwd], "Northwind"), nwd);
  assert.equal(pickCompany([nwd, co({ name: "Northwind Legal" }, "3")], "Northwind"), null);
  assert.equal(pickCompany([], "Northwind"), null);
});

test("customer or prospect from the lifecycle stage", () => {
  assert.equal(kindOf(co({ lifecyclestage: "customer" })), "customer");
  assert.equal(kindOf(co({ hs_current_customer: "true", lifecyclestage: "other" })), "customer");
  assert.equal(kindOf(co({ lifecyclestage: "opportunity" })), "prospect");
  assert.equal(kindOf(co({ lifecyclestage: null })), "unknown");
});

test("money reads like a person would say it", () => {
  assert.equal(money("1200000"), "$1.2M");
  assert.equal(money("2000000"), "$2M");
  assert.equal(money("250000"), "$250K");
  assert.equal(money(null), null);
  assert.equal(money("0"), null);
});

test("facts for a customer: CARR and renewal", () => {
  const facts = describe(co({ name: "Northwind", lifecyclestage: "customer", total_active_arr: "1200000", next_renewal_date: "2027-03-01T00:00:00Z" }), [], labels);
  assert.deepEqual(facts, ["Northwind is a current customer, total active CARR $1.2M, next renewal 2027-03-01."]);
});

test("facts for a prospect: open deals with stage, close date and size; closed deals left out", () => {
  const facts = describe(co({ name: "Northwind", lifecyclestage: "opportunity" }), [
    deal({ dealname: "Northwind new", dealstage: "s6", closedate: "2027-01-15T00:00:00Z", amount: "1200000", hs_is_closed: "false" }),
    deal({ dealname: "Northwind old", dealstage: "s3", closedate: "2025-01-15T00:00:00Z", amount: "5000", hs_is_closed: "true" }),
  ], labels);
  assert.deepEqual(facts, [
    "Northwind is a prospect (HubSpot lifecycle stage: opportunity).",
    'Open deal "Northwind new": stage 6 - Negotiate/Contract/Close, expected close 2027-01-15, $1.2M.',
  ]);
});

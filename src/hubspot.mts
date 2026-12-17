// HubSpot lookup (decision 62). READ-ONLY: it only searches and reads companies and deals.
// Off until HUBSPOT_TOKEN is in .env. For testing a personal access key works; for go-live use a
// private app with only crm.objects.companies.read and crm.objects.deals.read (least privilege, decision 29).

// ---------- Pure helpers (tested, no network) ----------

export type Company = { id: string; properties: Record<string, string | null> };
export type Deal = { id: string; properties: Record<string, string | null> };

export const COMPANY_PROPS = ["name", "domain", "lifecyclestage", "hs_current_customer", "total_active_arr", "next_renewal_date", "hs_next_renewal_date", "hs_num_active_contracts"];
export const DEAL_PROPS = ["dealname", "dealstage", "pipeline", "closedate", "amount", "hs_arr", "hs_is_closed"];
const PROSPECT_STAGES = ["subscriber", "lead", "marketingqualifiedlead", "salesqualifiedlead", "opportunity"];

// The company that matches the name typed on the request. Exact name first; a single search hit is accepted too.
export function pickCompany(results: Company[], name: string): Company | null {
  const want = name.trim().toLowerCase();
  const exact = results.find((c) => (c.properties.name ?? "").trim().toLowerCase() === want);
  if (exact) return exact;
  return results.length === 1 ? results[0] : null; // several different names = ambiguous: don't guess
}

export function kindOf(c: Company): "customer" | "prospect" | "unknown" {
  const p = c.properties;
  if (p.hs_current_customer === "true" || p.lifecyclestage === "customer") return "customer";
  if (p.lifecyclestage && PROSPECT_STAGES.includes(p.lifecyclestage)) return "prospect";
  return "unknown";
}

export function money(v: string | null | undefined): string | null {
  const n = Number(v);
  if (!v || !Number.isFinite(n) || n <= 0) return null;
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)}M`;
  if (n >= 1_000) return `$${Math.round(n / 1_000)}K`;
  return `$${Math.round(n)}`;
}

const day = (v: string | null | undefined) => (v ? v.slice(0, 10) : null);

// Plain facts for the brain, the ticket summary and the escalation ping. Only what HubSpot says; nothing guessed.
export function describe(c: Company, deals: Deal[], stageLabel: (id: string) => string): string[] {
  const p = c.properties, name = p.name ?? "This company", kind = kindOf(c);
  const facts: string[] = [];
  const carr = money(p.total_active_arr), renewal = day(p.next_renewal_date) ?? day(p.hs_next_renewal_date);
  if (kind === "customer") facts.push(`${name} is a current customer${carr ? `, total active CARR ${carr}` : ""}${renewal ? `, next renewal ${renewal}` : ""}.`);
  else if (kind === "prospect") facts.push(`${name} is a prospect (HubSpot lifecycle stage: ${p.lifecyclestage}).`);
  else facts.push(`${name} is in HubSpot, but its lifecycle stage does not say customer or prospect.`);
  const open = deals.filter((d) => d.properties.hs_is_closed !== "true")
    .sort((a, b) => String(a.properties.closedate).localeCompare(String(b.properties.closedate)));
  for (const d of open.slice(0, 3)) {
    const q = d.properties, size = money(q.amount) ?? money(q.hs_arr);
    facts.push(`Open deal "${q.dealname}": stage ${stageLabel(q.dealstage ?? "")}${day(q.closedate) ? `, expected close ${day(q.closedate)}` : ""}${size ? `, ${size}` : ""}.`);
  }
  return facts;
}

// ---------- Network (read-only) ----------

async function hs(token: string, path: string, body?: unknown) {
  const res = await fetch(`https://api.hubapi.com${path}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`HubSpot ${path} failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

let stageNames: Map<string, string> | null = null;
async function stageLabels(token: string): Promise<(id: string) => string> {
  if (!stageNames) {
    const data = await hs(token, "/crm/v3/pipelines/deals");
    stageNames = new Map(data.results.flatMap((p: any) => p.stages.map((s: any) => [s.id, s.label])));
  }
  return (id) => stageNames!.get(id) ?? id;
}

// Facts for one customer name, or a note that it was not found. Never throws: a lookup must not stop the agent.
export async function lookup(token: string, name: string): Promise<string[]> {
  try {
    let found = await hs(token, "/crm/v3/objects/companies/search", {
      filterGroups: [{ filters: [{ propertyName: "name", operator: "EQ", value: name }] }], properties: COMPANY_PROPS, limit: 5,
    });
    if (!found.results.length) found = await hs(token, "/crm/v3/objects/companies/search", { query: name, properties: COMPANY_PROPS, limit: 5 });
    const company = pickCompany(found.results, name);
    if (!company) return found.results.length
      ? [`"${name}" matches several HubSpot companies (${found.results.map((c: Company) => c.properties.name).join(", ")}); not looked up.`]
      : [`"${name}" was not found in HubSpot.`];
    const assoc = await hs(token, `/crm/v4/objects/companies/${company.id}/associations/deals?limit=100`);
    const ids = (assoc.results ?? []).map((a: any) => ({ id: String(a.toObjectId) }));
    const deals = ids.length ? (await hs(token, "/crm/v3/objects/deals/batch/read", { inputs: ids, properties: DEAL_PROPS })).results : [];
    return describe(company, deals, await stageLabels(token));
  } catch (err) {
    return [`HubSpot lookup for "${name}" failed: ${(err as Error).message}`];
  }
}

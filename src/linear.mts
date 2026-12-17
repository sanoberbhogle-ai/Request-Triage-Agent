// Small Linear helpers. Uses Linear's GraphQL API with the key from .env.
// The key only works on the test team (decision 29), so these can never touch PROD.

import { secret } from "./env.mts";

export async function linear(query: string, variables: Record<string, unknown> = {}) {
  const res = await fetch("https://api.linear.app/graphql", {
    method: "POST",
    headers: { Authorization: secret("LINEAR_API_KEY"), "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const data = await res.json();
  if (data.errors?.length) throw new Error(`Linear error: ${data.errors[0].message}`);
  return data.data;
}

// Finds the team's id and the id of its Triage status, by the team key in config (PRA).
export async function teamAndTriage(teamKey: string) {
  const data = await linear(
    `query ($key: String!) {
      teams(filter: { key: { eq: $key } }) { nodes { id states { nodes { id name } } } }
    }`,
    { key: teamKey },
  );
  const team = data.teams.nodes[0];
  if (!team) throw new Error(`Linear team ${teamKey} not found, or the key cannot see it`);
  const triage = team.states.nodes.find((s: { name: string }) => s.name === "Triage");
  if (!triage) throw new Error(`Team ${teamKey} has no Triage status`);
  return { teamId: team.id as string, triageStateId: triage.id as string };
}

export async function createIssue(input: { teamId: string; stateId: string; title: string; description: string }) {
  const data = await linear(
    `mutation ($input: IssueCreateInput!) {
      issueCreate(input: $input) { success issue { id identifier url } }
    }`,
    { input },
  );
  return data.issueCreate.issue as { id: string; identifier: string; url: string };
}

// ---------- Used by the agent ----------

export type Ticket = {
  id: string; identifier: string; url: string; description: string;
  labelIds: string[]; teamLabels: { id: string; name: string }[];
};

// Reads one ticket by its identifier (for example PRA-7), with its labels and the team's label list.
export async function getTicket(identifier: string): Promise<Ticket> {
  const data = await linear(
    `query ($id: String!) {
      issue(id: $id) {
        id identifier url description
        labels { nodes { id } }
        team { labels { nodes { id name } } }
      }
    }`,
    { id: identifier },
  );
  const i = data.issue;
  return {
    id: i.id, identifier: i.identifier, url: i.url, description: i.description ?? "",
    labelIds: i.labels.nodes.map((l: { id: string }) => l.id),
    teamLabels: i.team.labels.nodes,
  };
}

// Updates description and labels together. Never sends a status (decision 31).
export async function updateTicket(id: string, input: { description: string; labelIds: string[] }) {
  await linear(
    `mutation ($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }`,
    { id, input },
  );
}

export async function addComment(issueId: string, body: string) {
  await linear(
    `mutation ($input: CommentCreateInput!) { commentCreate(input: $input) { success } }`,
    { input: { issueId, body } },
  );
}

// Links a customer to the ticket (decision 23, 42). Finds the customer by name, creates it if missing.
// Customers are workspace-wide (decision 46), so in testing only made-up test customers should be used.
export async function linkCustomer(issueId: string, name: string) {
  const found = await linear(
    `query ($name: String!) { customers(filter: { name: { eqIgnoreCase: $name } }) { nodes { id } } }`,
    { name },
  );
  let customerId = found.customers.nodes[0]?.id;
  if (!customerId) {
    const created = await linear(
      `mutation ($input: CustomerCreateInput!) { customerCreate(input: $input) { customer { id } } }`,
      { input: { name } },
    );
    customerId = created.customerCreate.customer.id;
  }
  await linear(
    `mutation ($input: CustomerNeedCreateInput!) { customerNeedCreate(input: $input) { success } }`,
    { input: { customerId, issueId } },
  );
}

// Tickets in the team that have a Roadmap stage, with their comments (decision 54).
export async function stagedTickets(teamKey: string) {
  const data = await linear(
    `query ($key: String!) {
      issues(first: 100, filter: { team: { key: { eq: $key } }, labels: { parent: { name: { eq: "Roadmap" } } } }) {
        nodes { identifier url description
          labels { nodes { name parent { name } } }
          comments { nodes { body } } }
      }
    }`,
    { key: teamKey },
  );
  return data.issues.nodes.map((i: any) => ({
    identifier: i.identifier as string, url: i.url as string, description: (i.description ?? "") as string,
    stage: (i.labels.nodes.find((l: any) => l.parent?.name === "Roadmap")?.name ?? null) as string | null,
    // The agent's own comments start with 🤖. Anything else is a person, here the PM.
    pmCommented: i.comments.nodes.some((c: any) => !String(c.body).startsWith("🤖")),
  }));
}

// Changes only the labels (used when giving up after reminders). Never sends a status (decision 31).
export async function setLabels(id: string, labelIds: string[]) {
  await linear(
    `mutation ($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }`,
    { id, input: { labelIds } },
  );
}


// Tickets the agent has enriched (they carry its summary), with their status and comments (decision 61).
export async function agentTickets(teamKey: string) {
  const data = await linear(
    `query ($key: String!) {
      issues(first: 100, filter: { team: { key: { eq: $key } }, description: { contains: "Agent summary (Product Request Agent)" } }) {
        nodes { identifier url description state { name } comments { nodes { body } } }
      }
    }`,
    { key: teamKey },
  );
  return data.issues.nodes.map((i: any) => ({
    identifier: i.identifier as string, url: i.url as string, description: (i.description ?? "") as string,
    status: i.state.name as string,
    pmCommented: i.comments.nodes.some((c: any) => !String(c.body).startsWith("🤖")),
  }));
}

# Knowledge base

Teams forget why they decided something, agents repeat questions that were answered last week, and rules live in a
README nobody reads. The knowledge base keeps what a project knows in one place: **requirements, decisions, rules,
facts, content and concepts**, each with its **sources**, **relations** to other entries, a **review** by a human and a
**history**. Agents search it before they decide and propose what they learn; people review what agents and
colleagues propose.

Stage 1 (this document) is the foundation: model, review, search, agent tools and the HTTP API. The graph view,
proactive behaviour, external connectors and an external MCP endpoint come later (see [Stages](#stages)).

## Entries

| Field | Meaning |
| --- | --- |
| `kind` | `requirement`, `decision`, `rule`, `fact`, `content` (e.g. a reference sheet) or `concept` |
| `status` | `proposed` (waits for a review, shown as uncertain to agents), `approved`, `rejected` (hidden from agents), `outdated`, `superseded` (merged into another entry) |
| `title`, `body` | One statement per entry; the body is Markdown and says what holds, why and when it does not |
| `tags`, `confidence` | Free tags; confidence from 0 to 1 (optional) |
| `confidentiality` | `normal`; `project_only` never leaves its project; `no_external` is kept for the later external MCP endpoint |
| `validFrom`, `validUntil` | Optional validity; rules outside it are not handed to agents |
| creator | A person, or `Agent (job #N)` for agents, or hello-orca itself (reference sync, feedback) |

**Sources** say where a statement comes from: `manual`, `chat_message` (message ID), `plan`, `reference` (slug),
`repo_file` (path and line), `job`, `feedback`, `human_answer`. **Relations** connect entries: `justifies`,
`implements`, `supersedes`, `contradicts`, `depends_on`, `concerns`, `similar_to`. Every change is appended to the
entry's **history** (who, what, why, and the values before an edit); nothing is ever overwritten silently.

Secrets are never stored: on every create and edit, API keys (`sk-…`, `ghp_…`, `github_pat_…`, AWS `AKIA…`), private
key blocks, JWTs, bearer tokens and `password=`/`token:` assignments in title, body and source excerpts are replaced by
`[redacted]`, and the history says which kinds were found.

## Scopes and visibility

There is one base per **instance**, one per **workspace** and one per **project**, created on first use. A project sees:

1. its own base,
2. its workspace's base,
3. the instance base,
4. the bases of other projects **in the same workspace that share with it**.

Projects are **closed by default**: `shareWith` is `none`. An owner or admin can set `all` (every project of the
workspace) or `selected` (a list of projects). Entries with confidentiality `project_only` are never visible outside
their project, whatever is shared. Rejected entries are hidden from agents. Entries of other bases are read-only for a
project; they are changed where they live.

An approved entry can be **promoted** from a project to the workspace base (owners and admins) or the instance base
(instance admins); `project_only` entries cannot be promoted.

## Review

- Entries created by people who may review are **approved at once**. Who may review is a project setting: owners and
  admins (default) or all members. Everybody else creates **proposed** entries; authors can still edit their own
  proposals.
- Reviewers **approve** (also with edits), **reject** with a reason, **merge** a duplicate into another entry (sources
  and relations move, the duplicate becomes `superseded`), **bulk approve**, and mark entries `outdated`.
- **Trusted sources:** entries from a trusted source kind of the project are approved without a review. Default:
  `repo_file`, `human_answer` and `chat_message`, where chat messages only count when an owner or admin wrote them.
- **Waits on you:** proposed entries count as "waiting on you" in the chat activity (`knowledgeReview` per project)
  unless the project turns that off.

## Where entries come from

- **By hand** in the web app, or **from a chat message** ("save as knowledge").
- **References:** every reference sheet becomes a `content` entry and every decision of a sheet a `decision` entry,
  related to it with `concerns` (see [references.md](references.md)). The sheets stay the source of truth: the sync runs
  when a sheet is saved and on the first knowledge access of a project, is idempotent, and marks entries of deleted
  references `outdated`.
- **Feedback:** when a person rejects images in a review and gives a reason, the reason becomes a *proposed* `rule`
  ("Feedback: …") with the review as its context. It is never approved automatically.
- **Agents** with `knowledge_propose` (below).
- **Knowledge scan:** owners and admins start a normal job that reads the repositories' `CLAUDE.md`, `AGENTS.md`,
  READMEs, docs and ADRs plus recent decisions in the chat, searches the existing knowledge to avoid duplicates and
  proposes entries with exact sources. The last scan (job and time) is part of the project's knowledge settings.

## Agent tools

Every agent, including the Coordinator, has these tools in the runner MCP:

| Tool | Purpose |
| --- | --- |
| `knowledge_search` | Full-text search (`query`, `kind`, `status`, `limit`); without `status`, approved and proposed entries, proposed ones marked UNCERTAIN |
| `knowledge_get` | One entry completely, with sources |
| `knowledge_related` | The entries it is related to, in both directions |
| `knowledge_rules` | Approved rules and decisions that apply to the project, optionally about a topic |
| `knowledge_propose` | A new entry (`kind`, `title`, `body`, `tags`, `sourceKind` `job`/`repo_file`/`human_answer`, `sourceRef`, `relatesTo`); approved at once if the source kind is trusted, otherwise proposed. With `relatesTo` the job (and, for a plan subtask, the plan) is recorded as a source so the trace is complete |
| `knowledge_link` | Links work to an entry of the project's own base: `entryId`, `kind` `job`/`plan`/`pull_request`/`test`, `ref` (PR number, test path; not needed for `job`), optional `url` and `note`. Repeating a link does nothing |

Agents are told to search before they decide, to cite entry IDs, and to turn gaps into questions: if nothing is found
for a question that matters, they ask a human with `ask_human` and record the answer with `knowledge_propose`
(`sourceKind` `human_answer`). People can therefore ask the Coordinator "Why do we use X?" and get an answer with the
entries and sources it is based on.

**Briefing:** unless the project's proactivity is `off`, every job starts with up to 20 approved rules the project
sees (title and short text) and a hint on how eagerly to use the knowledge.

**Rule guard:** the same rules carry an instruction for the agent's final self-review: check the change against every
rule, report each violation as `Rule violation [<rule id>]: …` and end with `Rules checked: n (violations: n)`. The
verify loop of a project is command-driven, so the check lives in this self-review and not in a separate step.

## Project settings

| Setting | Values | Default |
| --- | --- | --- |
| `proactivity` | `off`, `silent`, `hints`, `ask`, `auto` | `ask` |
| `trustedSources` | list of source kinds | `repo_file`, `human_answer`, `chat_message` (owner/admin only) |
| `reviewers` | `owner_admin`, `members` | `owner_admin` |
| `shareWith`, `shareProjectIds` | `none`, `all`, `selected` + project IDs | `none` |
| `reviewCountsAsWaiting` | boolean | `true` |
| `maxHints` | 1 to 5: entries a hint or question names at most | `3` |
| `suppressedEntryIds` | entries the project said "never" to (cleared in the settings) | none |
| `lastScan` (read-only) | job and time of the last scan | none |

## Graph

`GET …/knowledge/graph` (project; also `/api/workspaces/:w/knowledge/graph` and `/api/knowledge/graph`) returns what
the viewer sees as nodes (`id`, `kind`, `status`, `title`, `scope`, `projectId`, `degree`, `createdAt`, `updatedAt`,
`stale`, `clusterId`), edges (`id`, `from`, `to`, `kind`) and `metrics`. Filters: `kind`, `status` (default: proposed,
approved, outdated), `scope`, `since`/`until` (creation date), `staleDays` (default 90). At most 2000 nodes are
returned (the newest); `truncated` and `total` say so. `range` is the oldest and newest creation date of the matches
(for the time slider; it ignores `since`/`until`).

The metrics are pure functions in `apps/server/src/knowledge/knowledge-graph.ts` and deterministic:

- **clusters:** greedy modularity (first phase of Louvain) over the undirected edges with a fixed node order; isolated
  entries are grouped by their first tag. Clusters are numbered by size, labelled with their most frequent tag (or the
  title of their best connected entry) and carry their own density.
- **density:** edges divided by n·(n−1)/2, overall and per cluster.
- **gaps:** requirements nothing `implements`, decisions nothing `justifies`, decisions whose text is shorter than 20
  characters (no reason given), and concepts that no rule or fact is related to (in either direction).
- **contradictions:** every `contradicts` edge between two shown entries.
- **stale:** entries not edited for `staleDays` (age only; the age of sources is not compared).
- **bridges:** concepts used by entries of several projects and `similar_to` edges between entries of different projects.

The web app draws it with sigma, graphology and ForceAtlas2: colour by kind, size by degree, hollow with a dashed ring
for proposed, faded for stale and outdated, red lines for contradictions and shaded areas per cluster. Filters, a time
slider, a legend and the metrics panel (a click on a row focuses the node and opens the entry) sit around it; it reloads
on `knowledgeChanged`. It is the "Graph" sub-tab of the project's Knowledge tab and a Graph/Entries toggle on the
workspace and instance knowledge page.

## Proactivity

The project setting `proactivity` decides what happens when a person posts a request in the main chat, when the
Coordinator proposes a plan and when a job starts. Matching is a full-text prefilter in the database and a pure scoring
step (`knowledge-match.ts`: title ×3, tags ×2, text ×1; at least two topic words and a minimum score); suppressed
entries and entries already shown in the same work thread are left out. At most `maxHints` entries are named.

| Level | Behaviour |
| --- | --- |
| `off` | Nothing; agents have no briefing |
| `silent` | Agents search on their own; the chat says nothing. The Coordinator is still warned about contradictions |
| `hints` | A "Related knowledge" card in the chat (a system message with `knowledgeHint`) |
| `ask` (default) | The card names entries of **other** bases that fit and asks "Yes, apply" / "No" / "Never for this project". Yes creates an approved `decision` ("Applies … from …", source `manual` with `entry:<id>`) related to the original with `similar_to` (proposed if the person may not review); Never adds the entries to `suppressedEntryIds` |
| `auto` | The matching approved rules go into the Coordinator's context; it must say in its answer which rules it applied. The card tells the same |

At every level except `off` the Coordinator is told when a request goes against an approved rule and must say so before
acting. The card of a request stands in the chat right under the request (so a pending question is seen); the cards for a
plan and for a job start stand in the work's thread. It is stored in `knowledge_hints` and sent with the chat message
(`ChatMessage.knowledgeHint`); it is
answered with `POST …/knowledge/hints/:hintId/answer` (`{ "choice": "yes" | "no" | "never" }`). This is deliberately not
an `ask_human` question: those belong to a running job, and the card appears before one exists.

## Traceability and coverage

Only `implements` and `justifies` relations belong to the chain; `concerns` and `depends_on` carry no evidence.
The chain **requirement → decision → plan → job → pull request → test** is built from entries, edges and sources. New
source kinds `pull_request` and `test` hold a PR number or a test path; agents record links with `knowledge_link`, and
`knowledge_propose` with `relatesTo` adds the job and plan. `GET …/knowledge/:id/trace` returns the six stages around an
entry (shown as the "Trace" strip in the entry detail). `GET …/knowledge/coverage` lists every requirement the project
sees as **open** (nothing implements it and no job or PR is linked), **implemented** (an entry implements it or a job or
PR is linked) or **tested** (a test is linked), with the counts of linked jobs, PRs and tests ("Coverage" sub-tab).

## Briefing and starter

- `POST …/knowledge/briefing` (members) starts a job that explains the project in five minutes from its knowledge: what
  holds, why, what is open, what is contradictory. Its result is posted like any job result. The "Briefing" button of the
  Knowledge tab calls it. It shares its job start with the scan.
- `GET …/knowledge/starter-suggestions` lists approved rules and decisions of other bases the project sees (workspace,
  instance, sharing projects), best fit with the project's name and description first, without those already copied.
  `POST …/knowledge/starter` (owners and admins; `{ "entryIds": [...] }`, at most 30) copies the chosen entries into the
  project as approved entries (proposed for people who may not review) with a `similar_to` relation to the original. The
  web app offers it in a dialog after creating a project and from the Knowledge tab while the project has no entries.

## HTTP API

Project (members read and propose; settings and scan for owners and admins):
`GET|POST /api/workspaces/:w/projects/:p/knowledge`, `GET|PUT …/knowledge/:id`, `POST …/:id/approve`,
`…/:id/approve-with-edit`, `…/:id/reject`, `…/:id/merge`, `…/:id/promote`, `POST|DELETE …/:id/edges[/:edgeId]`,
`POST …/knowledge/bulk-approve`, `POST …/knowledge/from-message`, `GET …/knowledge/review-count`,
`GET|PUT …/knowledge/settings`, `POST …/knowledge/scan`, and for stage 2 `GET …/knowledge/graph`, `GET …/knowledge/coverage`,
`GET …/knowledge/:id/trace`, `GET …/knowledge/starter-suggestions`, `POST …/knowledge/starter`,
`POST …/knowledge/briefing`, `POST …/knowledge/hints/:hintId/answer`. Workspace base: `/api/workspaces/:w/knowledge`; instance base:
`/api/knowledge` (both also have `GET …/graph`). Changes are announced to open clients with the realtime event `knowledgeChanged`. The request and
response schemas are in `packages/protocol/src/knowledge.ts` and `knowledge-graph.ts`.

## Connectors

Connectors bring documents from outside hello-orca into the knowledge base. A **source** is a connector with its settings, a host, a
schedule and a cost brake. A sync copies the documents into hello-orca (raw text, split into searchable chunks); an **extraction job**
then reads new and changed documents and proposes entries with source kind `document` (reference `sourceId:externalId`, with the URL).
The proposals go through the normal review. Documents are trusted only if the project's trusted sources include `document` (default: not).

**Where code runs.** Never in the server. A connector runs on a host in its own container (the runner image), started per sync.
The server encrypts the credentials (same secret box as harness secrets) and hands them to the host only for one run, in the
environment of the container (`ORCA_CONNECTOR_SECRETS`), never in command-line arguments. The container never sees the host token: it
streams documents on standard output, the host uploads them over the host HTTP API (`POST /api/host/connector-runs/:runId/documents`
and `…/finish`, bytes over HTTP, not over the socket). The container is read-only, has no capabilities, limited memory, CPU and processes,
and a time limit. A source runs on the host chosen in its settings, by default any online host of the project's runners.
A host that is too old (it does not announce the capability `connectors`) is refused with "too old to run connectors. Update orca-host.".
The host protocol version stays at 14; new hosts announce the capability instead, so older hosts keep working.

**Network.** The connector manifest says which URL settings name the hosts it may reach (`network.hostFields`) and which fixed hosts it needs.
By default only those domains are allowed (through the egress proxy of the runner image; needs Node 22.21 or newer in the image for
`NODE_USE_ENV_PROXY`). A connector without network gets `--network none`. The source setting `networkMode: "open"` allows any destination.
External packages additionally need the install hosts (npm: `registry.npmjs.org`; GitHub: `github.com`, `codeload.github.com`, `registry.npmjs.org`).

**Host folders.** Settings of type `path` (Obsidian vault) name a folder on the host. The host config `connectorRoots` lists the allowed
parent folders (default: none); the real path must be inside one of them. The folder is mounted read-only. Sources with host
folders need an explicit host that belongs to the acting user.

### Bundled connectors

| Connector | Settings (secret fields marked) | Notes |
|---|---|---|
| `confluence` | `baseUrl`, `email`, `apiToken` (secret), `spaceKeys` (comma separated) | Pages with changes since the cursor, storage format converted to Markdown. |
| `jira` | `baseUrl`, `email`, `apiToken` (secret), `jql`, `requirementTypes` (default "Story, Requirement") | Issues with description, comments and links. |
| `website` | `urls`, `maxDepth` (0 to 5, default 1), `maxPages` (default 50) | Same-host crawl, robots.txt respected, HTML converted to text. |
| `obsidian` | `vaultPath` (host folder) or `gitUrl`, `gitBranch`, `gitToken` (secret), `subfolder` | Markdown notes, front matter and wikilinks kept. |
| `mcp` | `transport` (`http` or `stdio`), `url`, `authorization` (secret), `command`, `args`, `env` (secret, `KEY=VALUE` lines), `searchTool`, `searchQueries` | Reads resources (and optionally search tool results) of an MCP server. |

Every connector can `list`, `fetch` one document and, where the source supports it, `changesSince` (cursor). Unchanged documents (same content
hash) are skipped; documents that disappear from a complete listing are marked deleted.

### Cost brake

Per source: maximum documents per sync (default 200), maximum extraction jobs per day (default 3), maximum characters per day
(default 200 000), the agent that extracts, and "only new or changed documents" (always). When a limit is reached the sync stops
cleanly and the remaining documents wait for the next day. The counters (jobs and characters today, documents, pending documents) are part of the
source in the API.

### Triggers and webhooks

A sync starts manually, on a schedule per source (interval or cron) or by a webhook. `POST /api/knowledge/sources/:sourceId/webhook`
needs the source's secret in the header `x-orca-webhook-token` or as `?token=`. The token is shown once when it is created
(`KnowledgeSourceSaved.webhookToken`), stored only as a hash and compared in constant time; unknown source and wrong token both answer 401.
Calls within 60 seconds of the last sync are debounced (they set the next sync time instead).

### Knowledge maintenance

Opt-in per project, default every 7 days (1 to 90). A job checks approved entries against their sources and the current documents,
proposes updates (with a `supersedes` relation) and flags entries as probably outdated (`flaggedReason`, `flaggedAt`; cleared on edit or approval).
`GET|PUT …/knowledge/maintenance`, `POST …/knowledge/maintenance/run`. The job runs as the person who enabled it.

### Board link

`POST …/knowledge/from-board-element` with `{boardId, elementId, kind?}` creates an entry from a board element with source kind `board`
(approved if the actor may review). The board has an element type `knowledge` that shows an entry (`entryId`).

### Writing your own connector

A connector is a Node package (ES module) that exports `connector`: a `manifest` and an async generator `run(ctx)`.

```ts
export const connector = {
  manifest: {
    id: "my-wiki", name: "My wiki", version: "1.0.0",
    settings: [
      { key: "baseUrl", label: "Base URL", kind: "url", required: true },
      { key: "token", label: "Token", kind: "text", secret: true, required: true },
    ],
    capabilities: ["list", "fetch"],
    network: { hostFields: ["baseUrl"], hosts: [] },
  },
  async *run(ctx) {
    // ctx.settings, ctx.secrets, ctx.cursor, ctx.limit, ctx.fetch, ctx.signal, ctx.log
    yield { externalId: "page-1", title: "Page", content: "Text", url: "https://wiki.example/page-1" };
    return { cursor: null, complete: true };
  },
};
```

The runtime stops after `ctx.limit` documents, validates every document (content at most 400 000 characters) and writes the result lines to standard
output. Only `ctx.fetch` should be used for network access; secrets must not be logged. The manifest schema is `ConnectorManifest` in
`packages/protocol/src/knowledge-connector-wire.ts`. Built-in connectors live in `packages/connectors/src/connectors`.

### Approving external connectors

External connectors (npm package or GitHub repository) never run until an **instance admin** approves them
(`POST /api/knowledge/connectors/approve`): package spec, **exact version** (for GitHub the full commit SHA) and the integrity hash of the
tarball are recorded (npm: fetched from the registry if omitted; GitHub: required). In the container, `npm pack` downloads the package,
the hash is compared with the approved one and only then it is installed with `--ignore-scripts` and loaded. Revoking
(`DELETE /api/knowledge/connectors/:connectorId`) makes sources of that connector fail with "not available". An external connector
cannot take the ID of a bundled one. Dependencies of an external package are not pinned; ship one bundled file if that matters.
Approvals are logged by the server (no audit-log entries yet).

## Stages

1. **Foundation** (done): model, review, search, tools, scan, references and feedback.
2. **Graph and proactivity** (done): graph view with metrics, hints and questions in the chat, traceability and
   coverage, rule guard in the agent's self-review, project briefing and starter. Not part of it: showing rule
   violations in the change set, and a "Rules checked" section in PR bodies (hello-orca does not write PR bodies).
3. **Connectors** (done): bundled connectors (Confluence, Jira, website, Obsidian, MCP) and approved external ones run on
   hosts, feed raw documents and extraction jobs, with cost brake, webhooks, knowledge maintenance and the board link. Web: source management, documents, maintenance,
   admin approval of connectors, knowledge cards on boards; the app shows sources, runs, documents and board cards
   (creating sources and approving connectors stay in the web).
4. **External MCP endpoint:** read access to approved, non-confidential knowledge for tools outside hello-orca
   (`no_external` and `project_only` entries stay out), plus semantic search where the database offers it.

Stage 3 additions (project, owners and admins change, members read): `GET|POST …/knowledge/sources`, `GET|PUT|DELETE …/sources/:id`,
`POST …/sources/:id/test|sync|webhook-token`, `GET …/sources/:id/runs`, `POST …/sources/:id/runs/:runId/cancel`,
`GET …/knowledge/documents[/:id]`, `GET|PUT …/knowledge/maintenance`, `POST …/knowledge/maintenance/run`, `POST …/knowledge/from-board-element`.
Instance: `GET /api/knowledge/connectors`, `POST …/connectors/approve` and `DELETE …/connectors/:connectorId` (instance admins),
`POST /api/knowledge/sources/:sourceId/webhook` (secret). Changes of sources and runs reach clients as the realtime event `knowledgeSourcesChanged`.
Schemas: `knowledge-connectors.ts` and `knowledge-connector-wire.ts` in `packages/protocol/src`.

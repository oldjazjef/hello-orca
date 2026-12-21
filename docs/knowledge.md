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
| `knowledge_propose` | A new entry (`kind`, `title`, `body`, `tags`, `sourceKind` `job`/`repo_file`/`human_answer`, `sourceRef`, `relatesTo`); approved at once if the source kind is trusted, otherwise proposed |

Agents are told to search before they decide, to cite entry IDs, and to turn gaps into questions: if nothing is found
for a question that matters, they ask a human with `ask_human` and record the answer with `knowledge_propose`
(`sourceKind` `human_answer`). People can therefore ask the Coordinator "Why do we use X?" and get an answer with the
entries and sources it is based on.

**Briefing:** unless the project's proactivity is `off`, every job starts with up to 20 approved rules the project
sees (title and short text) and a hint on how eagerly to use the knowledge.

## Project settings

| Setting | Values | Default |
| --- | --- | --- |
| `proactivity` | `off`, `silent`, `hints`, `ask`, `auto` | `ask` |
| `trustedSources` | list of source kinds | `repo_file`, `human_answer`, `chat_message` (owner/admin only) |
| `reviewers` | `owner_admin`, `members` | `owner_admin` |
| `shareWith`, `shareProjectIds` | `none`, `all`, `selected` + project IDs | `none` |
| `reviewCountsAsWaiting` | boolean | `true` |
| `lastScan` (read-only) | job and time of the last scan | none |

## HTTP API

Project (members read and propose; settings and scan for owners and admins):
`GET|POST /api/workspaces/:w/projects/:p/knowledge`, `GET|PUT …/knowledge/:id`, `POST …/:id/approve`,
`…/:id/approve-with-edit`, `…/:id/reject`, `…/:id/merge`, `…/:id/promote`, `POST|DELETE …/:id/edges[/:edgeId]`,
`POST …/knowledge/bulk-approve`, `POST …/knowledge/from-message`, `GET …/knowledge/review-count`,
`GET|PUT …/knowledge/settings`, `POST …/knowledge/scan`. Workspace base: `/api/workspaces/:w/knowledge`; instance base:
`/api/knowledge`. Changes are announced to open clients with the realtime event `knowledgeChanged`. The request and
response schemas are in `packages/protocol/src/knowledge.ts`.

## Stages

1. **Foundation** (done): model, review, search, tools, scan, references and feedback.
2. **Graph and proactivity:** a graph view of entries and relations, and the project's proactivity setting in the UI
   (hints and questions in the chat, based on the stored setting).
3. **Connectors:** external sources such as Confluence and Jira, installed from bundled or approved connectors, feeding
   proposed entries with their sources.
4. **External MCP endpoint:** read access to approved, non-confidential knowledge for tools outside hello-orca
   (`no_external` and `project_only` entries stay out), plus semantic search where the database offers it.

# References: keep work consistent

Work made by agents drifts: the same figure gets a different hair colour in the next panel, a logo moves, the tone of
a text changes. hello-orca cannot make a model consistent, but it can make the usual remedy easy to follow every
time: **reference files, fixed rules, a fixed prompt template and a check by a human**, plus the **story behind it**:
background, decisions with their reasons and a history of every change, so the next task knows how the reference
came to be and does not undo a decision.

A *reference* is a sheet about anything that should stay the same across many tasks. The kind is only a label; every
kind works the same way:

| Kind | Example |
| --- | --- |
| `style` | "Pixel art, 16 colours, 1 px outline" |
| `brand` | Logo, colours and tone of voice |
| `character` | Mira, the apprentice mage |
| `place` | The library in chapter 2 |
| `object` | The magic book |
| `template` | Layout of a release note |
| `other` | Anything else |

In the web app, Files has two views: **Files** (all files) and **References** (`?tab=files&view=references`).

## Where it lives

A reference is a folder in the project's Files, so humans, agents and the board all see the same images:

```
references/
  mira/
    reference.json   ← the sheet
    front.png        ← reference files: images (PNG, JPEG, GIF, WebP) and any other file (PDF, text…)
    side.png
    back.png
```

`reference.json` (validated by `ReferenceSheet` in `packages/protocol/src/references.ts`):

```json
{
  "version": 1,
  "name": "Mira",
  "kind": "character",
  "description": "Curious apprentice mage, main figure of the game.",
  "context": "Drawn first for the forest level; sprites must read well at 16 px.",
  "traits": ["8×11 px sprite", "red hair with fringe", "blue cloak", "no hat"],
  "decisions": [
    { "at": "2026-12-17T09:12:00.000Z", "by": "Eme", "decision": "Mira wears no hat", "reason": "The hat hid her face in small sprites." }
  ],
  "palette": ["#d9452b", "#f2c9a0", "#2f5fb3", "#5b3a1e", "#222222"],
  "promptTemplate": "Pixel-art sprite of Mira, {pose}, facing {direction}. Only the palette, 1 px outline, no anti-aliasing.",
  "linkedFiles": ["episode-1/mira-back.png"],
  "history": [
    { "at": "2026-12-16T15:00:00.000Z", "by": "Eme", "kind": "created", "text": "Mira" },
    { "at": "2026-12-17T09:12:00.000Z", "by": "Eme", "kind": "decision", "text": "Mira wears no hat" },
    { "at": "2026-12-17T10:40:00.000Z", "by": "Eme", "kind": "review", "text": "Job #12: 2 of 3 images approved. Rejected: art/run-3.png (hair is brown)." },
    { "at": "2026-12-17T10:45:00.000Z", "by": "Agent (job #12)", "kind": "note", "text": "Run cycle done, 6 frames in art/mira-run/." }
  ]
}
```

`context`, `decisions`, `linkedFiles` and `history` are optional (older sheets stay valid).

### Renaming and moving files

Files and folders can be renamed and moved in **Files** (web and app). Files that a reference uses carry a label with
its name: files in its folder, linked files and files whose path one of its texts names. When they move, the reference
follows in the same transaction:

- Paths in the description, background, rules, decisions and prompt template are rewritten, also paths relative to the
  reference's folder. The history keeps its old entries and notes the move.
- A file moved out of the reference's folder stays part of the reference through `linkedFiles`; moved back, the link is
  dropped. `read_reference` hands linked files to the agent like the others. Removing a linked file in the editor
  only removes the link.
- Renaming the folder `references/<slug>/` renames the reference; its knowledge entries stay the same entries. The
  folder with its sheet cannot leave `references/`.

Boards, chat attachments and image reviews get the new path too. Nothing is ever overwritten: a target that exists is
refused (409), and a request moves everything or nothing.

### Background, decisions and history

- **Background** (`context`): free text on where the reference comes from, goals, limits, what was tried.
- **Decisions** (`decisions`): what was decided, why, when and by whom. Humans add and edit them in the editor (the
  server dates new ones and fills in the author); agents add them with `record_reference`.
- **History** (`history`, at most 200 entries, older ones are dropped): kept by hello-orca, append-only. Kinds:
  `created`, `edited` (with `fields`), `rule`, `decision`, `context`, `file` (a file added from Files, e.g. an approved
  review image), `review` (the result of a review against the reference) and `note`. Saving in the editor ignores the
  history in the body and appends what changed.

The folder name (slug) uses lowercase letters, digits and dashes. Folders without a valid sheet are listed with a
warning.

## In the web app

**Files → References** shows a card per reference. The editor sets name, kind, description, fixed traits (one per line),
background, decisions (decision and reason per row), palette (colour pickers) and prompt template; the history is shown
read-only below (newest first); `{placeholders}` in the template are listed below it. Reference images
are added after the first save and are stored in the reference's folder.
A click on an image (on a card or in the editor; in the mobile app on the card) shows it full screen, where the
reference's other images can be browsed.

API (any workspace member):

- `GET /api/workspaces/:w/projects/:p/references`: all references with sheet, problem and images
- `PUT /api/workspaces/:w/projects/:p/references/:slug`: create or replace the sheet (body = `ReferenceSheet`)
- `DELETE /api/workspaces/:w/projects/:p/references/:slug`: delete the folder with all images
- `POST /api/workspaces/:w/projects/:p/files/move`: rename or move,
  `{ items: [{ kind: "file", fileId, to } | { kind: "folder", from, to }] }` with complete new paths
- Images: the normal Files upload, `PUT …/files/content?path=references/<slug>/<name>`

## For agents

With the Files plugin on, every job gets the list of references (`AssignJobMessage.references`) in its hello-orca
notes, with the instruction to read a reference before any work it applies to and to follow it strictly.

Runner MCP tools (group `scratchpad`, implemented on top of `list_files` and `read_file`):

- `list_references`: slug, name, kind and number of images and other files of each reference
- `read_reference { reference, values? }`: the sheet as text (with background, decisions and the latest 30 history
  entries), the prompt template filled with `values`
  (open placeholders are named), and the reference images as image content (up to 8, at most 4 MB each). All reference
  files (images and others) are also copied to `/tmp/orca-files/references/<slug>/`.
- `record_reference { reference, decision?: { decision, reason? }, rule?, context?, note? }`: adds a decision, a new
  fixed rule, background or a history note (at least one). The author is "Agent (job #N)". The job prompt asks agents
  to record every decision a human takes about a reference (in the chat, an answer or a review).

### Pointing to references, boards and files with `@`

Type `@` and pick from the suggestions:

| Mention | Points to |
| --- | --- |
| `@ref:mira` | a reference |
| `@board:level-ideas` | a board (its name in lowercase with dashes) |
| `@file:drafts/logo.png`, `@file:"drafts/my logo.png"` | a file in Files (quoted if the path has spaces) |
| `@job:12` | a job |

- **In the chat** (web and app): the message starts no job of its own; the agent or coordinator that gets it reads below
  the text what is meant and which tool opens it.
- **In a reference** (web; all text fields, decisions and the prompt template): `read_reference` ends with a list of the
  items the sheet points to and how to open them.
- **In prompts**: team fields and agent roles, the coordinator prompt (web and app), scheduled jobs, plan steps, tasks from
  the board and the project memory (web). The server resolves the mentions when it assigns a job, so the note is up to
  date; the stored prompt stays as written. At most 10 mentions of the prompts and 10 of the task are explained.

These fields do not suggest jobs, since the texts outlive them, but `@job:12` works when typed. Workspace team templates
belong to no project and have no suggestions; mentions typed there work once the team is in a project.

## Review by a human

`request_review { images, reference?, note? }` (runner MCP, group `scratchpad`) shows images from Files as a review card
in the job's thread and in the main chat, next to the reference images when a reference is named. The job waits
(status "waiting for answer") like for `ask_human`.

On the card a human marks each image as **Fits** or **Reject**; a rejected image takes a comment and marks (click into
the image, in the mobile app "Mark spots"; stored as relative positions 0..1). A click on any other image of the card
opens it full screen, where reference and results can be browsed; a rejected image has an "Enlarge" link for that. "Approve all" and an optional overall comment are there too. The answer
(`POST …/questions/:id/review`, body `ReviewAnswerRequest`) goes back to the agent as `request_review` result:

```
Review: 2 of 3 images approved.
1. art/run-1.png: approved
2. art/run-2.png: approved
3. art/run-3.png: REJECTED — hair is brown instead of red
   mark 1 at 50% from the left, 18% from the top
Rework the rejected images (keep the approved ones), then request a new review with request_review.
```

A plain message in the thread also answers the review (then `images` is `null` and the text is the comment).

The result of every review against a reference is added to its history. After the review, approved images can be added to the reference with "Add to reference"
(`POST …/references/:slug/images { fileId }`), so the set of reference images grows with every approved picture.

Storage: `agent_questions.review` (images and reference at request time) and `agent_questions.review_verdicts`
(migration `0031_image_review`). The mobile app shows the same card and can review too (read-only when
remote work is turned off for the project).

The mobile app (Files → References) shows each reference read-only with background, rules, decisions (with reason,
date and author) and the history (expandable, newest first).

## Possible next step

An optional pre-check by a review agent that compares results with the reference before a human looks.

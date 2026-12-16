# References: keep work consistent

Work made by agents drifts: the same figure gets a different hair colour in the next panel, a logo moves, the tone of
a text changes. hello-orca cannot make a model consistent, but it can make the usual remedy easy to follow every
time: **reference files, fixed rules, a fixed prompt template and a check by a human.**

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
  "traits": ["8×11 px sprite", "red hair with fringe", "blue cloak", "no hat"],
  "palette": ["#d9452b", "#f2c9a0", "#2f5fb3", "#5b3a1e", "#222222"],
  "promptTemplate": "Pixel-art sprite of Mira, {pose}, facing {direction}. Only the palette, 1 px outline, no anti-aliasing."
}
```

The folder name (slug) uses lowercase letters, digits and dashes. Folders without a valid sheet are listed with a
warning.

## In the web app

**Files → References** shows a card per reference. The editor sets name, kind, description, fixed traits (one per line),
palette (colour pickers) and prompt template; `{placeholders}` in the template are listed below it. Reference images
are added after the first save and are stored in the reference's folder.

API (any workspace member):

- `GET /api/workspaces/:w/projects/:p/references`: all references with sheet, problem and images
- `PUT /api/workspaces/:w/projects/:p/references/:slug`: create or replace the sheet (body = `ReferenceSheet`)
- `DELETE /api/workspaces/:w/projects/:p/references/:slug`: delete the folder with all images
- Images: the normal Files upload, `PUT …/files/content?path=references/<slug>/<name>`

## For agents

With the Files plugin on, every job gets the list of references (`AssignJobMessage.references`) in its hello-orca
notes, with the instruction to read a reference before any work it applies to and to follow it strictly.

Runner MCP tools (group `scratchpad`, implemented on top of `list_files` and `read_file`):

- `list_references`: slug, name, kind and number of images and other files of each reference
- `read_reference { reference, values? }`: the sheet as text, the prompt template filled with `values`
  (open placeholders are named), and the reference images as image content (up to 8, at most 4 MB each). All reference
  files (images and others) are also copied to `/tmp/orca-files/references/<slug>/`.

## Review by a human

`request_review { images, reference?, note? }` (runner MCP, group `scratchpad`) shows images from Files as a review card
in the job's thread and in the main chat, next to the reference images when a reference is named. The job waits
(status "waiting for answer") like for `ask_human`.

On the card a human marks each image as **Fits** or **Reject**; a rejected image takes a comment and marks (click into
the image, stored as relative positions 0..1). "Approve all" and an optional overall comment are there too. The answer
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

After the review, approved images can be added to the reference with "Add to reference"
(`POST …/references/:slug/images { fileId }`), so the set of reference images grows with every approved picture.

Storage: `agent_questions.review` (images and reference at request time) and `agent_questions.review_verdicts`
(migration `0031_image_review`). The mobile app shows a review like a question and can answer it in words.

## Possible next step

An optional pre-check by a review agent that compares results with the reference before a human looks.

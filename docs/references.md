# References: consistent figures and styles

Images made by agents drift: the same figure gets a different hair colour in the next panel, a sprite gains a pixel
here and loses a colour there. hello-orca cannot make an image model consistent, but it can make the usual remedy
easy to follow every time: **reference images, a fixed prompt template and a check by a human.**

A *reference* is a sheet about one recurring thing:

| Kind | Example |
| --- | --- |
| `character` (Figure) | Mira, the apprentice mage |
| `style` | "Pixel art, 16 colours, 1 px outline" |
| `place` | The library in chapter 2 |
| `object` | The magic book |

## Where it lives

A reference is a folder in the project's Files, so humans, agents and the board all see the same images:

```
references/
  mira/
    reference.json   ← the sheet
    front.png        ← reference images (PNG, JPEG, GIF, WebP)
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
notes, with the instruction to read a reference before creating an image about it and to follow it strictly.

Runner MCP tools (group `scratchpad`, implemented on top of `list_files` and `read_file`):

- `list_references`: slug, name, kind and number of images of each reference
- `read_reference { reference, values? }`: the sheet as text, the prompt template filled with `values`
  (open placeholders are named), and the reference images as image content (up to 8, at most 4 MB each). The images
  are also copied to `/tmp/orca-files/references/<slug>/` for image tools.

## Next steps

1. **Review card:** an agent submits images for review; the chat shows them next to the reference images; a human
   approves or rejects with a comment and marks; rejected images go back to the agent as rework; approved ones can be
   added to the reference.
2. Optional pre-check by a review agent that compares results with the reference before a human looks.

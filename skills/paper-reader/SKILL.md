---
name: paper-reader
description: Read research papers, drafts, notes and agent-written text aloud in Paper Reader, a local text-to-speech app with line highlighting, and highlight and comment on PDFs there. Use when the user wants to listen to a PDF, Word (.docx), Markdown or text file, hear a specific section ("read me section 4.3"), have a summary or explanation read aloud, pause, resume or skip while listening, or have you mark up or review a PDF with highlights and comments.
---

# Paper Reader

Paper Reader is a desktop app on the user's own computer. It shows a document, reads it aloud with a
natural voice that runs locally, and highlights the line being spoken. Its MCP server (`paper-reader`)
gives you eight tools. Nothing leaves the user's machine.

## When to use it

- The user wants to **listen** to a file: "read this paper to me", "I want to listen to chapter 2",
  "open the draft in Paper Reader".
- The user wants to hear **part** of a file: a section, heading or passage.
- The user wants something **you wrote** read aloud: a summary, an explanation, a rewritten paragraph.
- The user wants to **control playback** of what's already open: pause, resume, next or previous sentence, stop.
- The user wants you to **mark up a PDF**: "highlight the key claims", "comment on the weak arguments",
  "review chapter 3 and leave notes". Or wants to know what **they** marked: "what did I highlight?"

Don't use it just to read a file for yourself. Use your normal file tools for that.

## Tools

| Tool | Use it for | Key arguments |
|---|---|---|
| `open_document` | A PDF, Word (.docx), `.md` or text file on disk | `path` (absolute), optional `go_to`, `go_to_kind`, `autoplay`, `format` |
| `read_text` | Text you provide | `text`, optional `title`, `format` (`markdown` default or `text`), `go_to`, `autoplay` |
| `go_to` | Show a place in the open document | `target`, optional `kind` (`auto`, `section`, `figure`, `table`, `page`, `text`), `read` |
| `list_contents` | The open document's sections and figure/table captions | none |
| `annotate` | Highlight and comment on the open PDF | `items`: list of `{quote, comment, color, page, occurrence}`, optional `document` |
| `list_annotations` | The open PDF's highlights and notes, the user's included | none |
| `remove_annotations` | Remove highlights and notes you added | `ids` |
| `control_playback` | The open document | `action`: `play`, `pause`, `next`, `previous`, `stop` |

## How to use it well

1. **Use absolute paths.** Resolve the user's file to a full path before calling `open_document`.
   If they name a file loosely ("the methods chapter"), find it first and confirm if there's more than one match.
2. **Show the right place with `go_to`.** It accepts a section (`"Methodology"`, `"3.2"`), a figure or
   table (`"Figure 2.1"`, `"Table 4"`), a page (`"page 40"`, counted from the PDF's first page) or a phrase,
   scrolls there and outlines it briefly. To find a figure by what it shows, pass a description with
   `go_to_kind: "figure"`. For a document that's already open, call the `go_to` tool instead of opening it
   again. If you don't know what the document calls something, call `list_contents` first; a failed
   `go_to` also lists the sections or captions it has. (`start_at`, the older option, still works:
   it starts at the first sentence containing the text.)
3. **Autoplay only when asked to listen now.** Set `autoplay: true` when the user says "read", "play" or
   "listen". When they say "open" or "show", leave it off so they can start it themselves.
   If the browser blocks sound before the user has clicked in the window, the play button pulses. Tell
   them to press it once.
4. **For text you write, use `read_text` with Markdown.** Headings, paragraphs, lists, quotes and tables
   are read; code blocks, `$$ … $$` math and images are shown but skipped. Write for the ear: spell out
   symbols you want spoken, avoid long tables, and give it a short `title`.
5. **Don't send whole papers through `read_text`.** If the content is already a file, open the file:
   PDFs keep their layout and the user's highlights, notes and bookmarks.
6. **Mark up PDFs by quoting.** Read the document's text yourself first (your own file tools), then call
   `annotate` with the exact words to highlight as `quote` and your remark as `comment`. Case, spacing,
   punctuation and line breaks don't matter, but the words must be the document's own: don't paraphrase.
   A whole sentence is usually unique; for a short phrase that appears often, add `page` (the PDF's own
   page count, from 1) and `occurrence`. For a remark about a page as a whole, give `page` and `comment`
   with no `quote`. Send many items in one call; each is reported separately, so retry only the ones
   marked FAILED. Pass `document` (the file name) so nothing lands on the wrong file if the user has
   switched. Pick colours with a meaning and tell the user what they mean (say, red for problems, green
   for strengths). Only annotate when the user asks, and keep comments short.
7. **The user's notes are theirs.** `list_annotations` shows who made each item. `remove_annotations`
   removes only items an agent added and the user hasn't changed; the user's own can't be removed by you.
   Every change you make shows an Undo button to the user.
8. **Keep control calls simple.** "Pause" → `control_playback` with `pause`. "Go back" → `previous`.
   "Start over" → `stop`, then `play`.

## Limits

- Highlights and comments work on PDFs only, not Word, Markdown or text.
- Scanned PDFs (page images with no text layer) can't be read. Tell the user if the document comes up empty.
- Only English voices are available.
- Paper Reader must be installed. If the tools are missing or a call fails because the app can't be
  reached, tell the user Paper Reader needs to be installed and its MCP server added, and stop.
  Don't try to install it yourself.

## Examples

- "Read me section 4.3 of thesis/ch4.md" → `open_document` with the absolute path,
  `go_to: "4.3"`, `autoplay: true`.
- "Open this paper and show me Figure 3" → `open_document` with `go_to: "Figure 3"`.
- "Go to the methodology section" (paper already open) → `go_to` with `target: "methodology"`.
- "Show me the architecture diagram" → `go_to` with `target: "architecture diagram"`, `kind: "figure"`;
  if it fails, `list_contents` and pick the caption.
- "Summarise this paper and read the summary to me" → write the summary, then `read_text` with
  `title: "Summary: <paper title>"`, `autoplay: true`.
- "Open the related-work PDF, I'll listen later" → `open_document`, no autoplay.
- "Highlight the main contributions in this paper and comment on each" (paper open) → read the PDF,
  then `annotate` with one item per contribution: `quote` (its sentence), `comment`, `color: "green"`.
- "What did I highlight in chapter 2?" → `list_annotations`, then answer from the items on those pages.
- "Remove your comments" → `list_annotations`, then `remove_annotations` with the ids of yours.
- "Pause" → `control_playback` with `action: "pause"`.

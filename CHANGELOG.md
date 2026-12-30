# Changelog

## 1.16.1 (2026-12-30)

- Fixed: on Windows, **Update and restart** didn't install the update while an AI agent was connected to
  Paper Reader, because the agent connection runs from the app's folder and Windows won't replace a running
  program. The app came back on the old version without saying why. Updating now stops Paper Reader's own
  agent connections first (the agent's app starts them again when needed), and so does the installer.
- If an update still can't be installed, Paper Reader now says so after it restarts.

## 1.16.0 (2026-12-30)

- **Topics shows section numbers** ("3.2 Threat model", "A.1 Review type") for PDFs whose table of contents
  leaves them out, taking them from the headings on the page, including chapter numbers printed on their own
  line ("Chapter 3" above the title). Searching the Topics list by number works too.
- Fixed: headings numbered with a letter, as in appendices ("A.1", "B.2"), weren't recognised, so they were
  read together with the text below them.

## 1.15.1 (2026-12-30)

- Fixed: run from the source code on Windows or Linux, Paper Reader's window showed Python's icon instead of
  its own, and on Windows it was grouped with other Python windows on the taskbar.

## 1.15.0 (2026-12-28)

- **Agents can highlight and comment on PDFs.** Three new agent tools: `annotate` highlights words the agent
  quotes and attaches its comments, or pins a note to a page; `list_annotations` reads the PDF's highlights and
  notes, yours included; `remove_annotations` removes ones an agent added. An agent's marks appear at once, are
  labelled with its name in the Notes panel and in saved annotated copies, and come with **Undo**. An agent can't
  remove your own highlights and notes, nor its own once you've edited or recoloured them.
- Fixed: when an agent opened a document at a section, figure or page while Paper Reader's window was minimised,
  the agent was told the document hadn't loaded.

## 1.14.1 (2026-12-21)

- With the voice off, `↑` and `↓` now move the reading point too, like `←` and `→`.
- Fixed: after clicking **Read aloud**, **Skip citations** or **Skip brackets**, the arrow keys and `Space` went to
  the tick box instead of the reader, so the page scrolled and the reading point stayed put.

## 1.14.0 (2026-12-21)

- **Read it yourself.** Untick **Read aloud** in the player bar (or press `V`) to turn the voice off. The current
  sentence stays highlighted and moves only when you move it: arrow keys, `Space` / `Shift` + `Space`, the ⏮ ⏭
  buttons or a click on a line. Your place is remembered for **Continue reading**, and the setting is kept between
  sessions. Turn the voice back on to have it read from where you are.

## 1.13.0 (2026-12-20)

- **Pictures in Word documents.** Pictures now show in place instead of an "[image]" note, on a white background
  so transparent drawings stay visible in dark mode. Click one, or press `Enter` on it, to see it full size.
  Captioned pictures get a preview in the Figures tab, and jumping to a figure outlines its picture.
- Pictures that can't be shown are marked with a note saying why: EMF and WMF drawings, pictures linked from outside
  the document (never fetched), and formats the system can't draw (such as TIFF on Windows and Linux).
- Opening a Word document waits for its pictures to load, so bookmarks, go-to and the paper map land in the right place.

## 1.12.1 (2026-12-20)

- **An update reopens your document.** After **Update and restart**, Paper Reader opens the document you had open
  again, at the sentence you were on, instead of the start screen. (This takes effect from the next update onward,
  because the version doing the update is the one that saves the document.)

## 1.12.0 (2026-12-20)

- **Find in the document.** `Ctrl` + `F` (`Cmd` + `F` on macOS), or **Find** in the top bar, searches the whole text,
  ignoring case and line breaks. All matches are marked and the current one is outlined; `Enter` and `Shift` + `Enter`
  (or `F3`) step through them.
- **Figures tab.** The Topics panel has a second tab listing every figure and table caption with its page and, in
  PDFs, a picture of the figure or table. Filter by figures or tables and click one to jump to it.
- **Paper map.** A strip down the right edge shows the whole document: pages, section starts, figures and tables,
  highlights, bookmarks, search matches, the reading position and what's on screen. Hover for the section and page,
  click or drag to go there; `M` or **Map** hides it.
- Jumping to a spot (from the panel, a search or an agent) now keeps it clear of open side panels.

## 1.11.0 (2026-12-20)

- **Paper Reader updates itself.** When a new version is out, click **Update and restart**: it downloads the version
  for your computer, saves your place and notes, installs it and reopens. On Windows it runs the new installer
  silently (or swaps the folder for the portable version); on macOS and Linux it swaps the app folder. Nothing
  installs without the click.
- **Updates are signed.** The app installs an update only if its checksum list carries a valid signature from the
  release key, which is kept offline, off GitHub; the list must name that exact version and the download must match
  it. If anything doesn't check out, it says why and offers the release page instead. This version is the first that
  can update itself: install it the usual way once.

## 1.10.0 (2026-12-19)

- **Agents can show you a place in a document.** `open_document` and `read_text` take a `go_to` target, and a new
  `go_to` tool moves the open document: a section ("Methodology", "3.2"), a figure or table ("Figure 2.1", or a
  description such as "the architecture diagram"), a page ("page 40") or any phrase. Paper Reader scrolls there and
  outlines the spot for a few seconds; for a PDF figure or table the outline covers the figure or table itself, not
  just its caption. A new `list_contents` tool lists the sections and figure and table captions so the agent can pick.

## 1.9.0 (2026-12-19)

- **Word documents.** Paper Reader now opens `.docx` files from **Open file**, drag and drop, **Open With** (Windows,
  macOS, Linux) and AI agents. They show in the same flowing view as Markdown, with headings in the Topics panel, each
  table cell read on its own, footnotes under **Notes** at the end, and bookmarks. Headers, footers, comments and Word
  equations are left out, and page layout isn't kept. Older `.doc`, `.odt` and `.rtf` files get a message asking for
  `.docx` or PDF. Highlights and notes stay PDF-only.

## 1.8.0 (2026-12-17)

- **Tables in PDFs are read cell by cell.** A short pause separates the cells of a row, and each row is its own
  sentence, so a row is no longer read as one run-on sentence. This also covers cells that wrap over several lines,
  tables of contents and lists of abbreviations. Ordinary text reads as before.

## 1.7.0 (2026-12-17)

- **Topics panel.** A **Topics** button (or **T**) opens a panel on the left with the document's sections. Click one
  to jump there and read from that heading. PDFs use their own table of contents, or detected headings when they
  have none; Markdown uses its headings. The current section is highlighted as you read or scroll, sections fold and
  unfold, and documents with more than 30 topics get a search box. The arrow keys, Enter and Esc work in the panel.
- Headings from a PDF's table of contents are now read on their own, not run into the text below them, and a section
  number such as "1." is read with its title.

## 1.6.0 (2026-12-12)

- **Page numbers aren't read aloud.** In PDFs, a page number in the top or bottom margin (`3`, `iv`, `Page 3`,
  `3 of 9`, `- 3 -`) is skipped, so a sentence that runs onto the next page is no longer interrupted by the number.
  Highlights, notes and bookmarks are unaffected.

## 1.5.0 (2026-12-12)

- **Copy text from PDFs.** Drag across text in a PDF and press **Ctrl+C** (**Cmd+C** on macOS) or click the new
  **Copy** button next to the highlight colours. Opening a highlight also offers **Copy** for its text. Copying in
  Markdown and plain text works as before.

## 1.4.0 (2026-12-03)

- **Open with Paper Reader.** Right-click a PDF, Markdown or text file and choose **Open with → Paper Reader** on
  Windows, macOS or Linux. If Paper Reader is already open, the file opens in its window instead of a second copy.
  Paper Reader is only added to the list; it never becomes the default app for these files.
  - Windows: registered by the installer.
  - macOS: declared by the app, so Finder lists it once it's in Applications.
  - Linux: the app adds a per-user desktop entry the first time it runs.

## 1.3.0 (2026-12-01)

- **Bookmarks.** Paper Reader remembers where you stopped reading each document (PDF, Markdown or text). When you
  open it again, the bottom bar offers **Continue reading** from that spot.
- Add as many bookmarks as you like: **B** bookmarks the sentence being read (or removes its bookmark), **Shift+B**
  jumps to the next one, and the new bookmark button next to ⏭ lists them all with a delete button on each. In PDFs a
  small ribbon in the margin marks each bookmarked line. Bookmarks and reading positions are matched by the document's
  contents, so renaming or moving a file doesn't lose them.

## 1.2.0 (2026-11-28)

- **Skip brackets** option next to Skip citations: when it's on, nothing inside `( )`, `[ ]` or `{ }` is read aloud,
  even when the brackets run across sentences. Off by default.

## 1.1.0 (2026-11-27)

- **Highlights and notes for PDFs.** Drag across text to highlight it in one of five colours, add a comment to any
  highlight, or right-click a page to pin a note. A **Notes** panel lists them all in page order; click one to jump to it.
  Clicking a highlight opens it, with a button to read aloud from there.
- Each entry in the Notes panel has a delete button, with **Undo**.
- Notes save automatically in Paper Reader's data folder and come back when you open the same PDF again, even if it's
  renamed or moved. The PDF itself is never changed.
- **Save annotated copy** (or Ctrl+S) writes your highlights and notes into a copy of the PDF as standard annotations,
  so they show up in Acrobat, Edge, Chrome, Firefox, Preview, Zotero and other readers.
- The top bar now stays at the top of the window however far you scroll. While you read it slides out of the way, and moving the mouse to the top edge (or scrolling up) brings it back.

## 1.0.0 (2026-11-27)

Desktop apps: no Python or scripts needed.

- Downloadable apps for Windows (installer or portable zip), macOS (Apple silicon) and Linux (x64), built by GitHub Actions.
- Paper Reader opens in its own window, and closing it quits. Linux uses a Chromium-family app window, or the browser with a Quit button.
- On first launch it offers a one-time 340 MB voice download, with progress, checksum checks and resume.
- An **Agents** button shows the exact MCP setup command and JSON for your installation. The MCP server ships with the app as `paper-reader-mcp`.
- When an agent opens a document and Paper Reader isn't running, the app starts and shows it in its window.
- Documents from agents go to the window you last used, not to old background tabs.
- Update notices: when a newer version is released, Paper Reader says so and links to the download. It never installs anything itself, and the check can be turned off in **About**.
- An **About** dialog with the version and update settings.
- New app icon, and a log file in the app's data folder.
- Third-party notices are bundled. The prebuilt apps include GPL-3.0 components (eSpeak NG, phonemizer).

## 0.1.0 (2026-11-27)

First public version.

- Read PDF, Markdown and plain-text files aloud with local Kokoro text-to-speech (28 English voices, adjustable speed).
- Sentence and current-line highlighting; click any line to read from there.
- Paste text directly, as Markdown or plain text.
- Zoom (buttons, keyboard, Ctrl + wheel, fit to width) with sharp re-rendering.
- Citation skipping, re-joining of hyphenated words and other clean-up for papers.
- MCP server (`mcp_server.py`) with `open_document`, `read_text` and `control_playback` tools.
- Setup scripts for Windows and macOS/Linux with checksum-verified downloads.

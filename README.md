# Paper Reader

Listen to research papers, drafts and notes, read aloud by a natural-sounding voice
that runs entirely on your own computer. Paper Reader shows the document and
highlights the line being read, so you can follow along.

- **PDF, Word, Markdown and plain text.** Open a file or paste text straight in.
- **Follow along.** The current sentence is shaded, and the line being spoken is highlighted.
- **Click any line** to start reading from there.
- **Made for papers.** It can skip citations like `[12]` and `(Smith et al., 2020)`,
  or everything in brackets (asides, equation numbers, abbreviations), rejoins words hyphenated across line breaks, ignores page numbers and the arXiv side stamp, and pauses between table cells.
- **28 English voices** (US and UK) with adjustable speed, from [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M).
- **Zoom** for big screens, with sharp re-rendering and reading that follows across columns.
- **Agent-ready.** It includes an [MCP](https://modelcontextprotocol.io) server, so AI agents
  such as Claude Code can open a document in it and read it to you.
- **Private and offline.** Documents never leave your machine, and there are no accounts, API keys or usage costs.

## Download

Get the latest version from the **[Releases page](https://github.com/RushanNanayakkara/paper-reader/releases/latest)**.
Nothing else needs installing.

| System | File | How to install |
|---|---|---|
| **Windows 10/11** | `PaperReader-…-windows-x64-setup.exe` | Run it. No admin rights needed. (A `…-portable.zip` is also available.) |
| **macOS** (Apple silicon) | `PaperReader-…-macos-arm64.zip` | Unzip, then drag **Paper Reader** into Applications. |
| **Linux** (x64) | `PaperReader-…-linux-x64.tar.gz` | Extract, then run `PaperReader/PaperReader`. |

**The first time you open it**, Paper Reader offers to download its voice (340 MB, once). After that it works offline.

**Updates:** when a new version is out, Paper Reader shows a notice. Click **Update and restart** and it downloads the
new version, checks its signature, saves your place and notes, installs it and reopens with the same document at the same sentence. Nothing installs without that
click. Your voice, settings, notes and bookmarks are kept. If the app can't replace itself (for example, it's in a folder
you can't write to), the notice offers **Download** instead, which opens the release page. You can turn the check off in
**About**.

**Security warnings on first launch.** The apps aren't code-signed yet (signing costs money), so your system will warn you once:
- **Windows:** "Windows protected your PC". Click **More info**, then **Run anyway**.
- **macOS:** "Paper Reader can't be opened". Open **System Settings → Privacy & Security**, scroll down, and click **Open Anyway**.

**Linux:** the app window uses Chrome, Chromium, Edge or Brave if one is installed. Otherwise it opens in your default browser, with a **Quit** button in the page.

## Use

Open **Paper Reader**, then click **Open file** or **Paste text**, or drag a file onto the window.

You can also right-click a PDF, Word (.docx), Markdown or text file and choose **Open with → Paper Reader** (on macOS, **Open With**).
If Paper Reader is already open, the file opens in its window. This only adds Paper Reader to the list; it doesn't
change which app opens these files by default (you can choose that yourself in the same menu).
- **Windows:** set up by the installer. With the portable zip, use **Open with → Choose another app** and browse to `PaperReader.exe`.
- **macOS:** works once the app is in Applications.
- **Linux:** run Paper Reader once and it adds itself to your applications menu and to Open With (it writes
  `~/.local/share/applications/paper-reader.desktop`, and updates it if you move the folder).
Closing the window quits the app.

| Key | Action |
|---|---|
| `Space` | Play / pause (with the voice off: next sentence; `Shift` + `Space` for the previous one) |
| `V` | Turn the voice on or off (read it yourself) |
| `←` `→` | Previous / next sentence (with the voice off, `↑` `↓` too) |
| `+` `-` `0` | Zoom in / out / reset |
| `W` | Fit to window width |
| `Ctrl` + mouse wheel | Zoom |
| `Ctrl` + `Enter` | Read pasted text |
| `Ctrl` + `C` (`Cmd` + `C` on macOS) | Copy the selected text, including text selected in a PDF |
| `Ctrl` + `S` | Save an annotated copy of the PDF |
| `B` / `Shift` + `B` | Bookmark the current sentence (or remove its bookmark) / go to the next bookmark |
| `T` | Show or hide the Topics panel |
| `Ctrl` + `F` (`Cmd` + `F` on macOS) | Find in the document; `Enter` / `Shift` + `Enter` (or `F3`) for the next / previous match, `Esc` to close |
| `M` | Show or hide the paper map |

Your voice, speed, zoom, citation and bracket settings are remembered between sessions.

**Highlights and notes (PDF):** drag across text to highlight it and pick a colour, click **Comment** to add a
note to it, or click **Copy** (or press Ctrl+C) to copy the text. Right-click anywhere on a page to pin a note there. Click a highlight or note to change its colour, edit
or delete it, or read aloud from that point. **Notes** in the top bar opens a list of everything you've marked.
Notes save automatically and come back whenever you open the same PDF (matched by its contents, so renaming or moving
the file doesn't matter). **Save annotated copy** (Ctrl+S) writes them into a copy of the PDF as standard annotations
that other PDF readers show; your original file is never changed.

**Bookmarks and picking up where you left off:** Paper Reader remembers where you stopped reading each document.
When you open it again, the bar at the bottom offers **Continue reading** from there. To mark places yourself, press
`B` on the sentence being read (press it again to remove that bookmark); a document can have as many bookmarks as you
like. The bookmark button next to ⏭ lists them all: click one to jump there, or × to remove it. `Shift` + `B` steps
through them in order, and in PDFs a small ribbon in the margin shows where each one is. This works for PDFs, Word documents,
Markdown and text, and like notes it's matched by the document's contents, not its file name.

**Topics:** the **Topics** button (or `T`) opens a panel on the left listing the document's sections. Click one to
jump there; reading carries on from that heading. PDFs use their own table of contents when they have one (most
papers and theses made with LaTeX or Word do); otherwise Paper Reader detects the headings, and says so. Markdown
files and Word documents use their headings. The section being read, or scrolled to, is highlighted, and long lists get a search box.
The panel's **Figures** tab lists every figure and table caption ("Figure 3.1", "Table 2", "Fig. 4" and so on) with its
page and, in PDFs, a small picture of the figure or table itself. Filter by figures or tables, and click one to jump
there with it outlined.

**Find:** `Ctrl` + `F` (or **Find** in the top bar) searches the whole document, ignoring case and line breaks, so a
phrase split across lines or pages is still found. Every match is marked, the current one is outlined, and the bar
shows how many there are.

**Reading without the voice:** untick **Read aloud** in the player bar (or press `V`) to read at your own pace. The
reading point stays highlighted and moves only when you do: the arrow keys, `Space` / `Shift` + `Space`, ⏭ / ⏮, or a
click on any line. Topics, bookmarks and **Continue reading** move it too, and your place is remembered as it is
when listening. (`↑` and `↓` move the reading point only while the voice is off; to scroll, use the mouse wheel,
`Page Up` / `Page Down` or the paper map.) Tick **Read aloud** again (or press `V`) and press play to have the rest read from that point.

**Paper map:** a thin strip down the right edge shows the whole document at once: pages, section starts, figures (blue)
and tables (green), your highlights, bookmarks, search matches, where the voice is reading and the part on screen.
Hover to see the section and page; click or drag to go there. **Map** in the top bar (or `M`) hides or shows it.

**Word documents (.docx)** open in the same flowing view as Markdown, not as pages: headings, paragraphs, lists,
tables, pictures, links and footnotes (gathered under **Notes** at the end) are kept, and headers, footers, comments
and Word equations are left out. Tracked changes are read as if accepted. Highlights and notes are for PDFs only; bookmarks
work. Pictures show in place and aren't read aloud; click one (or press `Enter` on it) to see it full size, and
captioned ones appear in the Topics panel's **Figures** tab with a preview. A few kinds can't be shown and are marked
with a short note instead: EMF and WMF drawings (common in files from older Word, Visio or Excel), pictures linked from
outside the document (Paper Reader never fetches them), and formats the system's browser engine can't draw, such as TIFF
on Windows and Linux. Charts and SmartArt built inside Word aren't pictures and are left out. Older `.doc`, `.odt` and `.rtf` files need saving as `.docx` or PDF first.

**What's read:** headings, paragraphs, list items, quotes and table cells.
Code blocks, `$$ … $$` math blocks and images are shown but skipped.
Scanned PDFs (images of pages with no text layer) can't be read.

## Let AI agents use it (MCP)

`mcp_server.py` is a [Model Context Protocol](https://modelcontextprotocol.io) server that uses only
the Python standard library. It gives agents eight tools:

| Tool | What it does |
|---|---|
| `open_document` | Open a PDF, Word (.docx), Markdown or text file by path. Optional `go_to` (a section, figure, table, page or phrase to show), `start_at` and `autoplay`. |
| `read_text` | Show and read text the agent provides (Markdown or plain). |
| `go_to` | Show a place in the open document: a section ("Methodology", "3.2"), a figure or table ("Figure 2.1", or a description such as "the architecture diagram"), a page ("page 40") or a phrase. It scrolls there and outlines it for a few seconds. |
| `list_contents` | List the open document's sections (with pages) and figure and table captions. |
| `annotate` | Highlight text in the open PDF and attach comments, or pin a note to a page. The agent quotes the words to mark; Paper Reader finds them (ignoring case, spacing, punctuation and line breaks) and reports each item that it couldn't place. |
| `list_annotations` | List the open PDF's highlights and notes, with who made each one. |
| `remove_annotations` | Remove highlights and notes an agent made. |
| `control_playback` | `play`, `pause`, `next`, `previous`, `stop`. |

If Paper Reader isn't running, the MCP server starts it and the document appears in its window.

**What agents can mark up:** highlights and notes from an agent appear straight away, labelled with its name
(for example "Claude Code") in the Notes panel and in a saved annotated copy, and they're saved with your own. Each
change offers **Undo** in the Notes panel. An agent can remove only what an agent added: never your own highlights
and notes, and never one of its own that you've since edited or recoloured, which then counts as yours. Agents can
also read your highlights and notes, so they can answer questions about them. This works for PDFs only.

**Setup:** in Paper Reader, click **Agents**. It shows the exact command for Claude Code, and the
JSON for other MCP clients such as Claude Desktop, with the paths for your installation filled in,
plus a Copy button. The MCP server ships inside the app as `paper-reader-mcp`.

For Claude Code, the command looks like:

```bash
claude mcp add paper-reader --scope user -- "<install folder>/paper-reader-mcp"
```

Then ask your agent something like *"read me section 4.3 of thesis/ch4.md"*.

> Sound may need one click: if an agent asks for autoplay before you've clicked in the window,
> the play button pulses. Press it once.

## Privacy and security

- Everything runs locally. The only network access is the one-time voice download, which you start yourself (from GitHub, checked against a SHA-256 checksum),
  and the update check: one request to GitHub's API for the latest release number when the app starts. It sends nothing about you or your documents, and you can turn it off in **About**.
- **Updates are signed.** Each release carries a list of its files' SHA-256 checksums, signed with an Ed25519 key that
  is kept offline, off GitHub. The app has the public half built in and installs an update only if the signature is
  valid, the list names that exact version, and the download matches its checksum. Someone who took over the GitHub
  account or the build couldn't make the app install their release; at most it would fall back to **Download**.
- The server listens on `127.0.0.1` only, so other computers can't reach it.
- Documents sent by agents are kept in memory (the last 10), never written to disk, and the server never reads files from disk itself.
- Your PDF highlights and notes are stored as small files in Paper Reader's data folder (in `annotations/`), never inside your PDFs unless you save an annotated copy. Reading positions and bookmarks are kept the same way, in `bookmarks/`.
- Requests from other websites to the agent endpoints are rejected.
- Any HTML inside Markdown is shown as text, never run.

## Troubleshooting

- **"Port 8765 is being used by another program"**: another app is using Paper Reader's port. Close it and try again.
- **The voice download failed**: check your connection and click **Try again**. It resumes where it stopped.
- **Something else**: the log is in `%LOCALAPPDATA%\PaperReader\paper-reader.log` (Windows),
  `~/Library/Application Support/PaperReader/paper-reader.log` (macOS) or `~/.local/share/paper-reader/paper-reader.log` (Linux).
  The downloaded voice lives in the same folder.

## Run from source

For development, or on systems without a prebuilt app. Needs Python **3.10–3.12**.

```powershell
git clone https://github.com/RushanNanayakkara/paper-reader.git
cd paper-reader
powershell -ExecutionPolicy Bypass -File setup.ps1     # Windows   (./setup.sh on macOS/Linux)
.venv\Scripts\python.exe app_main.py                  # (.venv/bin/python app_main.py)
```

The setup script creates `.venv`, installs `requirements.txt`, and downloads the voice model and PDF.js
with checksum checks. `run.bat` / `run.sh` start the plain server in a browser tab instead.

**Building the apps:** `pip install -r requirements-build.txt`, `python tools/fetch_assets.py`, then
`pyinstaller packaging/paper-reader.spec`. GitHub Actions (`.github/workflows/build.yml`) builds all
three platforms, and pushing a `v*` tag attaches them to a draft release.

**Releasing:** push the tag, wait for the builds, then run `python tools/release_sign.py sign vX.Y.Z` on the computer
that holds the release key. It adds the signed checksum list to the draft; then publish it. Releases without it still
download fine but don't update installs automatically. `tools/release_sign.py keygen` made the key (once); back the key
file up, because without it later releases can't update existing installs.

## How it works

`server.py` (FastAPI) serves the page and turns sentences into speech with
[kokoro-onnx](https://github.com/thewh1teagle/kokoro-onnx). The page (`static/`) renders PDFs with
[PDF.js](https://mozilla.github.io/pdf.js/) and Markdown with a small built-in renderer (`static/md.js`).
It splits the text into sentences, requests audio a couple of sentences ahead, and estimates the
current line from audio progress.

## Licence

Paper Reader's own source code is released under the [MIT License](LICENSE).

The prebuilt apps also contain third-party components under their own licences, including
**GPL-3.0** components (eSpeak NG and phonemizer, used to turn text into speech sounds). The apps
as distributed are therefore subject to the GPL-3.0 as well. See
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), which is also included in every app, for the
full list, licences and source links.

The voice model ([Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M), Apache-2.0) isn't bundled.
The app downloads it on first launch.

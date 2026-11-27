# Paper Reader

Listen to research papers, drafts and notes, read aloud by a natural-sounding voice
that runs entirely on your own computer. Paper Reader shows the document and
highlights the line being read, so you can follow along.

- **PDF, Markdown and plain text.** Open a file or paste text straight in.
- **Follow along.** The current sentence is shaded, and the line being spoken is highlighted.
- **Click any line** to start reading from there.
- **Made for papers.** It can skip citations like `[12]` and `(Smith et al., 2020)`,
  rejoins words hyphenated across line breaks, and ignores the arXiv side stamp.
- **28 English voices** (US and UK) with adjustable speed, from [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M).
- **Zoom** for big screens, with sharp re-rendering and reading that follows across columns.
- **Agent-ready.** It includes an [MCP](https://modelcontextprotocol.io) server, so AI agents
  such as Claude Code can open a document in it and read it to you.
- **Private and offline.** Documents never leave your machine, and there are no accounts, API keys or usage costs.

## Requirements

- Windows, macOS or Linux. Developed and tested on Windows 11; the macOS/Linux scripts are provided but less tested.
- Python **3.10–3.12** (the speech libraries don't support 3.13+ yet).
- About 600 MB of disk space, mostly the voice model.
- No GPU needed: speech is generated faster than real time on an ordinary CPU.

## Install

```powershell
git clone https://github.com/RushanNanayakkara/paper-reader.git
cd paper-reader
powershell -ExecutionPolicy Bypass -File setup.ps1     # Windows
```

```bash
./setup.sh                                            # macOS / Linux
```

The setup script:
1. creates a `.venv` with a compatible Python;
2. installs the packages in `requirements.txt`;
3. downloads the Kokoro voice model (~340 MB) and PDF.js, checking each file against a SHA-256 checksum.

It's safe to run again: anything already in place is kept.

## Use

Start it with **`run.bat`** (Windows) or **`./run.sh`** (macOS/Linux). It opens in your browser
at `http://127.0.0.1:8765`. Then click **Open file** or **Paste text**, or drag a file onto the page.

| Key | Action |
|---|---|
| `Space` | Play / pause |
| `←` `→` | Previous / next sentence |
| `+` `-` `0` | Zoom in / out / reset |
| `W` | Fit to window width |
| `Ctrl` + mouse wheel | Zoom |
| `Ctrl` + `Enter` | Read pasted text |

Your voice, speed, zoom and citation settings are remembered in the browser.

**What's read:** headings, paragraphs, list items, quotes and table cells.
Code blocks, `$$ … $$` math blocks and images are shown but skipped.
Scanned PDFs (images of pages with no text layer) can't be read.

## Let AI agents use it (MCP)

`mcp_server.py` is a [Model Context Protocol](https://modelcontextprotocol.io) server that uses only
the Python standard library. It gives agents three tools:

| Tool | What it does |
|---|---|
| `open_document` | Open a PDF, Markdown or text file by path. Optional `start_at` (a heading or phrase) and `autoplay`. |
| `read_text` | Show and read text the agent provides (Markdown or plain). |
| `control_playback` | `play`, `pause`, `next`, `previous`, `stop`. |

If Paper Reader isn't running, the MCP server starts it in a minimised window; close that window to stop it.
If a Paper Reader tab is open, the document appears there; otherwise a new tab opens.

**Claude Code.** The setup script prints this command with your paths filled in:

```bash
claude mcp add paper-reader --scope user -- "<path>/.venv/Scripts/python.exe" "<path>/mcp_server.py"
```

(On macOS/Linux use `.venv/bin/python`.)

**Other MCP clients** (for example Claude Desktop's `claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "paper-reader": {
      "command": "C:\\path\\to\\paper-reader\\.venv\\Scripts\\python.exe",
      "args": ["C:\\path\\to\\paper-reader\\mcp_server.py"]
    }
  }
}
```

Then ask your agent something like *"read me section 4.3 of thesis/ch4.md"*.

> Browsers block sound until you've clicked a page once. If an agent asks for autoplay in a
> freshly opened tab, the play button pulses: press it once.

## Privacy and security

- Everything runs locally. The only network access is the one-time download in the setup script.
- The server listens on `127.0.0.1` only, so other computers can't reach it.
- Documents sent by agents are kept in memory (the last 10), never written to disk, and the server never reads files from disk itself.
- Requests from other websites to the agent endpoints are rejected.
- Any HTML inside Markdown is shown as text, never run.

## Troubleshooting

- **"Speech server not responding"**: the server window was closed. Start `run.bat` / `run.sh` again.
- **Port 8765 is already in use**: Paper Reader is probably already running (perhaps started by an agent). Use the open tab, or close the other window.
- **No Python 3.10–3.12**: install Python 3.12 (`winget install Python.Python.3.12`, `py install 3.12` or `brew install python@3.12`) and run setup again.

## How it works

`server.py` (FastAPI) serves the page and turns sentences into speech with
[kokoro-onnx](https://github.com/thewh1teagle/kokoro-onnx). The page (`static/`) renders PDFs with
[PDF.js](https://mozilla.github.io/pdf.js/) and Markdown with a small built-in renderer (`static/md.js`).
It splits the text into sentences, requests audio a couple of sentences ahead, and estimates the
current line from audio progress.

## Licence

Paper Reader is released under the [MIT License](LICENSE).

It relies on these projects, which keep their own licences:

| Component | Licence | How it's included |
|---|---|---|
| [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) voice model | Apache-2.0 | downloaded by setup |
| [kokoro-onnx](https://github.com/thewh1teagle/kokoro-onnx) | MIT | installed by pip |
| [eSpeak NG](https://github.com/espeak-ng/espeak-ng) (phonemizer, via kokoro-onnx) | GPL-3.0 | installed by pip |
| [ONNX Runtime](https://github.com/microsoft/onnxruntime) | MIT | installed by pip |
| [PDF.js](https://github.com/mozilla/pdf.js) | Apache-2.0 | downloaded by setup |
| [FastAPI](https://github.com/fastapi/fastapi), [Pydantic](https://github.com/pydantic/pydantic) | MIT | installed by pip |
| [Uvicorn](https://github.com/encode/uvicorn), [python-soundfile](https://github.com/bastibe/python-soundfile) | BSD-3-Clause | installed by pip |

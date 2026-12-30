"""Paper Reader MCP server: lets an AI agent open documents in Paper Reader.

Speaks the Model Context Protocol over stdio (newline-delimited JSON-RPC 2.0).
Standard library only. The packaged app ships it as `paper-reader-mcp`; the app's
"Agents" button shows the exact command to register it. From source:

    claude mcp add paper-reader -- "<venv python>" "<this folder>/mcp_server.py"

Tools
  open_document     open a PDF / Markdown / text file and (optionally) start reading
  read_text         show and read text the agent provides (Markdown or plain text)
  go_to             show a section, figure, table, page or phrase in the open document
  list_contents     the open document's sections and figure/table captions
  annotate          highlight quoted text in the open PDF and attach comments, or pin page notes
  list_annotations  the open PDF's highlights and notes, the user's included
  remove_annotations  remove highlights and notes an agent made (never the user's)
  control_playback  play / pause / next / previous / stop in the open page

If Paper Reader isn't running, the app is started (it opens its own window) and the
document appears there. If it's running, the document goes to the window in use.
"""
import base64
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
import webbrowser
from pathlib import Path

VERSION = "1.16.1"
ROOT = Path(__file__).resolve().parent
BASE = "http://127.0.0.1:8765"
MAX_BYTES = 60 * 1024 * 1024
SUPPORTED_PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"]
MD_EXT = {".md", ".markdown", ".mdown"}

# Never route localhost calls through a system proxy.
_http = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def log(*args):
    print("[paper-reader-mcp]", *args, file=sys.stderr, flush=True)


class ToolError(Exception):
    """An error to report back to the agent as a tool result (not a protocol error)."""


# ---------------------------------------------------------------------------
# Talking to the Paper Reader app
# ---------------------------------------------------------------------------
def api(method, path, body=None, timeout=10):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method,
                                 headers={"Content-Type": "application/json"} if data else {})
    try:
        with _http.open(req, timeout=timeout) as r:
            return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")
        try:
            detail = json.loads(detail).get("detail", detail)
        except ValueError:
            pass
        raise ToolError(f"Paper Reader rejected the request ({e.code}): {detail}") from None


def health():
    try:
        h = api("GET", "/api/health", timeout=2)
        return h if h.get("app") == "paper-reader" else None
    except Exception:
        return None


def app_running():
    return health() is not None


def app_command():
    """The desktop app: the packaged executable next to this one, or app_main.py from source."""
    if getattr(sys, "frozen", False):
        exe = Path(sys.executable).with_name("PaperReader.exe" if os.name == "nt" else "PaperReader")
        return [str(exe)]
    py = Path(sys.executable)
    if os.name == "nt" and py.with_name("pythonw.exe").exists():
        py = py.with_name("pythonw.exe")  # no console window
    return [str(py), str(ROOT / "app_main.py")]


def ensure_app():
    """Start the Paper Reader app (it opens its own window) if needed. Returns True if started now."""
    if app_running():
        return False
    cmd = app_command()
    # Not running means no pages are connected; old browser tabs may reconnect once the server is up,
    # so below we wait for the app's own window rather than "any page".
    # Fully detached, with no handles shared with this process: our stdout is the MCP channel.
    kw = dict(stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, cwd=str(Path(cmd[-1]).parent))
    if os.name == "nt":
        kw["creationflags"] = subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP
    else:
        kw["start_new_session"] = True
    subprocess.Popen(cmd, **kw)
    log("starting Paper Reader:", " ".join(cmd))
    deadline = time.time() + 60
    while time.time() < deadline:
        time.sleep(0.4)
        if app_running():
            break
    else:
        raise ToolError("Paper Reader didn't start within 60 s. Port 8765 may be taken by another program. "
                        "Try opening Paper Reader yourself to see the error.")
    # Wait for the app's own window to connect, so the document goes there.
    deadline = time.time() + 15
    while time.time() < deadline and not (health() or {}).get("app_window_open"):
        time.sleep(0.3)
    return True


def wait_for(doc_id, key, seconds):
    deadline = time.time() + seconds
    while time.time() < deadline:
        meta = api("GET", f"/api/docs/{doc_id}/meta")
        if meta.get(key):
            return meta
        time.sleep(0.25)
    return api("GET", f"/api/docs/{doc_id}/meta")


def deliver(payload):
    """Send a document to the app and make sure a page shows it. Returns a status message."""
    started = ensure_app()
    r = api("POST", "/api/docs", payload, timeout=120)
    doc_id, where = r["id"], "the open Paper Reader window"
    meta = wait_for(doc_id, "received", 4) if r.get("sent_to_open_page") else {}
    if not meta.get("received"):
        webbrowser.open(r["url"])
        where = "a new browser tab"
    meta = wait_for(doc_id, "acked", 45)

    name = payload["name"]
    if not meta.get("acked"):
        return (f"Sent '{name}' to Paper Reader ({where}, {r['url']}), but the page hasn't confirmed it loaded yet. "
                "If nothing appeared, ask the user to open that URL.")
    parts = [f"Opened '{name}' in Paper Reader in {where} ({meta.get('sentences', 0)} sentences)."]
    if started:
        parts.append("Paper Reader was not running, so it was started.")
    if (health() or {}).get("model") not in (None, "ready"):
        parts.append("Its voice isn't downloaded yet: the app is showing the user a one-time 340 MB download "
                     "(their choice); reading works once that finishes.")
    if meta.get("error"):
        parts.append(f"Note: {meta['error']}")
    elif meta.get("found"):
        parts.append(meta["found"])
    elif payload.get("start_at"):
        parts.append(f"Positioned at \"{payload['start_at']}\".")
    if meta.get("sentences", 0) == 0:
        parts.append("No readable text was found (a scanned PDF has no text layer).")
    elif payload.get("autoplay"):
        parts.append("Reading has started. If the browser blocked sound, the page asks the user to press play once.")
    else:
        parts.append("The user can press play (or Space), or click any line to start reading there.")
    return " ".join(parts)


# ---------------------------------------------------------------------------
# Tools
# ---------------------------------------------------------------------------
def tool_open_document(args):
    raw = (args.get("path") or "").strip().strip('"')
    if not raw:
        raise ToolError("path is required")
    p = Path(os.path.expandvars(os.path.expanduser(raw)))
    if not p.is_absolute():
        p = Path.cwd() / p
    if not p.is_file():
        raise ToolError(f"File not found: {p}")
    size = p.stat().st_size
    if size > MAX_BYTES:
        raise ToolError(f"File is too large ({size / 1e6:.0f} MB; the limit is {MAX_BYTES / 1e6:.0f} MB).")
    data = p.read_bytes()

    payload = {"name": p.name, "autoplay": bool(args.get("autoplay", False)), **position(args)}
    if data[:5] == b"%PDF-" or p.suffix.lower() == ".pdf":
        if data[:5] != b"%PDF-":
            raise ToolError(f"{p.name} doesn't look like a PDF file.")
        payload.update(format="pdf", data_b64=base64.b64encode(data).decode("ascii"))
    elif p.suffix.lower() == ".docx":
        if data[:2] != b"PK":
            raise ToolError(f"{p.name} doesn't look like a Word (.docx) file.")
        payload.update(format="docx", data_b64=base64.b64encode(data).decode("ascii"))
    elif p.suffix.lower() in (".doc", ".odt", ".rtf", ".pages"):
        raise ToolError(f"Paper Reader can't read {p.suffix.lower()} files. Save it as .docx or PDF first.")
    else:
        if b"\x00" in data[:8192]:
            raise ToolError(f"{p.name} looks like a binary file. Supported: PDF, Word (.docx), Markdown (.md) and plain text.")
        fmt = args.get("format") or ("md" if p.suffix.lower() in MD_EXT else "text")
        payload.update(format="md" if fmt in ("md", "markdown") else "text", text=data.decode("utf-8", "replace"))
    return deliver(payload)


def position(args):
    """Where to put the reader once the document is open: go_to (section, figure, table, page or text) or start_at."""
    go = (args.get("go_to") or "").strip()
    kind = args.get("go_to_kind") or "auto"
    if kind not in GO_KINDS:
        raise ToolError(f"go_to_kind must be one of: {', '.join(GO_KINDS)}")
    return {"start_at": args.get("start_at") or None, "go_to": go or None, "go_to_kind": kind}


def tool_read_text(args):
    text = args.get("text") or ""
    if not text.strip():
        raise ToolError("text is empty")
    fmt = "text" if args.get("format") in ("text", "plain", "plain_text") else "md"
    title = (args.get("title") or ("Markdown from agent" if fmt == "md" else "Text from agent")).strip()[:200]
    return deliver({"name": title, "format": fmt, "text": text,
                    "autoplay": bool(args.get("autoplay", False)), **position(args)})


def ask_page(body, seconds=20):
    if not app_running():
        raise ToolError("Paper Reader isn't running. Open a document first with open_document.")
    r = api("POST", "/api/ask", body)
    if not r.get("sent_to_open_page"):
        raise ToolError("No Paper Reader window is open. Open a document first with open_document.")
    deadline = time.time() + seconds
    while time.time() < deadline:
        ans = api("GET", f"/api/ask/{r['req']}").get("answer")
        if ans:
            if not ans.get("ok"):
                raise ToolError(ans.get("message") or "Paper Reader couldn't do that.")
            return ans.get("message", "")
        time.sleep(0.2)
    raise ToolError("The Paper Reader window didn't answer. It may still be loading a document; try again.")


def tool_go_to(args):
    target = (args.get("target") or "").strip()
    if not target:
        raise ToolError("target is required")
    kind = args.get("kind") or "auto"
    if kind not in GO_KINDS:
        raise ToolError(f"kind must be one of: {', '.join(GO_KINDS)}")
    return ask_page({"what": "goto", "target": target, "kind": kind, "read": bool(args.get("read", False))})


def tool_list_contents(args):
    return ask_page({"what": "contents"})


COLORS = ("yellow", "red", "green", "blue", "purple")
client_name = "Agent"  # from the client's initialize message; shown next to what it adds


def _whole(v, what):
    if v is None:
        return None
    if isinstance(v, bool) or not isinstance(v, (int, float)) or v != int(v) or v < 1:
        raise ToolError(f"{what} must be a whole number, 1 or more")
    return int(v)


def tool_annotate(args):
    items = args.get("items")
    if not isinstance(items, list) or not items:
        raise ToolError("items is required: a list of highlights and notes to add")
    if len(items) > 100:
        raise ToolError("Too many items; send at most 100 at a time.")
    out = []
    for k, it in enumerate(items, 1):
        if not isinstance(it, dict):
            raise ToolError(f"item {k} must be an object")
        color = it.get("color") or "yellow"
        if color not in COLORS:
            raise ToolError(f"item {k}: color must be one of: {', '.join(COLORS)}")
        quote, comment = str(it.get("quote") or "").strip(), str(it.get("comment") or "").strip()
        if len(quote) > 5000 or len(comment) > 5000:
            raise ToolError(f"item {k}: quote and comment can be at most 5000 characters each")
        out.append({"quote": quote or None, "comment": comment or None, "color": color,
                    "page": _whole(it.get("page"), f"item {k}: page"),
                    "occurrence": _whole(it.get("occurrence"), f"item {k}: occurrence")})
    return ask_page({"what": "annotate", "items": out, "document": args.get("document") or None, "by": client_name})


def tool_list_annotations(args):
    return ask_page({"what": "annotations"})


def tool_remove_annotations(args):
    ids = args.get("ids")
    if not isinstance(ids, list) or not ids or len(ids) > 500:
        raise ToolError("ids is required: a list of 1 to 500 ids from annotate or list_annotations")
    return ask_page({"what": "unannotate", "ids": [str(i) for i in ids], "by": client_name})


def tool_control_playback(args):
    action = args.get("action")
    if not app_running():
        raise ToolError("Paper Reader isn't running. Open a document first.")
    r = api("POST", "/api/control", {"action": action})
    if not r.get("sent_to_open_page"):
        raise ToolError("No Paper Reader window is open. Open a document first.")
    return f"Sent '{action}' to Paper Reader."


_START_AT = {"type": "string", "description": "Optional. Start at the first sentence containing this text "
             "(case-insensitive), e.g. a section heading like '4.2 Feature design'."}
GO_KINDS = ("auto", "section", "figure", "table", "page", "text")
_GO_TO = {"type": "string", "description": "Optional. Where to go once it's open, and show it on screen: a section "
          "('Methodology', '3.2', '4.1 Feature design'), a figure or table ('Figure 3.1', 'Table 2'), a page "
          "('page 12', the PDF's own page count) or any text from the document. Use go_to_kind to say which "
          "when it's ambiguous, or to find a figure by description ('the architecture diagram' with kind figure)."}
_GO_KIND = {"type": "string", "enum": list(GO_KINDS), "default": "auto",
            "description": "What go_to names. auto guesses: 'page N' is a page, 'Figure/Table N' a caption, "
                           "otherwise a section heading, then any text."}
_AUTOPLAY = {"type": "boolean", "default": False, "description": "Start reading aloud immediately. "
             "Only set this when the user asked to have it read now."}

TOOLS = [
    {
        "name": "open_document",
        "title": "Open a document in Paper Reader",
        "description": "Open a local PDF, Word (.docx), Markdown (.md) or plain-text file in Paper Reader, the user's local "
                       "read-aloud app. It shows the document in the browser and reads it aloud with a "
                       "text-to-speech voice, highlighting the line being read. Use this when the user wants a "
                       "file read to them, wants to listen to a paper or draft, or asks to open something in Paper Reader.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "path": {"type": "string", "description": "Absolute path to the file (relative paths resolve against the agent's working directory)."},
                "format": {"type": "string", "enum": ["markdown", "text"], "description": "Optional override for files that aren't PDF or Word. Default: by file extension (.md = markdown, anything else = text)."},
                "go_to": _GO_TO,
                "go_to_kind": _GO_KIND,
                "start_at": _START_AT,
                "autoplay": _AUTOPLAY,
            },
            "required": ["path"],
            "additionalProperties": False,
        },
    },
    {
        "name": "read_text",
        "title": "Read text aloud in Paper Reader",
        "description": "Show text you provide in Paper Reader and read it aloud with line highlighting. "
                       "Use for content that isn't a file, such as a summary you wrote or a section you extracted.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "text": {"type": "string", "description": "The content to show and read."},
                "format": {"type": "string", "enum": ["markdown", "text"], "default": "markdown"},
                "title": {"type": "string", "description": "Name shown in the app's header."},
                "go_to": _GO_TO,
                "go_to_kind": _GO_KIND,
                "start_at": _START_AT,
                "autoplay": _AUTOPLAY,
            },
            "required": ["text"],
            "additionalProperties": False,
        },
    },
    {
        "name": "go_to",
        "title": "Go to a place in the open document",
        "description": "Move the open Paper Reader document to a section, figure, table, page or piece of text, "
                       "scroll it into view and outline it briefly, so the user sees it. Use when the user asks to "
                       "be shown something ('show me Figure 3', 'go to the methodology', 'jump to page 40'). "
                       "If you're not sure what the document calls it, call list_contents first. On failure "
                       "the error lists what the document does have.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "target": {"type": "string", "description": "What to go to, e.g. 'Methodology', '3.2', 'Figure 2.1', 'Table 4', 'page 12', or a phrase from the text."},
                "kind": _GO_KIND,
                "read": {"type": "boolean", "default": False, "description": "Start reading aloud from there. Only when the user asked to listen now."},
            },
            "required": ["target"],
            "additionalProperties": False,
        },
    },
    {
        "name": "list_contents",
        "title": "List sections and figures of the open document",
        "description": "List the sections (with page numbers for PDFs) and the figure and table captions of the "
                       "document open in Paper Reader, so you can pick a go_to target.",
        "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
    },
    {
        "name": "annotate",
        "title": "Highlight and comment on the open PDF",
        "description": "Add highlights, comments and page notes to the PDF open in Paper Reader. To highlight, give the "
                       "exact words from the document as quote (case, spacing, punctuation and line breaks don't "
                       "matter) and optionally a comment on them. For a remark about a whole page, give page and "
                       "comment without a quote. They appear at once, labelled with your name, and are saved with the "
                       "user's own notes; the PDF file itself isn't changed. Use when the user asks you to mark up, "
                       "review or comment on a document. Each item is reported separately, so retry only those that failed.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "items": {
                    "type": "array", "minItems": 1, "maxItems": 100,
                    "items": {
                        "type": "object",
                        "properties": {
                            "quote": {"type": "string", "description": "Text to highlight, word for word. Long enough to be unique, e.g. a sentence. Leave out for a page note."},
                            "comment": {"type": "string", "description": "Your comment on it. Optional with a quote, required for a page note."},
                            "color": {"type": "string", "enum": list(COLORS), "default": "yellow"},
                            "page": {"type": "integer", "minimum": 1, "description": "The PDF's own page count, from 1. Narrows the search for quote, or places a page note."},
                            "occurrence": {"type": "integer", "minimum": 1, "description": "Which match to use when quote appears more than once (1 = first; counted within page if page is given)."},
                        },
                        "additionalProperties": False,
                    },
                },
                "document": {"type": "string", "description": "Optional check: the file name you expect to be open. If another document is open, nothing is added."},
            },
            "required": ["items"],
            "additionalProperties": False,
        },
    },
    {
        "name": "list_annotations",
        "title": "List the open PDF's highlights and notes",
        "description": "List the highlights, comments and notes on the PDF open in Paper Reader, with page, text, id and "
                       "who made each one (the user or an agent). Use to read the user's own notes when they ask "
                       "about them, or to find ids for remove_annotations.",
        "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
    },
    {
        "name": "remove_annotations",
        "title": "Remove an agent's highlights and notes",
        "description": "Remove highlights and notes that an agent added to the open PDF. The user's own, and any "
                       "the user has changed since, are never removed.",
        "inputSchema": {
            "type": "object",
            "properties": {"ids": {"type": "array", "items": {"type": "string"}, "minItems": 1, "maxItems": 500,
                                   "description": "Ids from annotate or list_annotations."}},
            "required": ["ids"],
            "additionalProperties": False,
        },
    },
    {
        "name": "control_playback",
        "title": "Control Paper Reader playback",
        "description": "Play, pause, skip a sentence forward or back, or stop (pause and return to the start) in the open Paper Reader window.",
        "inputSchema": {
            "type": "object",
            "properties": {"action": {"type": "string", "enum": ["play", "pause", "next", "previous", "stop"]}},
            "required": ["action"],
            "additionalProperties": False,
        },
    },
]
HANDLERS = {"open_document": tool_open_document, "read_text": tool_read_text, "go_to": tool_go_to,
            "list_contents": tool_list_contents, "annotate": tool_annotate,
            "list_annotations": tool_list_annotations, "remove_annotations": tool_remove_annotations,
            "control_playback": tool_control_playback}


# ---------------------------------------------------------------------------
# MCP / JSON-RPC over stdio
# ---------------------------------------------------------------------------
def send(msg):
    sys.stdout.buffer.write(json.dumps(msg, ensure_ascii=False).encode("utf-8") + b"\n")
    sys.stdout.buffer.flush()


def handle(req):
    global client_name
    method, params = req.get("method"), req.get("params") or {}
    if method == "initialize":
        requested = params.get("protocolVersion")
        info = params.get("clientInfo") or {}
        client_name = str(info.get("title") or info.get("name") or "Agent").strip()[:60] or "Agent"
        return {
            "protocolVersion": requested if requested in SUPPORTED_PROTOCOLS else SUPPORTED_PROTOCOLS[0],
            "capabilities": {"tools": {"listChanged": False}},
            "serverInfo": {"name": "paper-reader", "title": "Paper Reader", "version": VERSION},
            "instructions": "Paper Reader is the user's local read-aloud app. Use open_document to show and read "
                            "PDF, Word, Markdown and text files to the user (its go_to argument opens at a section, figure, "
                            "table or page), read_text for text you generate, go_to and list_contents to show a "
                            "place in the open document, annotate to highlight and comment on the open PDF when the "
                            "user asks for that, and control_playback to play/pause. Don't autoplay "
                            "unless the user asked to listen now.",
        }
    if method == "ping":
        return {}
    if method == "tools/list":
        return {"tools": TOOLS}
    if method == "tools/call":
        name, args = params.get("name"), params.get("arguments") or {}
        if name not in HANDLERS:
            raise LookupError(f"Unknown tool: {name}")
        try:
            text, is_error = HANDLERS[name](args), False
        except ToolError as e:
            text, is_error = str(e), True
        except Exception as e:  # report, don't crash the server
            log("tool error:", repr(e))
            text, is_error = f"Paper Reader error: {e}", True
        return {"content": [{"type": "text", "text": text}], "isError": is_error}
    raise NotImplementedError(method)


def main():
    log("ready")
    for line in sys.stdin.buffer:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except ValueError:
            send({"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}})
            continue
        if not isinstance(req, dict) or "id" not in req:
            continue  # notifications (e.g. notifications/initialized) need no reply
        try:
            send({"jsonrpc": "2.0", "id": req["id"], "result": handle(req)})
        except NotImplementedError as e:
            send({"jsonrpc": "2.0", "id": req["id"], "error": {"code": -32601, "message": f"Method not found: {e}"}})
        except LookupError as e:
            send({"jsonrpc": "2.0", "id": req["id"], "error": {"code": -32602, "message": str(e)}})
        except Exception as e:
            log("internal error:", repr(e))
            send({"jsonrpc": "2.0", "id": req["id"], "error": {"code": -32603, "message": str(e)}})


if __name__ == "__main__":
    main()

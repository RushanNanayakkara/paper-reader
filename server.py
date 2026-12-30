"""Paper Reader - local text-to-speech server.

Serves the web UI and turns text into speech with Kokoro (runs fully offline once the
voice model is downloaded; the page offers that download on first launch).

Desktop app:  app_main.py (own window; what the packaged app runs)
Headless:     <python> server.py [--no-browser]

Agents can hand documents to the open page through the MCP server (mcp_server.py),
which uses the /api/docs and /api/control endpoints below.
"""
import argparse
import asyncio
import base64
import hashlib
import io
import json
import mimetypes
import os
import re
import ssl
import sys
import threading
import time
import urllib.parse
import urllib.request
import uuid
import webbrowser
from collections import OrderedDict
from pathlib import Path

import soundfile as sf
import uvicorn
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

import updater

# Windows' registry often maps .js/.mjs to text/plain, which browsers refuse for modules.
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/javascript", ".mjs")

APP_ID = "paper-reader"
VERSION = "1.16.1"
HOST, PORT = "127.0.0.1", 8765

FROZEN = getattr(sys, "frozen", False)  # running as a packaged app (PyInstaller)
SRC_DIR = Path(__file__).resolve().parent
RES_DIR = Path(getattr(sys, "_MEIPASS", SRC_DIR))  # bundled read-only resources (static/)


def data_dir() -> Path:
    """Per-user folder for the voice model and app data (survives app updates)."""
    if os.environ.get("PAPER_READER_DATA"):
        base = Path(os.environ["PAPER_READER_DATA"])
    elif sys.platform == "win32":
        base = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local")) / "PaperReader"
    elif sys.platform == "darwin":
        base = Path.home() / "Library" / "Application Support" / "PaperReader"
    else:
        base = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local" / "share")) / "paper-reader"
    base.mkdir(parents=True, exist_ok=True)
    return base


# Running from source with ./models present (setup scripts) -> use it; otherwise the user data folder.
MODEL_DIR = SRC_DIR / "models" if (not FROZEN and (SRC_DIR / "models" / "kokoro-v1.0.onnx").exists()) else data_dir() / "models"
_MODEL_BASE = os.environ.get("PAPER_READER_MODEL_URL",  # override only for testing
                             "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0")
MODEL_FILES = [
    {"name": "kokoro-v1.0.onnx", "size": 325532387,
     "sha256": "7d5df8ecf7d4b1878015a32686053fd0eebe2bc377234608764cc0ef3636a6c5"},
    {"name": "voices-v1.0.bin", "size": 28214398,
     "sha256": "bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d"},
]

# Set by the desktop launcher (app_main.py): how the app is shown, how agents connect, how to quit.
LAUNCH = {"mode": "browser", "mcp_command": None, "on_quit": None, "save_dialog": None}

app = FastAPI(title="Paper Reader", version=VERSION)


# ---------------------------------------------------------------------------
# Voice model: download on first launch, then load in the background.
# ---------------------------------------------------------------------------
class Model:
    def __init__(self):
        self.state = "missing"   # missing | downloading | loading | ready | error
        self.done = 0            # bytes downloaded so far (all files)
        self.total = sum(f["size"] for f in MODEL_FILES)
        self.error = None
        self.kokoro = None
        self.voices: list[str] = []
        self._lock = threading.Lock()       # state changes
        self.synth_lock = threading.Lock()  # one synthesis at a time; the ONNX session is shared

    def files_present(self) -> bool:
        return all((MODEL_DIR / f["name"]).is_file() and (MODEL_DIR / f["name"]).stat().st_size == f["size"]
                   for f in MODEL_FILES)

    def status(self) -> dict:
        return {"state": self.state, "done": self.done, "total": self.total, "error": self.error,
                "folder": str(MODEL_DIR)}

    def start(self):
        """Load if the files are there; otherwise wait for the user to start the download."""
        if self.files_present():
            self._set("loading")
            threading.Thread(target=self._load, daemon=True).start()

    def download(self):
        with self._lock:
            if self.state in ("downloading", "loading", "ready"):
                return
            self.state, self.error = "downloading", None
        threading.Thread(target=self._download, daemon=True).start()

    def _set(self, state, error=None):
        with self._lock:
            self.state, self.error = state, error

    def _download(self):
        try:
            MODEL_DIR.mkdir(parents=True, exist_ok=True)
            ctx = _ssl_context()
            base_done = 0
            for f in MODEL_FILES:
                dest, part = MODEL_DIR / f["name"], MODEL_DIR / (f["name"] + ".part")
                if dest.is_file() and dest.stat().st_size == f["size"]:
                    base_done += f["size"]
                    self.done = base_done
                    continue
                have = part.stat().st_size if part.exists() else 0
                if have > f["size"]:
                    part.unlink()
                    have = 0
                req = urllib.request.Request(f"{_MODEL_BASE}/{f['name']}", headers={"User-Agent": f"paper-reader/{VERSION}"})
                if have:
                    req.add_header("Range", f"bytes={have}-")  # resume an interrupted download
                with urllib.request.urlopen(req, timeout=60, context=ctx) as r:
                    if have and r.status != 206:  # server ignored the range: start over
                        have = 0
                    with open(part, "ab" if have else "wb") as out:
                        while chunk := r.read(1 << 20):
                            out.write(chunk)
                            have += len(chunk)
                            self.done = base_done + have
                if _sha256(part) != f["sha256"]:
                    part.unlink(missing_ok=True)
                    raise RuntimeError(f"{f['name']} failed its checksum check (corrupt or changed download)")
                os.replace(part, dest)
                base_done += f["size"]
            self._set("loading")
            self._load()
        except Exception as e:  # shown on the page, with a retry button
            self._set("error", f"Download failed: {e}")

    def _load(self):
        try:
            from kokoro_onnx import Kokoro  # heavy import; only once the files exist
            k = Kokoro(str(MODEL_DIR / "kokoro-v1.0.onnx"), str(MODEL_DIR / "voices-v1.0.bin"))
            # Only English voices: American (a*) and British (b*).
            self.voices = sorted(v for v in k.get_voices() if v[:2] in ("af", "am", "bf", "bm"))
            self.kokoro = k
            self._set("ready")
        except Exception as e:
            self._set("error", f"Couldn't load the voice model: {e}")


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        while chunk := fh.read(1 << 20):
            h.update(chunk)
    return h.hexdigest()


def _ssl_context():
    try:
        import certifi  # packaged apps can't rely on the OS certificate store being found
        return ssl.create_default_context(cafile=certifi.where())
    except ImportError:
        return ssl.create_default_context()


model = Model()
model.start()


class TTSRequest(BaseModel):
    text: str = Field(min_length=1, max_length=2000)
    voice: str = "af_heart"
    speed: float = Field(1.0, ge=0.5, le=2.0)


# Things that read badly aloud in papers.
_SUBS = [
    (re.compile(r"\bet al\.", re.I), "et al"),
    (re.compile(r"\be\.g\.", re.I), "for example"),
    (re.compile(r"\bi\.e\.", re.I), "that is"),
    (re.compile(r"\bvs\.", re.I), "versus"),
    (re.compile(r"\bFig\.", re.I), "Figure"),
    (re.compile(r"\bEq\.", re.I), "Equation"),
    (re.compile(r"https?://\S+"), "link"),
]


def clean(text: str) -> str:
    for pat, rep in _SUBS:
        text = pat.sub(rep, text)
    return re.sub(r"\s+", " ", text).strip()


@app.get("/api/health")
def health():
    return {"app": APP_ID, "version": VERSION, "pages_open": len(_clients),
            "app_window_open": any(c["app"] for c in _clients.values()), "model": model.state}


@app.get("/api/info")
def info():
    return {"version": VERSION, "mode": LAUNCH["mode"], "mcp_command": LAUNCH["mcp_command"],
            "can_quit": LAUNCH["on_quit"] is not None, "can_save": LAUNCH["save_dialog"] is not None,
            "platform": sys.platform}


# ---------- PDF annotations ----------
# Highlights and notes are saved per PDF in the data folder, keyed by the SHA-256 of the file's bytes,
# so they come back whatever the file is called or wherever it is. The PDF itself is never modified;
# "Save annotated copy" writes a new file (annotations.py).
_KEY = re.compile(r"[0-9a-f]{64}")
_annot_lock = threading.Lock()


def _annot_path(key: str) -> Path:
    if not _KEY.fullmatch(key):
        raise HTTPException(400, "bad document key")
    return data_dir() / "annotations" / f"{key}.json"


@app.get("/api/annotations/{key}")
def annotations_get(key: str):
    path = _annot_path(key)
    if not path.exists():
        return {"items": []}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"items": [], "error": "the saved annotations couldn't be read"}


@app.put("/api/annotations/{key}")
async def annotations_put(key: str, request: Request):
    _local_only(request)
    path = _annot_path(key)
    body = await request.body()
    if len(body) > 20_000_000:
        raise HTTPException(413, "too large")
    try:
        data = json.loads(body)
    except ValueError:
        raise HTTPException(400, "bad JSON")
    if not isinstance(data, dict) or not isinstance(data.get("items"), list):
        raise HTTPException(400, "expected {items: [...]}")
    with _annot_lock:
        path.parent.mkdir(parents=True, exist_ok=True)
        if not data["items"]:
            path.unlink(missing_ok=True)
        else:
            tmp = path.with_suffix(".tmp")
            tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, path)  # never leaves a half-written file
    return {"ok": True}


# ---------- bookmarks ----------
# Where you last stopped reading and the bookmark you set, per document (same SHA-256 keys as annotations;
# Markdown and text documents are keyed by a hash of their text).
def _bm_path(key: str) -> Path:
    if not _KEY.fullmatch(key):
        raise HTTPException(400, "bad document key")
    return data_dir() / "bookmarks" / f"{key}.json"


@app.get("/api/bookmarks/{key}")
def bookmarks_get(key: str):
    path = _bm_path(key)
    try:
        data = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    except (OSError, ValueError):
        data = {}
    return data if isinstance(data, dict) else {}


@app.put("/api/bookmarks/{key}")
async def bookmarks_put(key: str, request: Request):
    _local_only(request)
    path = _bm_path(key)
    body = await request.body()
    if len(body) > 20_000:
        raise HTTPException(413, "too large")
    try:
        data = json.loads(body)
    except ValueError:
        raise HTTPException(400, "bad JSON")
    if not isinstance(data, dict):
        raise HTTPException(400, "expected an object")
    with _annot_lock:
        path.parent.mkdir(parents=True, exist_ok=True)
        if not data:
            path.unlink(missing_ok=True)
        else:
            tmp = path.with_suffix(".tmp")
            tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, path)
    return {"ok": True}


class ExportIn(BaseModel):
    pdf: str                      # base64 of the original PDF
    items: list
    name: str = "document.pdf"
    dialog: bool = False          # ask where to save (desktop app) instead of returning the file


@app.post("/api/export")
def export_annotated(req: ExportIn, request: Request):
    _local_only(request)
    import annotations
    try:
        out = annotations.export_pdf(base64.b64decode(req.pdf), req.items)
    except (annotations.ExportError, ValueError) as e:
        raise HTTPException(422, str(e))
    stem = re.sub(r'[\/:*?"<>|\x00-\x1f]+', "_", re.sub(r"\.pdf$", "", req.name, flags=re.I)).strip() or "document"
    name = f"{stem[:120]} (annotated).pdf"
    if req.dialog and LAUNCH["save_dialog"]:
        target = LAUNCH["save_dialog"](name)
        if not target:
            return {"saved": None}
        Path(target).write_bytes(out)
        return {"saved": str(target)}
    return Response(out, media_type="application/pdf",
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{urllib.parse.quote(name)}"})


# ---------- update check ----------
# Only runs when the page asks (the user can turn automatic checks off). It reads the latest
# published release from GitHub; drafts and pre-releases are ignored by that endpoint.
REPO = "RushanNanayakkara/paper-reader"
RELEASES_PAGE = f"https://github.com/{REPO}/releases/"
_update = {"at": 0.0, "result": None, "release": None}
_update_lock = threading.Lock()


def _ver(s: str):
    m = re.fullmatch(r"v?(\d+)\.(\d+)\.(\d+)", (s or "").strip())
    return tuple(int(x) for x in m.groups()) if m else None


def _check_update(force: bool) -> dict:
    with _update_lock:
        if not force and _update["result"] and time.time() - _update["at"] < 6 * 3600:
            return _update["result"]
        result = {"current": VERSION, "latest": None, "newer": False, "url": None, "error": None}
        try:
            req = urllib.request.Request(f"https://api.github.com/repos/{REPO}/releases/latest",
                                         headers={"User-Agent": f"paper-reader/{VERSION}",
                                                  "Accept": "application/vnd.github+json"})
            with urllib.request.urlopen(req, timeout=15, context=_ssl_context()) as r:
                rel = json.load(r)
            _update["release"] = rel
            latest = _ver(rel.get("tag_name", ""))
            url = rel.get("html_url") or ""
            if latest:
                result["latest"] = ".".join(map(str, latest))
                result["newer"] = latest > _ver(VERSION)
                result["url"] = url if url.startswith(RELEASES_PAGE) else RELEASES_PAGE + "latest"
        except Exception as e:  # offline, rate-limited, no releases yet...
            result["error"] = str(e)[:200]
        result.update(_self_update_info())
        _update.update(at=time.time(), result=result)
        return result


@app.get("/api/update")
def update_check(force: bool = False):
    return _check_update(force)


_updater = None


def _get_updater():
    global _updater
    if _updater is None:
        _updater = updater.Updater(data_dir() / "update")
    return _updater


def _self_update_info() -> dict:
    """Whether this copy can install updates itself, and if not, why (shown under the Download button)."""
    kind, _, reason = updater.detect()
    if kind and not updater.RELEASE_PUBKEY:
        kind, reason = None, "This build has no release key."
    if kind and LAUNCH["on_quit"] is None:
        kind, reason = None, "Paper Reader can only update itself when it runs as the desktop app."
    failed = updater.last_failure(data_dir() / "update") if kind else None
    return {"can_install": bool(kind), "install_note": reason, "last_failure": failed}


@app.post("/api/update/install")
def update_install(request: Request):
    """Download and check the newest release in the background; GET reports progress."""
    _local_only(request, need_json=False)
    res = _check_update(True)
    if not res.get("newer"):
        raise HTTPException(409, "You already have the latest version.")
    if not res.get("can_install"):
        raise HTTPException(409, res.get("install_note") or "This copy can't update itself.")
    return _get_updater().start(_update["release"], res["latest"], _ssl_context(), f"paper-reader/{VERSION}")


@app.get("/api/update/install")
def update_install_status():
    return _get_updater().status()


# The document open when an update restarts the app, so the new version can reopen it.
RESUME_MAX_AGE = 30 * 60


def _resume_dir() -> Path:
    return data_dir() / "resume"


@app.post("/api/resume")
async def resume_save(request: Request, name: str = "Document", format: str = "pdf", pos: int = 0):
    _local_only(request, need_json=False)
    if request.headers.get("content-type", "") != "application/octet-stream":
        raise HTTPException(415, "expected application/octet-stream")
    if format not in ("pdf", "docx", "md", "text"):
        raise HTTPException(400, "unknown format")
    body = await request.body()
    if not body or len(body) > MAX_DOC_BYTES:
        raise HTTPException(413, "document too large")
    d = _resume_dir()
    d.mkdir(parents=True, exist_ok=True)
    (d / "doc.bin").write_bytes(body)
    (d / "meta.json").write_text(json.dumps({"name": name[:300], "format": format, "pos": max(0, pos), "at": time.time()}),
                                 encoding="utf-8")
    return {"ok": True}


def _resume_meta():
    d = _resume_dir()
    try:
        meta = json.loads((d / "meta.json").read_text(encoding="utf-8"))
        if time.time() - meta.get("at", 0) <= RESUME_MAX_AGE and (d / "doc.bin").exists():
            return meta
    except Exception:
        pass
    _resume_clear()
    return None


def _resume_clear():
    for n in ("meta.json", "doc.bin"):
        (_resume_dir() / n).unlink(missing_ok=True)


@app.get("/api/resume")
def resume_get():
    meta = _resume_meta()
    return {**meta, "version": VERSION} if meta else {}


@app.get("/api/resume/content")
def resume_content():
    if not _resume_meta():
        raise HTTPException(404, "nothing to reopen")
    return FileResponse(_resume_dir() / "doc.bin", media_type="application/octet-stream", headers={"Cache-Control": "no-store"})


@app.delete("/api/resume")
def resume_delete(request: Request):
    _local_only(request, need_json=False)
    _resume_clear()
    return {"ok": True}


@app.post("/api/update/restart")
def update_restart(request: Request):
    """Install the downloaded update: start the helper, then quit so it can replace the app."""
    _local_only(request, need_json=False)
    if LAUNCH["on_quit"] is None:
        raise HTTPException(400, "not running as the desktop app")
    try:
        _get_updater().apply(os.getpid())
    except updater.UpdateError as e:
        raise HTTPException(409, str(e))
    threading.Timer(0.5, LAUNCH["on_quit"]).start()
    return {"ok": True}


@app.post("/api/update/open")
def update_open(request: Request):
    """Open the release page in the system browser (an app window may not open links itself)."""
    _local_only(request, need_json=False)
    res = _update["result"] or {}
    url = res.get("url") if (res.get("url") or "").startswith(RELEASES_PAGE) else RELEASES_PAGE + "latest"
    webbrowser.open(url)
    return {"ok": True}


@app.get("/api/model")
def model_status():
    return model.status()


@app.post("/api/model/download")
def model_download(request: Request):
    _local_only(request, need_json=False)
    model.download()
    return model.status()


@app.post("/api/quit")
def quit_app(request: Request):
    _local_only(request, need_json=False)
    if LAUNCH["on_quit"]:
        threading.Timer(0.3, LAUNCH["on_quit"]).start()
        return {"ok": True}
    raise HTTPException(400, "not running as the desktop app")


@app.get("/api/voices")
def voices():
    return {"voices": model.voices, "default": "af_heart", "ready": model.state == "ready"}


@app.post("/api/tts")
def tts(req: TTSRequest):  # plain def: FastAPI runs it in a worker thread
    if model.state != "ready":
        raise HTTPException(503, "voice model not ready")
    if req.voice not in model.voices:
        raise HTTPException(400, f"unknown voice {req.voice}")
    text = clean(req.text)
    if not re.search(r"[A-Za-z0-9]", text):
        text = "."  # nothing speakable; return a short silence
    lang = "en-gb" if req.voice.startswith("b") else "en-us"
    with model.synth_lock:
        samples, sr = model.kokoro.create(text, voice=req.voice, speed=req.speed, lang=lang)
    buf = io.BytesIO()
    sf.write(buf, samples, sr, format="WAV", subtype="PCM_16")
    return Response(buf.getvalue(), media_type="audio/wav")


# ---------------------------------------------------------------------------
# Documents handed over by an agent (via mcp_server.py), pushed to the open page.
# The server never reads files from disk for this: the caller sends the content.
# ---------------------------------------------------------------------------
MAX_DOC_BYTES = 60 * 1024 * 1024
_docs: "OrderedDict[str, dict]" = OrderedDict()  # id -> doc; only the most recent few are kept
# Open pages listening on /api/events: id -> {"q": queue, "active": last time the user used it, "connected": ...}
_clients: dict[str, dict] = {}


DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


class DocIn(BaseModel):
    name: str = Field(min_length=1, max_length=300)
    format: str = Field(pattern="^(pdf|docx|md|text)$")
    text: str | None = None       # md / text
    data_b64: str | None = None   # pdf / docx
    autoplay: bool = False
    start_at: str | None = Field(None, max_length=500)
    go_to: str | None = Field(None, max_length=500)
    go_to_kind: str = Field("auto", pattern="^(auto|section|figure|table|page|text)$")


class ControlIn(BaseModel):
    action: str = Field(pattern="^(play|pause|toggle|next|previous|stop)$")


def _local_only(request: Request, need_json: bool = True):
    """Reject calls made by web pages from other sites (the MCP client sends no Origin).
    Requiring a JSON body also forces a CORS preflight for any cross-site attempt."""
    origin = request.headers.get("origin")
    if origin and origin not in (f"http://{HOST}:{PORT}", f"http://localhost:{PORT}"):
        raise HTTPException(403, "forbidden origin")
    if need_json and "application/json" not in request.headers.get("content-type", ""):
        raise HTTPException(415, "expected application/json")


def _push(msg: dict) -> int:
    """Send to the page the user used most recently (or, if none has been used yet, the newest one).
    Old background tabs reconnect automatically after a restart, so "newest connection" alone
    isn't a good guess. Returns how many pages it was sent to."""
    if not _clients:
        return 0
    target = max(_clients.values(), key=lambda c: (c["active"], c["app"], c["connected"]))
    target["q"].put_nowait(msg)
    return 1


@app.post("/api/docs")
async def add_doc(doc: DocIn, request: Request):
    _local_only(request)
    if doc.format in ("pdf", "docx"):
        if not doc.data_b64:
            raise HTTPException(400, f"{doc.format} needs data_b64")
        content = base64.b64decode(doc.data_b64)
    else:
        if doc.text is None:
            raise HTTPException(400, "md/text needs text")
        content = doc.text.encode("utf-8")
    if len(content) > MAX_DOC_BYTES:
        raise HTTPException(413, "document too large")
    doc_id = uuid.uuid4().hex
    _docs[doc_id] = {"name": doc.name, "format": doc.format, "content": content,
                     "autoplay": doc.autoplay, "start_at": doc.start_at,
                     "go_to": doc.go_to, "go_to_kind": doc.go_to_kind,
                     "received": False, "acked": False, "sentences": 0, "error": None, "found": None}
    while len(_docs) > 10:
        _docs.popitem(last=False)
    sent = _push({"type": "open", "id": doc_id})
    return {"id": doc_id, "url": f"http://{HOST}:{PORT}/?doc={doc_id}", "sent_to_open_page": bool(sent)}


def _get_doc(doc_id: str) -> dict:
    doc = _docs.get(doc_id)
    if not doc:
        raise HTTPException(404, "unknown or expired document")
    return doc


@app.get("/api/docs/{doc_id}/meta")
def doc_meta(doc_id: str):
    d = _get_doc(doc_id)
    return {k: d[k] for k in ("name", "format", "autoplay", "start_at", "go_to", "go_to_kind",
                                 "received", "acked", "sentences", "error", "found")}


@app.get("/api/docs/{doc_id}/content")
def doc_content(doc_id: str):
    d = _get_doc(doc_id)
    media = {"pdf": "application/pdf", "docx": DOCX_MIME, "md": "text/markdown; charset=utf-8", "text": "text/plain; charset=utf-8"}[d["format"]]
    return Response(d["content"], media_type=media, headers={"Cache-Control": "no-store"})


class AckIn(BaseModel):
    stage: str = Field("loaded", pattern="^(received|loaded)$")
    sentences: int = 0
    error: str | None = Field(None, max_length=20000)
    found: str | None = Field(None, max_length=2000)


@app.post("/api/docs/{doc_id}/ack")
def doc_ack(doc_id: str, ack: AckIn):
    """The page reports 'received' as soon as it starts loading, then 'loaded' when it's ready."""
    d = _get_doc(doc_id)
    d["received"] = True
    if ack.stage == "loaded":
        d["acked"], d["sentences"], d["error"], d["found"] = True, ack.sentences, ack.error, ack.found
    return {"ok": True}


# Questions for the open page: go to a place in the document, list its sections and figures, or
# add, list and remove highlights and comments.
_asks: "OrderedDict[str, dict]" = OrderedDict()


class AnnotIn(BaseModel):
    quote: str | None = Field(None, max_length=5000)
    comment: str | None = Field(None, max_length=5000)
    color: str = Field("yellow", pattern="^(yellow|red|green|blue|purple)$")
    page: int | None = Field(None, ge=1)
    occurrence: int | None = Field(None, ge=1)


class AskIn(BaseModel):
    what: str = Field(pattern="^(goto|contents|annotate|annotations|unannotate)$")
    target: str | None = Field(None, max_length=500)
    kind: str = Field("auto", pattern="^(auto|section|figure|table|page|text)$")
    read: bool = False
    items: list[AnnotIn] = Field(default_factory=list, max_length=100)
    ids: list[str] = Field(default_factory=list, max_length=500)
    document: str | None = Field(None, max_length=500)
    by: str | None = Field(None, max_length=200)


class AnswerIn(BaseModel):
    ok: bool
    message: str = Field(max_length=100000)


@app.post("/api/ask")
async def ask(a: AskIn, request: Request):
    _local_only(request)
    rid = uuid.uuid4().hex
    _asks[rid] = {"answer": None}
    while len(_asks) > 20:
        _asks.popitem(last=False)
    sent = _push({"type": "ask", "req": rid, **a.model_dump()})
    return {"req": rid, "sent_to_open_page": bool(sent)}


@app.post("/api/ask/{rid}/answer")
def ask_answer(rid: str, a: AnswerIn, request: Request):
    _local_only(request)
    if rid not in _asks:
        raise HTTPException(404, "unknown or expired request")
    _asks[rid]["answer"] = {"ok": a.ok, "message": a.message}
    return {"ok": True}


@app.get("/api/ask/{rid}")
def ask_get(rid: str):
    if rid not in _asks:
        raise HTTPException(404, "unknown or expired request")
    return _asks[rid]


@app.post("/api/control")
async def control(c: ControlIn, request: Request):
    _local_only(request)
    return {"sent_to_open_page": bool(_push({"type": "control", "action": c.action}))}


@app.post("/api/clients/{client_id}/active")
def client_active(client_id: str, request: Request):
    """The page calls this when the user clicks, types in or switches to it."""
    _local_only(request, need_json=False)
    if client_id in _clients:
        _clients[client_id]["active"] = time.time()
    return {"ok": client_id in _clients}


@app.get("/api/events")
async def events(request: Request, app: int = 0):
    """app=1: the page is the desktop app's own window (opened by app_main.py)."""
    q: asyncio.Queue = asyncio.Queue()
    client_id = uuid.uuid4().hex
    _clients[client_id] = {"q": q, "active": 0.0, "connected": time.time(), "app": bool(app)}

    async def stream():
        try:
            yield "retry: 2000\n\n"
            yield f"data: {json.dumps({'type': 'hello', 'client': client_id})}\n\n"
            while not await request.is_disconnected():
                try:
                    msg = await asyncio.wait_for(q.get(), timeout=10)
                    yield f"data: {json.dumps(msg)}\n\n"
                except asyncio.TimeoutError:
                    yield ": ping\n\n"  # also lets us notice closed tabs
        finally:
            _clients.pop(client_id, None)

    return StreamingResponse(stream(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})


@app.get("/")
def index():
    return FileResponse(RES_DIR / "static" / "index.html", headers={"Cache-Control": "no-cache"})


app.mount("/static", StaticFiles(directory=RES_DIR / "static"), name="static")

if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-browser", action="store_true", help="don't open a browser tab on start")
    args = ap.parse_args()
    url = f"http://{HOST}:{PORT}/"
    print(f"Paper Reader running at {url}  (close this window or press Ctrl+C to stop)")
    if not args.no_browser:
        threading.Timer(1.5, lambda: webbrowser.open(url)).start()
    uvicorn.run(app, host=HOST, port=PORT, log_level="warning", timeout_graceful_shutdown=1)

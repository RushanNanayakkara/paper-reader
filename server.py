"""Paper Reader - local text-to-speech server.

Serves the web UI and turns text into speech with Kokoro (runs fully offline).
Start with run.bat / run.sh, or:  <venv python> server.py [--no-browser]

Agents can hand documents to the open page through the MCP server (mcp_server.py),
which uses the /api/docs and /api/control endpoints below.
"""
import argparse
import asyncio
import base64
import io
import json
import mimetypes
import re
import threading
import time
import uuid
import webbrowser
from collections import OrderedDict
from pathlib import Path

import soundfile as sf
import uvicorn
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from kokoro_onnx import Kokoro
from pydantic import BaseModel, Field

# Windows' registry often maps .js/.mjs to text/plain, which browsers refuse for modules.
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/javascript", ".mjs")

ROOT = Path(__file__).parent
HOST, PORT = "127.0.0.1", 8765
APP_ID = "paper-reader"
VERSION = "0.1.0"

kokoro = Kokoro(str(ROOT / "models" / "kokoro-v1.0.onnx"), str(ROOT / "models" / "voices-v1.0.bin"))
_lock = threading.Lock()  # one synthesis at a time; the ONNX session is shared

# Only English voices: American (a*) and British (b*).
VOICES = sorted(v for v in kokoro.get_voices() if v[:2] in ("af", "am", "bf", "bm"))

app = FastAPI(title="Paper Reader", version=VERSION)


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
    return {"app": APP_ID, "version": VERSION, "pages_open": len(_clients)}


@app.get("/api/voices")
def voices():
    return {"voices": VOICES, "default": "af_heart"}


@app.post("/api/tts")
def tts(req: TTSRequest):  # plain def: FastAPI runs it in a worker thread
    if req.voice not in VOICES:
        raise HTTPException(400, f"unknown voice {req.voice}")
    text = clean(req.text)
    if not re.search(r"[A-Za-z0-9]", text):
        text = "."  # nothing speakable; return a short silence
    lang = "en-gb" if req.voice.startswith("b") else "en-us"
    with _lock:
        samples, sr = kokoro.create(text, voice=req.voice, speed=req.speed, lang=lang)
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


class DocIn(BaseModel):
    name: str = Field(min_length=1, max_length=300)
    format: str = Field(pattern="^(pdf|md|text)$")
    text: str | None = None       # md / text
    data_b64: str | None = None   # pdf
    autoplay: bool = False
    start_at: str | None = Field(None, max_length=500)


class ControlIn(BaseModel):
    action: str = Field(pattern="^(play|pause|toggle|next|previous|stop)$")


def _local_only(request: Request):
    """Reject calls made by web pages from other sites (the MCP client sends no Origin)."""
    origin = request.headers.get("origin")
    if origin and origin not in (f"http://{HOST}:{PORT}", f"http://localhost:{PORT}"):
        raise HTTPException(403, "forbidden origin")
    if "application/json" not in request.headers.get("content-type", ""):
        raise HTTPException(415, "expected application/json")


def _push(msg: dict) -> int:
    """Send to the page the user used most recently (or, if none has been used yet, the newest one).
    Old background tabs reconnect automatically after a restart, so "newest connection" alone
    isn't a good guess. Returns how many pages it was sent to."""
    if not _clients:
        return 0
    target = max(_clients.values(), key=lambda c: (c["active"], c["connected"]))
    target["q"].put_nowait(msg)
    return 1


@app.post("/api/docs")
async def add_doc(doc: DocIn, request: Request):
    _local_only(request)
    if doc.format == "pdf":
        if not doc.data_b64:
            raise HTTPException(400, "pdf needs data_b64")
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
                     "received": False, "acked": False, "sentences": 0, "error": None}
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
    return {k: d[k] for k in ("name", "format", "autoplay", "start_at", "received", "acked", "sentences", "error")}


@app.get("/api/docs/{doc_id}/content")
def doc_content(doc_id: str):
    d = _get_doc(doc_id)
    media = {"pdf": "application/pdf", "md": "text/markdown; charset=utf-8", "text": "text/plain; charset=utf-8"}[d["format"]]
    return Response(d["content"], media_type=media, headers={"Cache-Control": "no-store"})


class AckIn(BaseModel):
    stage: str = Field("loaded", pattern="^(received|loaded)$")
    sentences: int = 0
    error: str | None = None


@app.post("/api/docs/{doc_id}/ack")
def doc_ack(doc_id: str, ack: AckIn):
    """The page reports 'received' as soon as it starts loading, then 'loaded' when it's ready."""
    d = _get_doc(doc_id)
    d["received"] = True
    if ack.stage == "loaded":
        d["acked"], d["sentences"], d["error"] = True, ack.sentences, ack.error
    return {"ok": True}


@app.post("/api/control")
async def control(c: ControlIn, request: Request):
    _local_only(request)
    return {"sent_to_open_page": bool(_push({"type": "control", "action": c.action}))}


@app.post("/api/clients/{client_id}/active")
def client_active(client_id: str, request: Request):
    """The page calls this when the user clicks, types in or switches to it."""
    origin = request.headers.get("origin")
    if origin and origin not in (f"http://{HOST}:{PORT}", f"http://localhost:{PORT}"):
        raise HTTPException(403, "forbidden origin")
    if client_id in _clients:
        _clients[client_id]["active"] = time.time()
    return {"ok": client_id in _clients}


@app.get("/api/events")
async def events(request: Request):
    q: asyncio.Queue = asyncio.Queue()
    client_id = uuid.uuid4().hex
    _clients[client_id] = {"q": q, "active": 0.0, "connected": time.time()}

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
    return FileResponse(ROOT / "static" / "index.html", headers={"Cache-Control": "no-cache"})


app.mount("/static", StaticFiles(directory=ROOT / "static"), name="static")

if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-browser", action="store_true", help="don't open a browser tab on start")
    args = ap.parse_args()
    url = f"http://{HOST}:{PORT}/"
    print(f"Paper Reader running at {url}  (close this window or press Ctrl+C to stop)")
    if not args.no_browser:
        threading.Timer(1.5, lambda: webbrowser.open(url)).start()
    uvicorn.run(app, host=HOST, port=PORT, log_level="warning", timeout_graceful_shutdown=1)

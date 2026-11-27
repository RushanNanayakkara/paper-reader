"""Paper Reader desktop app.

Starts the local server and shows Paper Reader in its own window. Closing the window quits.

  Windows / macOS : system web view (pywebview: Edge WebView2 / WebKit)
  Linux           : a Chrome/Chromium/Edge/Brave "app" window if one is installed
  Fallback        : a tab in the default browser, with a Quit button in the page

If Paper Reader is already running (for example started by an agent), this opens another
window onto it instead of starting a second server.

Options:  --browser      use a browser tab instead of an app window
          --server-only  run the server without any window (used by the build smoke test)
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
import threading
import time
import traceback
import urllib.request
import webbrowser
from pathlib import Path

FROZEN = getattr(sys, "frozen", False)
SRC_DIR = Path(__file__).resolve().parent


def _data_dir() -> Path:
    # Same rules as server.data_dir(), duplicated so errors can be logged before the server imports.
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


LOG_FILE = _data_dir() / "paper-reader.log"
if sys.stdout is None or sys.stderr is None:  # packaged GUI app: no console, so log to a file
    _log = open(LOG_FILE, "a", encoding="utf-8", buffering=1)
    sys.stdout = sys.stdout or _log
    sys.stderr = sys.stderr or _log
for _s in (sys.stdout, sys.stderr):  # consoles may be cp1252 etc.; never crash on phoneme characters
    try:
        _s.reconfigure(errors="backslashreplace")
    except Exception:
        pass
# No dialogs when nobody is there to click them (CI, --self-test, --server-only).
HEADLESS = bool(os.environ.get("CI")) or any(a in sys.argv for a in ("--self-test", "--server-only"))


def log(*args):
    print(time.strftime("%Y-%m-%d %H:%M:%S"), *args, file=sys.stderr, flush=True)


def alert(message: str):
    """Show an error to a user who has no console."""
    log("ALERT:", message)
    if HEADLESS:
        return
    try:
        if sys.platform == "win32":
            import ctypes
            ctypes.windll.user32.MessageBoxW(None, message, "Paper Reader", 0x10)
        elif sys.platform == "darwin":
            subprocess.run(["osascript", "-e", f'display alert "Paper Reader" message {json.dumps(message)} as critical'], timeout=120)
        elif shutil.which("zenity"):
            subprocess.run(["zenity", "--error", "--title=Paper Reader", f"--text={message}"], timeout=120)
    except Exception:
        pass


def probe(url: str):
    """Return the /api/health answer if Paper Reader is listening at url, None if nothing is,
    and False if something else is using the port."""
    try:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(url + "api/health", timeout=1.5) as r:
            data = json.loads(r.read())
            return data if data.get("app") == "paper-reader" else False
    except urllib.error.HTTPError:
        return False
    except Exception:
        return None


def mcp_command() -> list[str]:
    """How an MCP client should start Paper Reader's MCP server."""
    if FROZEN:
        exe = Path(sys.executable).with_name("paper-reader-mcp.exe" if sys.platform == "win32" else "paper-reader-mcp")
        return [str(exe)]
    return [sys.executable, str(SRC_DIR / "mcp_server.py")]


# ---------------------------------------------------------------------------
# Ways of showing the UI. Each returns True if it showed a window and blocked until it closed.
# ---------------------------------------------------------------------------
def show_webview(url: str, data: Path, set_quit) -> bool:
    try:
        import webview
    except Exception as e:
        log("pywebview not available:", repr(e))
        return False
    try:
        win = webview.create_window("Paper Reader", url, width=1240, height=920, min_size=(520, 420), text_select=True)
        set_quit(win.destroy)  # a quit request (e.g. from the page) closes the window, which ends the app

        def save_dialog(name: str):
            kind = getattr(getattr(webview, "FileDialog", None), "SAVE", None) or webview.SAVE_DIALOG
            res = win.create_file_dialog(kind, save_filename=name, file_types=("PDF files (*.pdf)",))
            if not res:
                return None
            path = res if isinstance(res, str) else res[0]
            return path if path.lower().endswith(".pdf") else path + ".pdf"
        import server  # already loaded by main()
        server.LAUNCH["save_dialog"] = save_dialog
        # Keep localStorage (voice, speed, zoom...) between runs.
        webview.start(private_mode=False, storage_path=str(data / "webview"))
        return True
    except Exception:
        log("webview failed:", traceback.format_exc())
        return False


def _chromium() -> str | None:
    names = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge",
             "microsoft-edge-stable", "brave-browser", "msedge", "chrome"]
    for n in names:
        if p := shutil.which(n):
            return p
    candidates = []
    if sys.platform == "win32":
        for base in (os.environ.get("ProgramFiles(x86)"), os.environ.get("ProgramFiles"), os.environ.get("LOCALAPPDATA")):
            if base:
                candidates += [Path(base) / "Microsoft/Edge/Application/msedge.exe", Path(base) / "Google/Chrome/Application/chrome.exe"]
    elif sys.platform == "darwin":
        candidates += [Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
                       Path("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge")]
    return next((str(c) for c in candidates if c.exists()), None)


def show_app_window(url: str, data: Path) -> bool:
    """A Chromium-family browser in --app mode: a plain window without tabs or address bar.
    A separate profile makes it its own process, so we can tell when the window closes."""
    exe = _chromium()
    if not exe:
        return False
    try:
        t0 = time.time()
        p = subprocess.Popen([exe, f"--app={url}", f"--user-data-dir={data / 'window-profile'}",
                              "--no-first-run", "--no-default-browser-check", "--window-size=1240,920"],
                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        p.wait()
        if time.time() - t0 < 3:  # exited at once: it handed off or failed, so we can't track the window
            log("app window exited immediately; falling back to browser tab")
            return False
        return True
    except Exception:
        log("app window failed:", traceback.format_exc())
        return False


def show_browser_tab(url: str, quit_event: threading.Event):
    webbrowser.open(url)
    try:
        while not quit_event.wait(0.5):
            pass
    except KeyboardInterrupt:
        pass


def self_test() -> int:
    """Exercise everything the packaged app needs except the (downloaded) model itself:
    espeak-ng phonemization, onnxruntime, soundfile, the web server and the static files."""
    import io
    import numpy as np
    import onnxruntime
    import soundfile as sf
    from kokoro_onnx.tokenizer import Tokenizer
    import server

    phonemes = Tokenizer().phonemize("Paper Reader self test.", "en-us")
    assert phonemes.strip(), "espeak-ng produced no phonemes"
    assert "CPUExecutionProvider" in onnxruntime.get_available_providers()
    buf = io.BytesIO()
    sf.write(buf, np.zeros(2400, dtype=np.float32), 24000, format="WAV", subtype="PCM_16")
    assert buf.tell() > 44
    for rel in ("static/index.html", "static/app.js", "static/md.js", "static/pdfjs/pdf.min.mjs", "static/pdfjs/pdf.worker.min.mjs"):
        assert (server.RES_DIR / rel).is_file(), f"missing {rel}"
    print(f"self-test OK: version {server.VERSION}, phonemes {phonemes!r}, onnxruntime {onnxruntime.__version__}", flush=True)
    return 0


# ---------------------------------------------------------------------------
def main():
    ap = argparse.ArgumentParser(prog="PaperReader")
    ap.add_argument("--browser", action="store_true", help="open in a browser tab instead of an app window")
    ap.add_argument("--server-only", action="store_true", help="run the server with no window")
    ap.add_argument("--self-test", action="store_true", help="check the bundled speech libraries load, then exit")
    args = ap.parse_args()
    if args.self_test:
        return self_test()

    os.environ.setdefault("PAPER_READER_DATA", str(_data_dir()))
    import server  # noqa: E402  (imported here so the log redirect above is in place first)
    import uvicorn

    url = f"http://{server.HOST}:{server.PORT}/"
    data = server.data_dir()
    found = probe(url)
    if found is False:
        alert(f"Port {server.PORT} is being used by another program, so Paper Reader can't start.\n\n"
              "Close the other program and try again.")
        return 1

    # Set before the server starts, so an early /api/quit can't arrive before there's a handler.
    quit_event = threading.Event()
    server.LAUNCH["mcp_command"] = mcp_command()
    server.LAUNCH["on_quit"] = quit_event.set

    srv = None
    if not found:  # start our own server
        cfg = uvicorn.Config(server.app, host=server.HOST, port=server.PORT, log_level="warning",
                             timeout_graceful_shutdown=1, log_config=None)
        srv = uvicorn.Server(cfg)
        threading.Thread(target=srv.run, daemon=True).start()
        for _ in range(100):
            if probe(url):
                break
            time.sleep(0.1)
        else:
            alert(f"Paper Reader's server didn't start. Details are in:\n{LOG_FILE}")
            return 1
        log(f"server started on {url} (version {server.VERSION})")
    else:
        log("already running; opening another window")

    try:
        if args.server_only:
            server.LAUNCH["mode"] = "headless"
            print(f"Paper Reader server running at {url} (Ctrl+C to stop)", flush=True)
            try:
                while not quit_event.wait(0.5):
                    pass
            except KeyboardInterrupt:
                pass
        else:
            server.LAUNCH["mode"] = "window"
            ui_url = url + "?app=1"  # marks the page as the app's own window (see /api/events)
            shown = False
            if not args.browser:
                if sys.platform in ("win32", "darwin"):
                    shown = show_webview(ui_url, data, lambda fn: server.LAUNCH.__setitem__("on_quit", fn))
                    server.LAUNCH["on_quit"] = quit_event.set
                if not shown:
                    shown = show_app_window(ui_url, data)
            if not shown:
                server.LAUNCH["mode"] = "browser"
                show_browser_tab(ui_url, quit_event)
    finally:
        if srv:
            srv.should_exit = True
            time.sleep(0.3)
    log("quit")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except SystemExit:
        raise
    except Exception:
        log(traceback.format_exc())
        alert(f"Paper Reader hit an unexpected error. Details are in:\n{LOG_FILE}")
        sys.exit(1)

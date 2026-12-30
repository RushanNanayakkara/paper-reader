"""Paper Reader desktop app.

Starts the local server and shows Paper Reader in its own window. Closing the window quits.

  Windows / macOS : system web view (pywebview: Edge WebView2 / WebKit)
  Linux           : a Chrome/Chromium/Edge/Brave "app" window if one is installed
  Fallback        : a tab in the default browser, with a Quit button in the page

If Paper Reader is already running (for example started by an agent), this opens another
window onto it instead of starting a second server.

Usage:    PaperReader [FILE ...]   open these PDF / Markdown / text files ("Open with > Paper Reader")
Options:  --browser      use a browser tab instead of an app window
          --server-only  run the server without any window (used by the build smoke test)

Opening a file while Paper Reader is running shows it in the open window rather than starting a second copy.
On macOS, Finder sends files as an "open documents" event instead of arguments; see mac_open_files().
"""
import argparse
import base64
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
# Opening files ("Open with > Paper Reader"). The file is read here and handed to the page through the
# same /api/docs route agents use, so the server itself never reads files from disk.
# ---------------------------------------------------------------------------
MD_EXT = {".md", ".markdown", ".mdown", ".mkd"}
OLD_WORD_EXT = {".doc", ".odt", ".rtf", ".pages"}
MAX_FILE_BYTES = 60 * 1024 * 1024  # server.MAX_DOC_BYTES


def _post(url: str, path: str, body: dict) -> dict:
    req = urllib.request.Request(url + path, data=json.dumps(body).encode("utf-8"), method="POST",
                                 headers={"Content-Type": "application/json"})
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(req, timeout=120) as r:
        return json.loads(r.read())


def doc_payload(path: str) -> dict:
    """Read a file into an /api/docs request. Raises ValueError with a message for the user."""
    p = Path(path)
    if not p.is_file():
        raise ValueError(f"Paper Reader couldn't find this file:\n{p}")
    if p.stat().st_size > MAX_FILE_BYTES:
        raise ValueError(f"{p.name} is too large for Paper Reader (the limit is {MAX_FILE_BYTES // 2**20} MB).")
    data = p.read_bytes()
    if data[:5] == b"%PDF-":
        return {"name": p.name, "format": "pdf", "data_b64": base64.b64encode(data).decode("ascii")}
    if p.suffix.lower() == ".pdf":
        raise ValueError(f"{p.name} doesn't look like a PDF file.")
    if p.suffix.lower() == ".docx":
        if data[:2] != b"PK":
            raise ValueError(f"{p.name} doesn't look like a Word (.docx) file.")
        return {"name": p.name, "format": "docx", "data_b64": base64.b64encode(data).decode("ascii")}
    if p.suffix.lower() in OLD_WORD_EXT:
        raise ValueError(f"Paper Reader can't read {p.suffix.lower()} files. Save {p.name} as a Word document (.docx) "
                         "or a PDF and open that.")
    if b"\x00" in data[:8192]:
        raise ValueError(f"Paper Reader can't read {p.name}. It opens PDF, Word (.docx), Markdown (.md) and text files.")
    return {"name": p.name, "format": "md" if p.suffix.lower() in MD_EXT else "text",
            "text": data.decode("utf-8-sig", "replace")}


def deliver_files(url: str, paths: list[str], wait: bool = True):
    """Send files to the app's window, first waiting (if asked) for the window to connect."""
    deadline = time.time() + 45
    while wait and time.time() < deadline and not (probe(url) or {}).get("app_window_open"):
        time.sleep(0.3)
    for path in paths:
        try:
            r = _post(url, "api/docs", doc_payload(path))
            log("opened file:", path, r.get("id"), "sent" if r.get("sent_to_open_page") else "NOT sent (no page)")
        except ValueError as e:
            alert(str(e))
        except Exception:
            log("couldn't open file:", path, traceback.format_exc())
            alert(f"Paper Reader couldn't open this file:\n{path}\n\nDetails are in:\n{LOG_FILE}")


def bring_window_forward():
    """Windows: a copy started by "Open with" may bring the running app's window to the front."""
    if sys.platform != "win32":
        return
    try:
        import ctypes
        user32 = ctypes.windll.user32
        hwnd = user32.FindWindowW(None, "Paper Reader")
        if hwnd:
            if user32.IsIconic(hwnd):
                user32.ShowWindow(hwnd, 9)  # SW_RESTORE
            user32.SetForegroundWindow(hwnd)
    except Exception:
        log("bring_window_forward:", traceback.format_exc())


def mac_open_files(url: str):
    """macOS: Finder's "Open With" sends an open-documents event to the app (at launch, or while it's
    running) rather than passing arguments. Teach pywebview's application delegate to accept it."""
    try:
        import objc
        from webview.platforms import cocoa

        def application_openFiles_(self, app, filenames):
            threading.Thread(target=deliver_files, args=(url, [str(f) for f in filenames]), daemon=True).start()
            try:
                app.replyToOpenOrPrint_(0)  # NSApplicationDelegateReplySuccess
            except Exception:
                pass

        objc.classAddMethods(cocoa.BrowserView.AppDelegate, [
            objc.selector(application_openFiles_, selector=b"application:openFiles:", signature=b"v@:@@")])
    except Exception:
        log("couldn't set up Open With on macOS:", traceback.format_exc())


def linux_desktop_entry():
    """Linux: add Paper Reader to the applications menu and to "Open With" for PDFs, Markdown and text
    (a per-user .desktop file; it never makes Paper Reader the default app). Updated if the app moves."""
    if not FROZEN or not sys.platform.startswith("linux"):
        return
    try:
        apps = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local" / "share")) / "applications"
        icon = Path(getattr(sys, "_MEIPASS", SRC_DIR)) / "assets" / "icon.png"
        exe = Path(sys.executable).resolve()
        quoted = '"' + str(exe).replace("\\", "\\\\").replace('"', '\\"') + '"'
        entry = "\n".join([
            "[Desktop Entry]", "Type=Application", "Name=Paper Reader",
            "Comment=Read PDFs and notes aloud with a voice that runs on this computer",
            f"Exec={quoted} %F", f"Icon={icon}", "Terminal=false", "Categories=Office;Viewer;Education;",
            "MimeType=application/pdf;application/vnd.openxmlformats-officedocument.wordprocessingml.document;text/markdown;text/x-markdown;text/plain;", "StartupWMClass=PaperReader", ""])
        target = apps / "paper-reader.desktop"
        if target.exists() and target.read_text(encoding="utf-8") == entry:
            return
        apps.mkdir(parents=True, exist_ok=True)
        target.write_text(entry, encoding="utf-8")
        if shutil.which("update-desktop-database"):
            subprocess.run(["update-desktop-database", str(apps)], timeout=20,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        log("desktop entry written:", target)
    except Exception:
        log("couldn't write the desktop entry:", traceback.format_exc())


def windows_app_id():
    """Windows, run from code: give the process its own taskbar identity, so it isn't grouped under Python
    and doesn't show Python's icon. (The packaged app gets both from PaperReader.exe.)"""
    if FROZEN or sys.platform != "win32":
        return
    try:
        import ctypes
        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("PaperReader.App")
    except Exception:
        log("windows_app_id:", traceback.format_exc())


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
        windows_app_id()
        # Run from code, the window would otherwise show Python's icon (the packaged app has its own).
        icon = None if FROZEN else str(SRC_DIR / "assets" / ("icon.ico" if sys.platform == "win32" else "icon.png"))
        webview.start(private_mode=False, storage_path=str(data / "webview"), icon=icon)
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
    ap.add_argument("files", nargs="*", help="PDF, Word (.docx), Markdown or text files to open")
    args, unknown = ap.parse_known_args()  # tolerate extras such as macOS's old -psn_... argument
    if unknown:
        log("ignoring arguments:", unknown)
    if args.self_test:
        return self_test()
    files = [str(Path(f).expanduser().resolve()) for f in args.files if f and not f.startswith("-psn")]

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
    if found and files and found.get("app_window_open"):
        # Already running with its window open: show the file there instead of opening a second window.
        log("already running; sending", len(files), "file(s) to the open window")
        deliver_files(url, files, wait=False)
        bring_window_forward()
        return 0
    linux_desktop_entry()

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
            if files:
                threading.Thread(target=deliver_files, args=(url, files), daemon=True).start()
            shown = False
            if not args.browser:
                if sys.platform == "darwin":
                    mac_open_files(url)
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

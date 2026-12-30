"""Self-update: download the new release for this computer, check its signature, install it, restart.

Only a release whose SHA256SUMS.txt is signed with the release key (see tools/release_sign.py) is
installed, and only after the user clicks "Update and restart". The file list names the version, so an
old signed release can't be passed off as a new one, and each download must match its listed checksum.

How it installs, by kind of install:
  win-setup     installed with the Windows installer: run the new installer silently, then start the app
  win-portable  Windows portable folder: unpack the new folder beside it, swap the two, start the app
  mac           Paper Reader.app: the same swap for the app bundle
  linux         Linux folder: the same swap
The swap and the restart happen in a small helper script that waits for the app to quit first.
"""
import base64
import hashlib
import os
import platform
import re
import shutil
import subprocess
import sys
import tarfile
import threading
import time
import urllib.request
import zipfile
from pathlib import Path

import ed25519

REPO = "RushanNanayakkara/paper-reader"
DOWNLOAD_PREFIX = f"https://github.com/{REPO}/releases/download/"
# The release key's public half (base64). Written by `tools/release_sign.py keygen`; empty = self-update off.
RELEASE_PUBKEY = "lj4ApV7kj28y29r+hAVLRSFgC2Tcd129XBlQrNVFqW4="

SUMS, SIG = "SHA256SUMS.txt", "SHA256SUMS.txt.sig"
SUMS_HEADER = "paper-reader release checksums v1"
KINDS = ("win-setup", "win-portable", "mac", "linux")
_ASSET = {"win-setup": "windows-x64-setup.exe", "win-portable": "windows-x64-portable.zip",
          "mac": "macos-arm64.zip", "linux": "linux-x64.tar.gz"}
_TOP = {"win-portable": "PaperReader", "mac": "Paper Reader.app", "linux": "PaperReader"}  # folder inside the archive


class UpdateError(Exception):
    pass


def asset_name(kind: str, version: str) -> str:
    return f"PaperReader-{version}-{_ASSET[kind]}"


def parse_sums(sums: bytes, sig: bytes, version: str) -> dict:
    """Check the signature and the version line; return {file name: sha256}."""
    if not RELEASE_PUBKEY:
        raise UpdateError("This build has no release key, so it can't check updates.")
    try:
        signature = base64.b64decode(sig.strip(), validate=True)
    except Exception:
        raise UpdateError("The release's signature file is damaged.") from None
    if not ed25519.verify(base64.b64decode(RELEASE_PUBKEY), sums, signature):
        raise UpdateError("The release's signature doesn't match the Paper Reader release key.")
    lines = sums.decode("utf-8").splitlines()
    if len(lines) < 3 or lines[0] != SUMS_HEADER or lines[1] != f"version {version}":
        raise UpdateError("The signed file list is for a different version.")
    out = {}
    for ln in lines[2:]:
        h, _, name = ln.partition("  ")
        if len(h) != 64 or not name:
            raise UpdateError("The signed file list is damaged.")
        out[name] = h.lower()
    return out


def detect():
    """(kind, folder or bundle to replace, None) or (None, None, reason it can't update itself)."""
    if not getattr(sys, "frozen", False):
        return None, None, "Paper Reader is running from its source code. Update it with git instead."
    exe = Path(sys.executable).resolve()
    if sys.platform == "win32":
        if (exe.parent / "unins000.exe").exists():
            return "win-setup", exe.parent, None
        kind, target = "win-portable", exe.parent
    elif sys.platform == "darwin":
        if platform.machine() != "arm64":
            return None, None, "Updates are built for Apple silicon Macs only."
        target = exe.parents[2]
        if target.suffix != ".app":
            return None, None, "Paper Reader isn't running from its app bundle."
        kind = "mac"
    elif sys.platform.startswith("linux") and platform.machine() in ("x86_64", "AMD64"):
        kind, target = "linux", exe.parent
    else:
        return None, None, "There are no update builds for this kind of computer."
    if not (os.access(target.parent, os.W_OK) and os.access(target, os.W_OK)):
        return None, None, f"Paper Reader can't write to {target.parent}, so it can't replace itself there."
    return kind, target, None


def _clean_env():
    """Environment for programs the helper starts: without the frozen app's own settings, so a new
    version of Paper Reader starts cleanly."""
    env = {k: v for k, v in os.environ.items() if not k.startswith(("_PYI_", "_MEI", "PYINSTALLER_"))}
    env["PYINSTALLER_RESET_ENVIRONMENT"] = "1"
    if sys.platform.startswith("linux"):
        orig = env.pop("LD_LIBRARY_PATH_ORIG", None)
        if orig is not None:
            env["LD_LIBRARY_PATH"] = orig
        else:
            env.pop("LD_LIBRARY_PATH", None)
    return env


class Updater:
    def __init__(self, work_dir: Path):
        self.work = work_dir
        self.lock = threading.Lock()
        self.state = {"stage": "idle", "version": None, "done": 0, "total": 0, "error": None}
        self.ready = None  # {"kind", "target", "file" | "staged"} once downloaded and checked

    def status(self) -> dict:
        return dict(self.state)

    def _set(self, **kw):
        self.state.update(kw)

    def start(self, release: dict, version: str, ssl_context, user_agent: str) -> dict:
        """Download and check the release in the background."""
        with self.lock:
            if self.state["stage"] in ("downloading", "verifying", "installing"):
                return self.status()
            if self.state["stage"] == "ready" and self.state["version"] == version:
                return self.status()
            self.ready = None
            self._set(stage="downloading", version=version, done=0, total=0, error=None)
        threading.Thread(target=self._run, args=(release, version, ssl_context, user_agent), daemon=True).start()
        return self.status()

    def _fetch(self, url, dest: Path, ctx, ua, progress=False):
        if not url.startswith(DOWNLOAD_PREFIX):
            raise UpdateError("The release points to a download outside Paper Reader's GitHub releases.")
        req = urllib.request.Request(url, headers={"User-Agent": ua})
        h = hashlib.sha256()
        with urllib.request.urlopen(req, timeout=60, context=ctx) as r, open(dest, "wb") as f:
            if progress:
                self._set(total=int(r.headers.get("Content-Length") or 0), done=0)
            while chunk := r.read(1 << 16):
                f.write(chunk)
                h.update(chunk)
                if progress:
                    self.state["done"] += len(chunk)
        return h.hexdigest()

    def _run(self, release, version, ctx, ua):
        try:
            kind, target, reason = detect()
            if not kind:
                raise UpdateError(reason)
            assets = {a.get("name"): a.get("browser_download_url", "") for a in release.get("assets", [])}
            tag_prefix = f"{DOWNLOAD_PREFIX}v{version}/"
            name = asset_name(kind, version)
            for n in (SUMS, SIG, name):
                if n not in assets:
                    raise UpdateError("This release isn't signed, so it can't be installed automatically."
                                      if n != name else f"This release has no {_ASSET[kind]} build.")
                if not assets[n].startswith(tag_prefix):
                    raise UpdateError("The release points to a download outside Paper Reader's GitHub releases.")
            if self.work.exists():
                shutil.rmtree(self.work, ignore_errors=True)
            self.work.mkdir(parents=True, exist_ok=True)
            self._fetch(assets[SUMS], self.work / SUMS, ctx, ua)
            self._fetch(assets[SIG], self.work / SIG, ctx, ua)
            sums = parse_sums((self.work / SUMS).read_bytes(), (self.work / SIG).read_bytes(), version)
            if name not in sums:
                raise UpdateError(f"The signed file list doesn't include {name}.")

            got = self._fetch(assets[name], self.work / name, ctx, ua, progress=True)
            self._set(stage="verifying")
            if got != sums[name]:
                raise UpdateError("The download doesn't match the signed checksum. Try again later.")

            ready = {"kind": kind, "target": str(target), "version": version}
            if kind == "win-setup":
                ready["file"] = str(self.work / name)
            else:
                # Unpack beside the app, so the swap is a rename on the same drive.
                staged = target.parent / f".paper-reader-update-{version}"
                shutil.rmtree(staged, ignore_errors=True)
                staged.mkdir()
                self._unpack(kind, self.work / name, staged)
                top = staged / _TOP[kind]
                if not top.is_dir():
                    raise UpdateError("The update archive isn't laid out as expected.")
                ready["staged"] = str(top)
                (self.work / name).unlink(missing_ok=True)
            self.ready = ready
            self._set(stage="ready")
        except UpdateError as e:
            self._set(stage="error", error=str(e))
        except Exception as e:  # network errors, disk full...
            self._set(stage="error", error=f"The update failed: {str(e)[:200]}")

    @staticmethod
    def _unpack(kind, archive: Path, dest: Path):
        if kind == "mac":  # ditto keeps the bundle's links, permissions and code signature
            subprocess.run(["ditto", "-x", "-k", str(archive), str(dest)], check=True)
        elif kind == "linux":
            with tarfile.open(archive) as t:
                t.extractall(dest, filter="tar")  # refuses paths outside dest; keeps permissions
        else:
            with zipfile.ZipFile(archive) as z:
                root = dest.resolve()
                for m in z.namelist():
                    if not (root / m).resolve().is_relative_to(root):
                        raise UpdateError("The update archive contains unsafe paths.")
                z.extractall(dest)

    def apply(self, pid: int):
        """Start the helper that waits for this app to quit, installs the update and starts it again.
        The caller then quits the app."""
        r = self.ready
        if not r or self.state["stage"] != "ready":
            raise UpdateError("No update is ready to install.")
        self._set(stage="installing")
        log = self.work / "update.log"
        if r["kind"].startswith("win"):
            script = self.work / "apply-update.ps1"
            script.write_text(_win_script(r, pid, log), encoding="utf-8-sig")
            # PowerShell needs a console, so a hidden one (CREATE_NO_WINDOW) rather than none (DETACHED_PROCESS).
            # Breaking away from a job lets the helper outlive the app if whatever started the app closes its
            # children; not every job allows that, so fall back without it.
            cmd = ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                   "-WindowStyle", "Hidden", "-File", str(script)]
            flags = subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW
            for extra in (subprocess.CREATE_BREAKAWAY_FROM_JOB, 0):
                try:
                    subprocess.Popen(cmd, creationflags=flags | extra, close_fds=True, env=_clean_env(),
                                     cwd=str(self.work), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                     stderr=subprocess.DEVNULL)
                    break
                except OSError:
                    if not extra:
                        raise
        else:
            script = self.work / "apply-update.sh"
            script.write_text(_sh_script(r, pid, log), encoding="utf-8")
            os.chmod(script, 0o755)
            subprocess.Popen(["/bin/sh", str(script)], start_new_session=True, close_fds=True, env=_clean_env(),
                             cwd=str(self.work), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL)


def last_failure(work: Path) -> str | None:
    """What went wrong the last time an update was applied, from the helper's log; None if it went fine."""
    try:
        text = (work / "update.log").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    for line in reversed(text.splitlines()):
        if "installer exit code" in line:
            code = line.rsplit(" ", 1)[-1].strip()
            return None if code == "0" else f"the installer stopped with code {code}"
        for bad in ("installer failed", "swap failed", "stayed locked", "update skipped"):
            if bad in line:
                return re.sub(r"^[\d-]+ [\d:]+Z? ", "", line).strip()
        if "swapped in the new version" in line:
            return None
    return None


def _ps(s: str) -> str:
    return "'" + str(s).replace("'", "''") + "'"


def _win_script(r, pid, log) -> str:
    head = f"""$ErrorActionPreference = 'Stop'
$log = {_ps(log)}
function Note($m) {{ Add-Content -Path $log -Value ("{{0:u}} {{1}}" -f (Get-Date), $m) }}
Note 'waiting for Paper Reader to quit'
try {{ Wait-Process -Id {pid} -Timeout 120 -ErrorAction SilentlyContinue }} catch {{}}
Start-Sleep -Milliseconds 500
"""
    target = r["target"]
    exe = str(Path(target) / "PaperReader.exe")
    # An AI agent connected to Paper Reader runs paper-reader-mcp.exe from the app folder, and Windows won't
    # replace a running program, so stop those copies first (the agent's client starts it again when needed).
    head += f"""$dir = {_ps(str(Path(target)) + chr(92))}
$mcp = @(Get-Process -Name 'paper-reader-mcp' -ErrorAction SilentlyContinue | Where-Object {{ $_.Path -and $_.Path.StartsWith($dir, [StringComparison]::OrdinalIgnoreCase) }})
if ($mcp.Count) {{ $mcp | Stop-Process -Force -ErrorAction SilentlyContinue; Note ("stopped " + $mcp.Count + " agent connection(s)"); Start-Sleep -Milliseconds 500 }}
"""
    if r["kind"] == "win-setup":
        return head + f"""try {{
  $p = Start-Process -FilePath {_ps(r["file"])} -ArgumentList '/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/CLOSEAPPLICATIONS' -Wait -PassThru
  Note ("installer exit code " + $p.ExitCode)
}} catch {{ Note ("installer failed: " + $_) }}
Start-Process -FilePath {_ps(exe)}
Note 'started Paper Reader'
"""
    old = target + ".old-update"
    return head + f"""$target = {_ps(target)}; $old = {_ps(old)}; $new = {_ps(r["staged"])}
if (Test-Path $old) {{ Remove-Item $old -Recurse -Force -ErrorAction SilentlyContinue }}
$moved = $false
for ($i = 0; $i -lt 40 -and -not $moved; $i++) {{
  try {{ Rename-Item -Path $target -NewName (Split-Path $old -Leaf); $moved = $true }} catch {{ Start-Sleep -Milliseconds 500 }}
}}
if ($moved) {{
  try {{
    Move-Item -Path $new -Destination $target
    Note 'swapped in the new version'
  }} catch {{
    Note ("swap failed, restoring: " + $_)
    Rename-Item -Path $old -NewName (Split-Path $target -Leaf)
  }}
}} else {{ Note 'the app folder stayed locked; update skipped' }}
Start-Process -FilePath {_ps(exe)}
Note 'started Paper Reader'
if (Test-Path $target) {{ Remove-Item $old -Recurse -Force -ErrorAction SilentlyContinue }}
Remove-Item (Split-Path $new -Parent) -Recurse -Force -ErrorAction SilentlyContinue
"""


def _sh(s: str) -> str:
    return "'" + str(s).replace("'", "'\\''") + "'"


def _sh_script(r, pid, log) -> str:
    target = r["target"]
    start = f"open {_sh(target)}" if r["kind"] == "mac" else f"nohup {_sh(str(Path(target) / 'PaperReader'))} >/dev/null 2>&1 &"
    return f"""#!/bin/sh
LOG={_sh(log)}; TARGET={_sh(target)}; OLD={_sh(target + '.old-update')}; NEW={_sh(r['staged'])}
note() {{ echo "$(date -u '+%Y-%m-%d %H:%M:%S') $1" >> "$LOG"; }}
note 'waiting for Paper Reader to quit'
i=0
while kill -0 {pid} 2>/dev/null && [ $i -lt 400 ]; do sleep 0.3; i=$((i+1)); done
rm -rf "$OLD"
if mv "$TARGET" "$OLD"; then
  if mv "$NEW" "$TARGET"; then note 'swapped in the new version'; rm -rf "$OLD"
  else note 'swap failed, restoring'; mv "$OLD" "$TARGET"; fi
else note 'could not move the old version; update skipped'; fi
rm -rf "$(dirname "$NEW")"
{start}
note 'started Paper Reader'
"""

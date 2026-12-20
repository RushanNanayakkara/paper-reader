"""Sign Paper Reader releases, so the app only installs updates that came from you.

The app updates itself only from a release whose file list (SHA256SUMS.txt) carries a valid signature
from the release key. The private key stays on your computer, never on GitHub, so someone who takes over
the GitHub account or the build can't push an update the app will install.

    python tools/release_sign.py keygen          make the key (once); asks for a passphrase
    python tools/release_sign.py sign v1.11.0    sign a release's files and upload the signature
    python tools/release_sign.py verify v1.11.0  check a release's signature the way the app does

Release order: push the tag, wait for the builds, run `sign`, then publish the release.
Back up the key file (and remember the passphrase): without it, later releases can't update existing installs.
"""
import argparse
import base64
import getpass
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import ed25519  # noqa: E402
import updater  # noqa: E402

KEY_FILE = Path(os.environ.get("PAPER_READER_RELEASE_KEY") or Path.home() / ".paper-reader-release" / "release-key.json")
SCRYPT = {"n": 2**15, "r": 8, "p": 1}


def _kdf(passphrase: str, salt: bytes, n: int, r: int, p: int) -> bytes:
    return hashlib.scrypt(passphrase.encode("utf-8"), salt=salt, n=n, r=r, p=p, maxmem=128 * 1024 * 1024, dklen=32)


def keygen(args):
    if KEY_FILE.exists() and not args.force:
        sys.exit(f"A key already exists at {KEY_FILE}. Use --force to replace it "
                 "(installs that trust the old key will then stop updating themselves).")
    seed = os.urandom(32)
    pub = ed25519.public_key(seed)
    entry = {"version": 1, "public_key": base64.b64encode(pub).decode()}
    if args.no_passphrase:
        entry.update(kdf="none", seed=base64.b64encode(seed).decode())
    else:
        while True:
            pw = getpass.getpass("New passphrase for the release key: ")
            if len(pw) < 8:
                print("Use at least 8 characters.")
                continue
            if getpass.getpass("Type it again: ") == pw:
                break
            print("They didn't match. Try again.")
        salt = os.urandom(16)
        mask = _kdf(pw, salt, **SCRYPT)
        entry.update(kdf="scrypt", salt=base64.b64encode(salt).decode(), **SCRYPT,
                     seed_enc=base64.b64encode(bytes(a ^ b for a, b in zip(seed, mask))).decode())
    KEY_FILE.parent.mkdir(parents=True, exist_ok=True)
    KEY_FILE.write_text(json.dumps(entry, indent=2), encoding="utf-8")
    if os.name != "nt":
        os.chmod(KEY_FILE, 0o600)

    # Build the public key into the app.
    src = ROOT / "updater.py"
    text = src.read_text(encoding="utf-8")
    start = text.index('RELEASE_PUBKEY = "')
    end = text.index('"', start + len('RELEASE_PUBKEY = "'))
    src.write_text(text[:start] + f'RELEASE_PUBKEY = "{entry["public_key"]}' + text[end:], encoding="utf-8")
    print(f"Key saved to {KEY_FILE}")
    print(f"Public key {entry['public_key']} written into updater.py. Commit it with the next release.")
    print("Back up the key file somewhere safe, off this computer.")


def load_secret() -> bytes:
    if not KEY_FILE.exists():
        sys.exit(f"No release key at {KEY_FILE}. Run: python tools/release_sign.py keygen")
    entry = json.loads(KEY_FILE.read_text(encoding="utf-8"))
    pub = base64.b64decode(entry["public_key"])
    if entry["kdf"] == "none":
        seed = base64.b64decode(entry["seed"])
    else:
        enc, salt = base64.b64decode(entry["seed_enc"]), base64.b64decode(entry["salt"])
        for _ in range(3):
            mask = _kdf(getpass.getpass("Release key passphrase: "), salt, entry["n"], entry["r"], entry["p"])
            seed = bytes(a ^ b for a, b in zip(enc, mask))
            if ed25519.public_key(seed) == pub:
                break
            print("Wrong passphrase.")
        else:
            sys.exit("Giving up.")
    if base64.b64encode(pub).decode() != updater.RELEASE_PUBKEY:
        sys.exit("This key doesn't match the public key in updater.py, so installed apps wouldn't accept its signatures.")
    return seed


def gh(*args, capture=True, tries=4):
    """Run gh; network hiccups (timeouts, resets) are retried so one doesn't cost a passphrase entry."""
    for attempt in range(1, tries + 1):
        r = subprocess.run(["gh", *args, "-R", updater.REPO], capture_output=capture, text=True)
        if not r.returncode:
            return r.stdout
        if attempt < tries:
            print(f"  that failed ({(r.stderr or '').strip().splitlines()[-1][:120] if r.stderr else 'error'}); trying again…")
            time.sleep(5 * attempt)
    sys.exit(f"gh {' '.join(args)} failed:\n{r.stderr}")


def sign(args):
    tag = args.tag if args.tag.startswith("v") else "v" + args.tag
    version = tag[1:]
    secret = load_secret()
    names = [a["name"] for a in json.loads(gh("release", "view", tag, "--json", "assets"))["assets"]]
    wanted = sorted(updater.asset_name(kind, version) for kind in updater.KINDS)
    missing = [n for n in wanted if n not in names]
    if missing:
        sys.exit(f"{tag} is missing {', '.join(missing)}. Wait for the builds to finish.")
    with tempfile.TemporaryDirectory() as tmp:
        for n in wanted:
            print(f"Downloading {n}…")
            gh("release", "download", tag, "-p", n, "-D", tmp, "--clobber")
        lines = [updater.SUMS_HEADER, f"version {version}"]
        for n in wanted:
            h = hashlib.sha256((Path(tmp) / n).read_bytes()).hexdigest()
            lines.append(f"{h}  {n}")
        sums = ("\n".join(lines) + "\n").encode("utf-8")
        sig = base64.b64encode(ed25519.sign(secret, sums)) + b"\n"
        assert updater.parse_sums(sums, sig, version)  # the app's own check
        (Path(tmp) / updater.SUMS).write_bytes(sums)
        (Path(tmp) / updater.SIG).write_bytes(sig)
        gh("release", "upload", tag, str(Path(tmp) / updater.SUMS), str(Path(tmp) / updater.SIG), "--clobber")
    print(f"Signed {tag}: {len(wanted)} files. You can publish the release now.")


def verify(args):
    tag = args.tag if args.tag.startswith("v") else "v" + args.tag
    with tempfile.TemporaryDirectory() as tmp:
        gh("release", "download", tag, "-p", updater.SUMS, "-p", updater.SIG, "-D", tmp, "--clobber")
        sums = updater.parse_sums((Path(tmp) / updater.SUMS).read_bytes(), (Path(tmp) / updater.SIG).read_bytes(), tag[1:])
    for name, h in sums.items():
        print(f"{h}  {name}")
    print(f"The signature on {tag} is valid.")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    k = sub.add_parser("keygen", help="make the release key (once)")
    k.add_argument("--no-passphrase", action="store_true", help="store the key unencrypted (not recommended)")
    k.add_argument("--force", action="store_true", help="replace an existing key")
    s = sub.add_parser("sign", help="sign a release and upload the signature")
    s.add_argument("tag")
    v = sub.add_parser("verify", help="check a release's signature")
    v.add_argument("tag")
    args = ap.parse_args()
    {"keygen": keygen, "sign": sign, "verify": verify}[args.cmd](args)


if __name__ == "__main__":
    main()

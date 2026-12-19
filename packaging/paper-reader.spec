# PyInstaller spec: builds the desktop app plus the MCP server into one folder.
#   pyinstaller --noconfirm packaging/paper-reader.spec
# Output: dist/PaperReader/            (Windows, Linux)
#         dist/Paper Reader.app        (macOS; both programs inside Contents/MacOS)
import sys
from pathlib import Path
from PyInstaller.utils.hooks import collect_all, collect_submodules

ROOT = Path(SPECPATH).parent
ICON = ROOT / "assets" / ("icon.ico" if sys.platform == "win32" else "icon.icns" if sys.platform == "darwin" else "icon.png")
VERSION = next(l.split('"')[1] for l in (ROOT / "server.py").read_text().splitlines() if l.startswith("VERSION = "))

datas = [(str(ROOT / "static"), "static"),
         (str(ROOT / "LICENSE"), "."), (str(ROOT / "THIRD_PARTY_NOTICES.md"), "."),
         (str(ROOT / "assets" / "icon.png"), "assets")]  # used for the Linux desktop entry
binaries = []
hiddenimports = collect_submodules("uvicorn") + ["server", "annotations"]
# The speech stack loads data files and native libraries at runtime (espeak-ng, onnxruntime...).
for pkg in ("kokoro_onnx", "espeakng_loader", "phonemizer", "onnxruntime", "soundfile", "certifi"):
    d, b, h = collect_all(pkg)
    datas += d; binaries += b; hiddenimports += h
if sys.platform != "linux":
    try:
        d, b, h = collect_all("webview")
        datas += d; binaries += b; hiddenimports += h
    except Exception:
        pass

app_a = Analysis([str(ROOT / "app_main.py")], pathex=[str(ROOT)], datas=datas, binaries=binaries,
                 hiddenimports=hiddenimports, excludes=["tkinter", "matplotlib", "IPython", "pytest"])
mcp_a = Analysis([str(ROOT / "mcp_server.py")], pathex=[str(ROOT)], excludes=["tkinter"])

app_exe = EXE(PYZ(app_a.pure), app_a.scripts, [], exclude_binaries=True, name="PaperReader",
              console=False, icon=str(ICON) if ICON.exists() else None)
mcp_exe = EXE(PYZ(mcp_a.pure), mcp_a.scripts, [], exclude_binaries=True, name="paper-reader-mcp",
              console=True)  # MCP talks over stdin/stdout

coll = COLLECT(app_exe, app_a.binaries, app_a.datas, mcp_exe, mcp_a.binaries, mcp_a.datas, name="PaperReader")

if sys.platform == "darwin":
    app = BUNDLE(coll, name="Paper Reader.app", icon=str(ICON) if ICON.exists() else None,
                 bundle_identifier="io.github.rushannanayakkara.paperreader", version=VERSION,
                 info_plist={
                     "CFBundleShortVersionString": VERSION, "NSHighResolutionCapable": True,
                     "LSApplicationCategoryType": "public.app-category.productivity",
                     # "Open With > Paper Reader" for PDFs, Word, Markdown and text. "Alternate" never makes it the default.
                     "CFBundleDocumentTypes": [
                         {"CFBundleTypeName": "PDF document", "CFBundleTypeRole": "Viewer", "LSHandlerRank": "Alternate",
                          "LSItemContentTypes": ["com.adobe.pdf"]},
                         {"CFBundleTypeName": "Markdown document", "CFBundleTypeRole": "Viewer", "LSHandlerRank": "Alternate",
                          "LSItemContentTypes": ["net.daringfireball.markdown"]},
                         {"CFBundleTypeName": "Word document", "CFBundleTypeRole": "Viewer", "LSHandlerRank": "Alternate",
                          "LSItemContentTypes": ["org.openxmlformats.wordprocessingml.document"]},
                         {"CFBundleTypeName": "Text document", "CFBundleTypeRole": "Viewer", "LSHandlerRank": "Alternate",
                          "LSItemContentTypes": ["public.plain-text"]},
                     ],
                     # macOS doesn't always know .md files; declare the usual Markdown type in case it doesn't.
                     "UTImportedTypeDeclarations": [
                         {"UTTypeIdentifier": "net.daringfireball.markdown", "UTTypeDescription": "Markdown document",
                          "UTTypeConformsTo": ["public.plain-text"],
                          "UTTypeTagSpecification": {"public.filename-extension": ["md", "markdown", "mdown"],
                                                     "public.mime-type": ["text/markdown"]}},
                     ],
                 })

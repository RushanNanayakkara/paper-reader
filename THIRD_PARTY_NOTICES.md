# Third-party notices

Paper Reader's own source code is licensed under the MIT License (see `LICENSE`).

The prebuilt Paper Reader apps (Windows installer / portable zip, macOS app, Linux archive) bundle
the components below, which keep their own licences. Because the apps include components licensed
under the **GNU General Public License v3**, the apps as distributed are subject to the GPL-3.0:
you may redistribute and modify them under its terms. The complete source code of Paper Reader is at
https://github.com/RushanNanayakkara/paper-reader, and the source of each bundled component is at the
link given below, for the version listed.

## GPL-3.0 components

| Component | Version | Licence | Source |
|---|---|---|---|
| eSpeak NG (bundled via espeakng-loader) | as shipped in espeakng-loader 0.2.4 | GPL-3.0-or-later | https://github.com/espeak-ng/espeak-ng |
| espeakng-loader | 0.2.4 | MIT (packaging); bundles eSpeak NG (GPL-3.0) | https://github.com/thewh1teagle/espeakng-loader |
| phonemizer | 3.6.0 | GPL-3.0-or-later | https://github.com/bootphon/phonemizer |

The full text of the GPL-3.0 is at https://www.gnu.org/licenses/gpl-3.0.txt.

## Other components

| Component | Version | Licence | Source |
|---|---|---|---|
| kokoro-onnx | 0.6.1 | MIT | https://github.com/thewh1teagle/kokoro-onnx |
| ONNX Runtime | 1.32.0 | MIT | https://github.com/microsoft/onnxruntime |
| NumPy | 2.5.5 | BSD-3-Clause (and others, see its LICENSE.txt) | https://github.com/numpy/numpy |
| FastAPI | 0.165.0 | MIT | https://github.com/fastapi/fastapi |
| Starlette | 1.10.0 | BSD-3-Clause | https://github.com/encode/starlette |
| Pydantic / pydantic-core | 2.14.4 / 2.50.5 | MIT | https://github.com/pydantic/pydantic |
| Uvicorn | 0.54.0 | BSD-3-Clause | https://github.com/encode/uvicorn |
| python-soundfile (+ libsndfile) | 0.14.0 | BSD-3-Clause (libsndfile: LGPL-2.1) | https://github.com/bastibe/python-soundfile |
| certifi | 2026.11.20 | MPL-2.0 | https://github.com/certifi/python-certifi |
| pypdf | 7.1.0 | BSD-3-Clause | https://github.com/py-pdf/pypdf |
| pywebview (Windows, macOS) | 6.2.1 | BSD-3-Clause | https://github.com/r0x0r/pywebview |
| pythonnet, clr-loader (Windows) | 3.2.1 / 0.3.1 | MIT | https://github.com/pythonnet/pythonnet |
| bottle, proxy_tools (Windows, via pywebview) | 0.13.4 / 0.1.0 | MIT | https://github.com/bottlepy/bottle |
| PDF.js | 4.10.38 | Apache-2.0 | https://github.com/mozilla/pdf.js |
| mammoth (Word reader; `static/mammoth/`, licence alongside) | 1.13.1 | BSD-2-Clause | https://github.com/mwilliamson/mammoth.js |
| JSZip, underscore, @xmldom/xmldom, base64-js, xmlbuilder (inside mammoth's browser build) | — | MIT (JSZip: MIT or GPL-3.0, used under MIT) | https://github.com/Stuk/jszip and others |
| lop, dingbat-to-unicode (inside mammoth's browser build) | — | BSD-2-Clause | https://github.com/mwilliamson |
| Python | 3.12 | PSF License | https://www.python.org |

Not bundled, downloaded by the app on first launch at the user's request:

| Component | Licence | Source |
|---|---|---|
| Kokoro-82M voice model (ONNX export) | Apache-2.0 | https://huggingface.co/hexgrad/Kokoro-82M, https://github.com/thewh1teagle/kokoro-onnx/releases |

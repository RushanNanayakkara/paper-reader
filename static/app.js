import * as pdfjsLib from "/static/pdfjs/pdf.min.mjs?v=3";
import { renderMarkdown, renderPlainText } from "/static/md.js?v=11";
pdfjsLib.GlobalWorkerOptions.workerSrc = "/static/pdfjs/pdf.worker.min.mjs?v=3";

const $ = (id) => document.getElementById(id);
const viewer = $("viewer"), drop = $("drop"), player = $("player");
const playBtn = $("play"), statusEl = $("status"), nowEl = $("now");
const voiceSel = $("voice"), speedIn = $("speed"), skipCit = $("skipcit"), skipBr = $("skipbr");

// ---------- document model ----------
// mode:      "pdf" | "md" | null (nothing open)
// stream:    all readable text, concatenated; sentences are [start, end) offsets into it
// PDF  lines:     {page, text, rect:[l,t,w,h] in % of page, start, end, el}; sentences get lineIdx
// MD   mdNodes:   text nodes of the rendered document with their offset in `stream`
let mode = null, sentences = [], stream = "";
let lines = [], pdfDoc = null, renderObserver = null;
let pageVps = [], pageLines = [];                 // per page: scale-1 viewport, [first, end) line index
let pdfBytes = null, pdfName = "", docKey = null; // original bytes, file name, SHA-256 (annotation key)
let annots = [];                                  // highlights and notes of the open PDF
let mdArticle = null, mdLine = null, mdNodes = [], mdNodeStart = new Map();
let topics = [], topicSrc = "";                   // sections for the Topics panel, and where they came from

// ---------- settings (remembered per browser, best effort) ----------
const store = {
  get(k, d) { try { return localStorage.getItem("pr." + k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem("pr." + k, v); } catch {} },
};

// ---------- opening files ----------
const isPdf = (f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);
const isText = (f) => /\.(md|markdown|mdown|txt)$/i.test(f.name) || f.type === "text/markdown" || f.type === "text/plain";
const DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const isDocx = (f) => f.type === DOCX_TYPE || /\.docx$/i.test(f.name);
const OLD_WORD = /\.(doc|odt|rtf|pages)$/i;

$("file").addEventListener("change", (e) => { if (e.target.files[0]) openFile(e.target.files[0]); e.target.value = ""; });
for (const ev of ["dragover", "dragenter"]) document.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); });
for (const ev of ["dragleave", "drop"]) document.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("over"); });
document.addEventListener("drop", (e) => {
  const f = [...(e.dataTransfer?.files || [])].find((f) => isPdf(f) || isText(f) || isDocx(f) || OLD_WORD.test(f.name));
  if (f) openFile(f);
});

// The open document's own bytes, so an update can reopen it after the restart.
let docSource = null; // { name, format, blob }

async function openFile(file) {
  if (isPdf(file)) return openDoc(file.name, () => openPdf(file));
  if (isDocx(file)) return openDoc(file.name, () => openDocx(file));
  if (OLD_WORD.test(file.name)) return openDoc(file.name, () => showOpenError(
    `Paper Reader can't read ${file.name.match(OLD_WORD)[0]} files. Save it as a Word document (.docx) or a PDF and open that.`));
  const md = /\.(md|markdown|mdown)$/i.test(file.name) || file.type === "text/markdown";
  const text = await file.text();
  return openDoc(file.name, () => openText(text, md ? "md" : "text"));
}

async function openDoc(name, load) {
  stop();
  await flushAnnots();
  await bmSave();
  resetAnnots();
  bmReset();
  $("filename").textContent = name;
  docSource = null;
  revokeDocImages();
  renderObserver?.disconnect();
  renderObserver = null;
  pdfDoc = null; lines = []; mdArticle = mdLine = null; mdNodes = []; mdNodeStart = new Map();
  resetTopics();
  await load();
  topicsReady();
  if (mode === "pdf") await loadAnnots();
  $("notesbtn").hidden = mode !== "pdf";
  if (mode !== "pdf") showNotesPanel(false);
  else if (store.get("notesOpen", "0") === "1") showNotesPanel(true);
  window.scrollTo(0, 0);
  player.classList.add("on");
  $("zoombar").hidden = false;
  applyZoom();
  cur = 0;
  updateStatus();
  nowEl.innerHTML = mode === "pdf"
    ? '<span class="hint">Click a line to read from there. Drag across text to highlight it; right-click to add a note.</span>'
    : '<span class="hint">Click any line to start reading from there.</span>';
  if (!sentences.length) nowEl.textContent = mode === "pdf"
    ? "No readable text found (the PDF may be a scanned image)."
    : "No readable text found in this file.";
  else if (!voiceOn) {
    highlight(0, 0);
    nowEl.innerHTML = '<span class="hint">Voice is off. Use the arrow keys (or Space and Shift+Space) to move the reading point, or click a line.</span>';
  }
  await bmLoad();
  bmPrompt();
}

// ---------- paste dialog ----------
const pasteDlg = $("pastedlg"), pasteText = $("pastetext"), pasteFmt = $("pastefmt");
const looksLikeMarkdown = (t) =>
  /^#{1,6}\s|^\s*[-*+]\s|^\s*\d+\.\s|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\)|^\s*\|.*\|\s*$|^```/m.test(t);

function openPasteDialog() {
  pasteText.value = store.get("pastetext", "");
  pasteFmt.value = store.get("pastefmt", "md");
  updatePasteCount();
  pasteDlg.showModal();
  pasteText.focus();
  pasteText.select();
}
function updatePasteCount() {
  const t = pasteText.value.trim();
  $("pastecount").textContent = t ? `${t.split(/\s+/).length.toLocaleString()} words` : "";
}
$("pastebtn").onclick = openPasteDialog;
$("pastebtn2").onclick = openPasteDialog;
$("pastecancel").onclick = () => pasteDlg.close();
pasteText.addEventListener("input", updatePasteCount);
// When pasting into an empty box, guess the format (you can still change it).
pasteText.addEventListener("paste", (e) => {
  if (pasteText.value.trim()) return;
  const t = e.clipboardData?.getData("text/plain") || "";
  if (t) pasteFmt.value = looksLikeMarkdown(t) ? "md" : "text";
});
pasteText.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $("pasteform").requestSubmit(); }
});
$("pasteform").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = pasteText.value;
  if (!text.trim()) { pasteText.focus(); return; }
  store.set("pastetext", text); // kept so "Paste text" reopens it for editing
  store.set("pastefmt", pasteFmt.value);
  pasteDlg.close();
  openDoc(`Pasted ${pasteFmt.value === "md" ? "Markdown" : "text"}`, () => openText(text, pasteFmt.value));
});

// Markdown and plain text share one view ("md" mode); only the renderer differs.
function openText(text, format, html) {
  mode = "md";
  if (html == null) docSource = { name: $("filename").textContent, format, blob: new Blob([text], { type: "text/plain" }) };
  html ??= format === "md" ? renderMarkdown(text) : renderPlainText(text);
  viewer.innerHTML = `<article class="md"><div class="mdline"></div>${html}</article>`;
  mdArticle = viewer.querySelector("article.md");
  mdLine = mdArticle.querySelector(".mdline");
  mdArticle.addEventListener("click", onMarkdownClick);
  buildMarkdownSentences();
  buildMdTopics();
}

// ---------- Word (.docx) ----------
// The converter (mammoth, loaded on first use) turns the document into HTML, which is cleaned to a short list of
// tags and then shown in the same view as Markdown: headings feed Topics, each table cell is read on its own, and
// bookmarks work. Page layout isn't kept, and headers, footers, comments and Word equations are left out.
let mammothLoad = null;
function loadMammoth() {
  return (mammothLoad ||= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "/static/mammoth/mammoth.browser.min.js?v=1";
    s.onload = () => resolve(window.mammoth);
    s.onerror = () => { mammothLoad = null; reject(new Error("the Word reader didn't load")); };
    document.head.appendChild(s);
  }));
}

// Pictures. The converter hands each embedded picture to docxImage, which turns it into a local blob: URL (nothing
// leaves the computer, and linked pictures outside the file are never fetched). Formats a browser can't draw, such
// as EMF and WMF drawings from older Word, Visio or Excel, and pictures that fail to load, become a short note.
const NO_SHOW = { "image/x-emf": "EMF", "image/emf": "EMF", "image/x-wmf": "WMF", "image/wmf": "WMF" };
const PIC_MAX = 64 * 1024 * 1024;
let docImageUrls = [];
function revokeDocImages() { for (const u of docImageUrls) URL.revokeObjectURL(u); docImageUrls = []; }
async function docxImage(image) {
  const type = (image.contentType || "").toLowerCase();
  if (NO_SHOW[type]) return { "data-why": `${NO_SHOW[type]} drawing, a format Paper Reader can't show` };
  try {
    const buf = await image.read();
    if (!buf?.byteLength) return { "data-why": "picture missing from the file" };
    if (buf.byteLength > PIC_MAX) return { "data-why": "picture too large to show" };
    const url = URL.createObjectURL(new Blob([buf], { type: type || "application/octet-stream" }));
    docImageUrls.push(url);
    return { src: url };
  } catch {
    return { "data-why": "linked picture stored outside the document" };
  }
}
function picNote(alt, why) {
  const sp = document.createElement("span");
  sp.className = "img noread";
  sp.textContent = `[picture${alt ? ": " + alt : ""}${why ? ` (${why})` : ""}]`;
  return sp;
}
function docPicture(n) {
  const alt = (n.getAttribute("alt") || "").trim().replace(/\s+/g, " ");
  const src = n.getAttribute("src") || "";
  if (!src.startsWith("blob:")) return picNote(alt, n.getAttribute("data-why") || "");
  const w = document.createElement("span");
  w.className = "docimg noread";
  const im = document.createElement("img");
  im.src = src;
  im.alt = alt || "Picture";
  if (alt) im.title = alt;
  im.tabIndex = 0;
  w.append(im);
  return w;
}
// Wait (briefly) for the pictures to load so positions are final before bookmarks, go-to and the map use them.
// A picture that won't decode (TIFF outside Safari, a damaged file) is replaced by a note.
function settleDocImages() {
  const imgs = [...(mdArticle?.querySelectorAll(".docimg img") || [])];
  if (!imgs.length) return Promise.resolve();
  let t = 0;
  const relayout = () => { clearTimeout(t); t = setTimeout(() => { mapMarks = null; drawMap(); }, 120); };
  const one = (im) => im.decode().then(relayout, () => {
    const box = im.closest(".docimg");
    if (box?.isConnected) box.replaceWith(picNote(im.title, "a picture format this system can't show"));
    relayout();
  });
  return Promise.race([Promise.all(imgs.map(one)), new Promise((r) => setTimeout(r, 4000))]);
}
// Click (or Enter on) a picture to see it full size.
function showPicture(im) {
  const d = $("picview"), big = $("picview-img");
  big.src = im.src;
  big.alt = im.alt;
  $("picview-cap").textContent = im.title || "";
  d.showModal();
}
$("picview").addEventListener("click", () => $("picview").close());
$("picview").addEventListener("close", () => { $("picview-img").removeAttribute("src"); });

const DOCX_TAGS = new Set("h1 h2 h3 h4 h5 h6 p ul ol li table thead tbody tr th td strong em b i u s sup sub a br blockquote pre code hr".split(" "));
function cleanDocxHtml(html) {
  const src = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html").body;
  const out = document.createElement("div");
  const copy = (from, to) => {
    for (const n of from.childNodes) {
      if (n.nodeType === Node.TEXT_NODE) { to.append(n.data); continue; }
      if (n.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = n.tagName.toLowerCase();
      if (tag === "img") { to.append(docPicture(n)); continue; }
      if (!DOCX_TAGS.has(tag)) { copy(n, to); continue; } // unknown wrapper: keep its contents
      const el = document.createElement(tag);
      if (n.id) el.id = n.id; // footnote anchors
      if (tag === "a") {
        const href = n.getAttribute("href") || "";
        if (/^(https?:|mailto:|#)/i.test(href)) el.setAttribute("href", href);
        if (/^https?:/i.test(href)) { el.target = "_blank"; el.rel = "noopener"; }
        if (/^#(foot|end)note-ref-/.test(href)) el.className = "noread"; // the "↑" back to the text
      }
      if (tag === "td" || tag === "th") {
        for (const a of ["colspan", "rowspan"]) if (/^\d{1,3}$/.test(n.getAttribute(a) || "")) el.setAttribute(a, n.getAttribute(a));
      }
      copy(n, el);
      if (tag === "table") { const w = document.createElement("div"); w.className = "table-wrap"; w.append(el); to.append(w); }
      else if (tag === "ol" && /^(foot|end)note-/.test(n.firstElementChild?.id || "")) {
        const h = document.createElement("h2"); // the converter lists footnotes at the end; give them a heading
        h.textContent = "Notes";
        to.append(h, el);
      } else to.append(el);
    }
  };
  copy(src, out);
  return out.innerHTML;
}

async function openDocx(file) {
  docSource = { name: file.name, format: "docx", blob: file };
  mode = "md";
  viewer.innerHTML = '<p class="hint"><span class="spin"></span> Reading Word document…</p>';
  let html;
  try {
    const mammoth = await loadMammoth();
    const res = await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() }, {
      styleMap: ["p[style-name='Title'] => h1:fresh", "p[style-name='Subtitle'] => p.subtitle:fresh"],
      convertImage: mammoth.images.imgElement(docxImage),
    });
    html = cleanDocxHtml(res.value);
  } catch (e) {
    console.warn("docx:", e);
    showOpenError(`Couldn't read ${file.name}. It may be damaged, password-protected or not a Word (.docx) file.`);
    return;
  }
  openText("", "md", html);
  await settleDocImages();
  if (!sentences.length) viewer.insertAdjacentHTML("afterbegin", '<p class="hint">This Word document has no text to read.</p>');
}

function showOpenError(msg) {
  mode = "md";
  sentences = []; stream = ""; // nothing to read (and don't keep the previous document's)
  const p = document.createElement("p");
  p.className = "hint";
  p.textContent = msg;
  viewer.replaceChildren(p);
}

async function openPdf(file) {
  mode = "pdf";
  docSource = { name: file.name, format: "pdf", blob: file };
  viewer.innerHTML = '<p class="hint"><span class="spin"></span> Reading PDF…</p>';
  const buf = await file.arrayBuffer();
  pdfBytes = new Uint8Array(buf.slice(0)); // PDF.js takes ownership of buf; keep a copy for "Save annotated copy"
  pdfName = file.name;
  docKey = await sha256Hex(buf);
  pdfDoc = await pdfjsLib.getDocument({ data: buf }).promise;
  viewer.innerHTML = "";
  renderObserver?.disconnect();
  renderObserver = new IntersectionObserver(onPageVisible, { rootMargin: "800px 0px" });

  for (let p = 1; p <= pdfDoc.numPages; p++) {
    const page = await pdfDoc.getPage(p);
    const vp = page.getViewport({ scale: 1 });
    const wrap = document.createElement("div");
    wrap.className = "page";
    wrap.style.aspectRatio = `${vp.width} / ${vp.height}`;
    wrap.dataset.page = p;
    pageVps[p] = vp;
    const hlLayer = document.createElement("div");
    hlLayer.className = "annots"; // highlights, under the clickable lines
    const overlay = document.createElement("div");
    overlay.className = "overlay";
    const pinLayer = document.createElement("div");
    pinLayer.className = "pins"; // note and comment markers, above them
    wrap.append(hlLayer, overlay, pinLayer);
    const firstLine = lines.length;
    viewer.append(wrap);
    renderObserver.observe(wrap);

    for (const ln of dropPageNumbers(extractLines(await page.getTextContent(), vp))) {
      ln.page = p;
      const el = document.createElement("div");
      el.className = "ln";
      const [l, t, w, h] = ln.rect;
      Object.assign(el.style, { left: l + "%", top: t + "%", width: w + "%", height: h + "%" });
      const idx = lines.length;
      el.addEventListener("click", (e) => { // a highlighted spot opens its note; anywhere else reads from here
        const a = highlightAt(e, ln.page);
        if (a) openPopover(a.id); else playFrom(sentenceOfLine(idx));
      });
      overlay.append(el);
      ln.el = el;
      lines.push(ln);
    }
    pageLines[p] = [firstLine, lines.length];
  }
  await buildPdfTopics(); // marks heading lines, so buildSentences can start new sentences there
  buildSentences();
  pdfTopicSentences();
}

const MAX_CANVAS_PIXELS = 16e6; // keeps memory sane at high zoom

async function onPageVisible(entries) {
  for (const e of entries) {
    const wrap = e.target;
    const want = String(wrap.clientWidth);
    if (!e.isIntersecting || wrap.dataset.rendered === want) continue;
    wrap.dataset.rendered = want; // rendered for this width; zooming changes it and triggers a re-render
    const page = await pdfDoc.getPage(+wrap.dataset.page);
    const base = page.getViewport({ scale: 1 });
    let scale = (wrap.clientWidth * Math.min(window.devicePixelRatio || 1, 2.5)) / base.width;
    scale = Math.min(scale, Math.sqrt(MAX_CANVAS_PIXELS / (base.width * base.height)));
    const vp = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(vp.width);
    canvas.height = Math.floor(vp.height);
    await page.render({ canvasContext: canvas.getContext("2d"), viewport: vp }).promise;
    if (wrap.dataset.rendered !== want) continue; // zoom changed while rendering
    wrap.querySelector("canvas")?.remove(); // swap only once the sharper one is ready (no flicker)
    wrap.prepend(canvas);
  }
}

// ---------- zoom ----------
// zoom = "fit" (page fills the window width) or a factor of the 900px default page width.
const ZOOMS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const BASE_W = 900;
let zoom = store.get("zoom", "1");
zoom = zoom === "fit" ? "fit" : +zoom || 1;

function pageWidthPx() {
  const open = (c) => document.body.classList.contains(c) && window.innerWidth > 760 ? 340 : 0;
  const panel = open("notes-open") + open("topics-open") + (document.body.classList.contains("map-open") ? 26 : 0);
  return zoom === "fit" ? window.innerWidth - 32 - panel : BASE_W * zoom;
}
function currentFactor() { return pageWidthPx() / BASE_W; }

function setZoom(z) {
  // Keep the spot under the middle of the screen in place.
  const pages = mode === "md" ? [...mdArticle.children].filter((el) => el !== mdLine) : [...viewer.querySelectorAll(".page")];
  const mid = window.innerHeight / 2;
  const anchor = pages.find((p) => p.getBoundingClientRect().bottom > mid);
  const frac = anchor ? (mid - anchor.getBoundingClientRect().top) / anchor.offsetHeight : 0;
  const xfrac = (window.scrollX + window.innerWidth / 2) / Math.max(document.documentElement.scrollWidth, 1);

  zoom = z;
  store.set("zoom", String(z));
  applyZoom();

  if (anchor) {
    window.scrollTo({
      top: window.scrollY + anchor.getBoundingClientRect().top + frac * anchor.offsetHeight - mid,
      left: xfrac * document.documentElement.scrollWidth - window.innerWidth / 2,
    });
  }
  rerenderSoon();
}

function applyZoom() {
  viewer.style.setProperty("--pagew", pageWidthPx() + "px");  // PDF: page width
  viewer.style.setProperty("--mdscale", currentFactor());      // Markdown: text size (the column widens with it)
  $("zoomlabel").textContent = Math.round(currentFactor() * 100) + "%";
  $("zoomfit").classList.toggle("on", zoom === "fit");
  // Markdown text reflows on zoom, so the line box has to be measured again.
  if (mode === "md" && litIdx >= 0) { litLine = -1; highlight(litIdx, lastFrac); }
}

let rerenderTimer = 0;
function rerenderSoon() {
  clearTimeout(rerenderTimer);
  rerenderTimer = setTimeout(() => {
    if (!renderObserver) return;
    for (const p of viewer.querySelectorAll(".page")) { renderObserver.unobserve(p); renderObserver.observe(p); }
  }, 200);
}

function stepZoom(dir) {
  const f = currentFactor();
  const next = dir > 0 ? ZOOMS.find((z) => z > f + 0.01) : [...ZOOMS].reverse().find((z) => z < f - 0.01);
  if (next) setZoom(next);
}
$("zoomin").onclick = () => stepZoom(1);
$("zoomout").onclick = () => stepZoom(-1);
$("zoomlabel").onclick = () => setZoom(1);
$("zoomfit").onclick = () => setZoom(zoom === "fit" ? 1 : "fit");
window.addEventListener("resize", () => {
  if (zoom === "fit") { applyZoom(); rerenderSoon(); }
  else if (mode === "md" && litIdx >= 0) { litLine = -1; highlight(litIdx, lastFrac); }
});
// Ctrl + mouse wheel zooms the paper instead of the whole page.
let wheelAcc = 0;
window.addEventListener("wheel", (e) => {
  if (!e.ctrlKey || !mode) return;
  e.preventDefault();
  wheelAcc += e.deltaY; // trackpad pinch sends many small events; step once per notch
  if (Math.abs(wheelAcc) >= 40) { stepZoom(wheelAcc < 0 ? 1 : -1); wheelAcc = 0; }
}, { passive: false });
applyZoom();

// Group PDF text items into visual lines, with boxes in % of the page.
// Each line also keeps an x position and width per character (cx, cw; PDF units), estimated from a
// generic font's proportions scaled to each text item's width, so a drag can select words.
const measureCtx = document.createElement("canvas").getContext("2d");
measureCtx.font = "100px sans-serif";
const charW = new Map();
function charWidth(ch) {
  let w = charW.get(ch);
  if (w === undefined) charW.set(ch, (w = measureCtx.measureText(ch).width || 50));
  return w;
}
const COL_GAP = 1.5;
function extractLines(content, vp) {
  const out = [];
  let ln = null;
  const put = (ch, x, w) => { // collapses whitespace exactly like the reading text needs
    if (/\s/.test(ch)) { if (!ln.text || ln.text.endsWith(" ")) return; ch = " "; }
    ln.text += ch; ln.cx.push(x); ln.cw.push(w);
  };
  const flush = () => {
    if (ln && ln.text.endsWith(" ")) { ln.text = ln.text.slice(0, -1); ln.cx.pop(); ln.cw.pop(); }
    if (ln && ln.text) {
      const [x1, y1, x2, y2] = vp.convertToViewportRectangle([ln.x0, ln.y - ln.h * 0.28, ln.x1, ln.y + ln.h * 0.9]);
      const l = Math.min(x1, x2), t = Math.min(y1, y2);
      ln.rect = [(l / vp.width) * 100, (t / vp.height) * 100, (Math.abs(x2 - x1) / vp.width) * 100, (Math.abs(y2 - y1) / vp.height) * 100];
      out.push(ln);
    }
    ln = null;
  };
  for (const it of content.items) {
    if (!("str" in it)) continue;
    const [a, b, c, d, x, y] = it.transform;
    if (Math.abs(b) > 0.01 || Math.abs(c) > 0.01 || a <= 0) { if (it.hasEOL) flush(); continue; } // skip rotated text (e.g. arXiv side stamp)
    const h = Math.hypot(c, d) || it.height || 10;
    if (it.str.trim()) {
      // A gap wider than ~1.5 letter-heights on the same line is a table column, not a word space:
      // each cell becomes its own line, so reading can pause between cells (buildSentences).
      const newLine = !ln || Math.abs(y - ln.y) > h * 0.5 || x < ln.x1 - h * 2 || x > ln.x1 + h * COL_GAP;
      if (newLine) { flush(); ln = { text: "", x0: x, x1: x, y, h, cx: [], cw: [] }; }
      const gap = x - ln.x1;
      if (ln.text && gap > h * 0.12 && !/\s$/.test(ln.text) && !/^\s/.test(it.str)) put(" ", ln.x1, gap);
      const chars = it.str.split(""), ws = chars.map(charWidth), total = ws.reduce((s, w) => s + w, 0) || 1;
      let cxPos = x;
      chars.forEach((ch, k) => { const w = (ws[k] / total) * it.width; put(ch, cxPos, w); cxPos += w; });
      ln.x1 = Math.max(ln.x1, x + it.width);
      ln.h = Math.max(ln.h, h);
    } else if (ln && it.str.length) {
      put(" ", ln.x1, 0);
    }
    if (it.hasEOL) flush();
  }
  flush();
  return out;
}

// Page numbers ("3", "iv", "Page 3", "3 of 9", "- 3 -") aren't read: a page's topmost or bottommost line is
// dropped when it sits in the outer margin and holds nothing but the number.
const PAGE_NO = /^(?:page\s+)?(?:\d{1,4}|[ivxlcdm]{1,8})(?:\s*(?:of|\/)\s*\d{1,4})?$/i;
const EDGE = 12; // % of the page height counted as the top or bottom margin
function dropPageNumbers(pls) {
  if (pls.length < 2) return pls;
  const isNo = (ln) => PAGE_NO.test(ln.text.replace(/^[\s\-–—|•·]+|[\s\-–—|•·]+$/g, ""));
  let top = pls[0], bottom = pls[0];
  for (const ln of pls) {
    if (ln.rect[1] < top.rect[1]) top = ln;
    if (ln.rect[1] + ln.rect[3] > bottom.rect[1] + bottom.rect[3]) bottom = ln;
  }
  const drop = new Set();
  if (top.rect[1] < EDGE && isNo(top)) drop.add(top);
  if (bottom.rect[1] + bottom.rect[3] > 100 - EDGE && isNo(bottom)) drop.add(bottom);
  return drop.size ? pls.filter((ln) => !drop.has(ln)) : pls;
}

// ---------- sentences ----------
const ABBR = /(?:\bet al|\be\.g|\bi\.e|\bcf|\bvs|\bFigs?|\bEqs?|\bTab|\bSec|\bRefs?|\bNo|\bvol|\bpp|\bDr|\bMr|\bMs|\bresp|\bapprox|\bincl|\bal|\b[A-Z])\.$/;
const MAXLEN = 320;

function buildSentences() {
  stream = "";
  const cuts = new Set([0]);
  let inRow = false; // a table-cell boundary was seen since the last cut
  lines.forEach((ln, i) => {
    const prev = lines[i - 1];
    if (prev) {
      const samePage = prev.page === ln.page;
      const gap = samePage ? prev.y - ln.y : 0; // PDF y grows upwards
      const h = Math.max(prev.h, ln.h);
      const fontJump = Math.abs(ln.h - prev.h) / prev.h > 0.2;           // heading <-> body text
      const paraBreak = samePage && gap > h * 1.9;                       // blank space between blocks
      // Table cells: the next cell either sits on the same baseline past a column gap, or (when the cell
      // before wrapped) starts back up at the row's top, to the right. A big jump up is a new text
      // column in a two-column layout, which a sentence may run across, so that isn't a cell.
      const nextCell = samePage && ln.x0 > prev.x0 + h && (
        (Math.abs(gap) <= h * 0.5 && ln.x0 > prev.x1 + h * COL_GAP - 1) ||
        (gap < -h * 0.8 && gap > -h * 15));
      // Leaving the last cell of a row: the next line starts further left.
      const rowEnd = inRow && samePage && ln.x0 < prev.x0 - h;
      if (paraBreak || fontJump || ln.hStart || prev.hEnd || rowEnd) { cuts.add(stream.length + 1); inRow = false; }
      if (nextCell && !cuts.has(stream.length + 1)) {
        stream += /[,.;:!?]$/.test(stream) ? " " : ", "; // a short pause between cells
        inRow = true;
      } else if (/[A-Za-z]-$/.test(stream) && /^[a-z]/.test(ln.text)) stream = stream.slice(0, -1); // re-join hyphenated words
      else stream += " ";
    }
    ln.start = stream.length;
    stream += ln.text;
    ln.end = stream.length;
  });

  splitSentences(cuts);

  // map sentences -> lines
  let li = 0;
  for (const s of sentences) {
    while (li < lines.length && lines[li].end <= s.start) li++;
    s.lineIdx = [];
    for (let j = li; j < lines.length && lines[j].start < s.end; j++) s.lineIdx.push(j);
  }
}

// Markdown: the rendered document's text nodes become the stream; every block
// (heading, paragraph, list item, table cell...) starts a new sentence.
const MD_BLOCKS = "h1,h2,h3,h4,h5,h6,p,li,th,td,dt,dd,figcaption";

function buildMarkdownSentences() {
  stream = "";
  const cuts = new Set([0]);
  const walker = document.createTreeWalker(mdArticle, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement.closest(".noread, pre") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  let lastBlock = null;
  for (let n; (n = walker.nextNode()); ) {
    const block = n.parentElement.closest(MD_BLOCKS) || n.parentElement;
    if (block !== lastBlock) {
      if (stream.length) { stream += " "; cuts.add(stream.length); }
      lastBlock = block;
    }
    mdNodes.push({ node: n, start: stream.length });
    mdNodeStart.set(n, stream.length);
    stream += n.data.replace(/\s/g, " "); // same length, so offsets map 1:1 to the DOM
  }
  splitSentences(cuts);
}

// stream offset -> [textNode, offset]
function mdPoint(pos) {
  let lo = 0, hi = mdNodes.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (mdNodes[mid].start <= pos) lo = mid; else hi = mid - 1;
  }
  const { node, start } = mdNodes[lo];
  return [node, Math.max(0, Math.min(pos - start, node.length))];
}
function mdRange(a, b) {
  const r = document.createRange();
  r.setStart(...mdPoint(a));
  r.setEnd(...mdPoint(Math.max(a, b)));
  return r;
}

function onMarkdownClick(e) {
  const pic = e.target.closest(".docimg img");
  if (pic) { showPicture(pic); return; }
  if (e.target.closest("a") || !getSelection().isCollapsed) return; // let links and text selection work
  let node, offset;
  if (document.caretPositionFromPoint) {
    const p = document.caretPositionFromPoint(e.clientX, e.clientY);
    node = p?.offsetNode; offset = p?.offset;
  } else {
    const r = document.caretRangeFromPoint?.(e.clientX, e.clientY);
    node = r?.startContainer; offset = r?.startOffset;
  }
  if (!mdNodeStart.has(node)) return;
  const pos = mdNodeStart.get(node) + offset;
  const i = sentences.findIndex((s) => s.end > pos);
  if (i >= 0) playFrom(i);
}

function splitSentences(cuts) {
  const re = /([.!?…])(["'’”)\]]*)\s+/g;
  const given = [...cuts].sort((a, b) => a - b);
  let m, gi = 0, last = 0;
  while ((m = re.exec(stream))) {
    while (gi < given.length && given[gi] <= m.index) last = Math.max(last, given[gi++]);
    if (m[1] === "." && ABBR.test(stream.slice(Math.max(0, m.index - 7), m.index + 1))) continue;
    if (/[a-z]/.test(stream[re.lastIndex] || "")) continue;
    if (m[1] === "." && /^\s*(?:\d{1,3}(?:\.\d{1,3})*|[IVX]{1,5})$/.test(stream.slice(last, m.index))) continue; // "1. The problem": a number, not a sentence
    cuts.add(re.lastIndex);
    last = re.lastIndex;
  }
  cuts.add(stream.length);
  const sorted = [...cuts].sort((a, b) => a - b);

  sentences = [];
  for (let i = 0; i < sorted.length - 1; i++) splitLong(sorted[i], sorted[i + 1]);
  sentences = sentences.filter((s) => /[A-Za-z0-9]/.test(stream.slice(s.start, s.end))); // drop bare punctuation
}

function splitLong(start, end) {
  while (stream[start] === " ") start++;
  while (end > start && stream[end - 1] === " ") end--;
  if (end <= start) return;
  while (end - start > MAXLEN) {
    const chunk = stream.slice(start, start + MAXLEN);
    let at = Math.max(chunk.lastIndexOf("; "), chunk.lastIndexOf(", "));
    if (at < MAXLEN * 0.4) at = chunk.lastIndexOf(" ");
    if (at <= 0) at = MAXLEN;
    sentences.push({ start, end: start + at + 1 });
    start += at + 1;
    while (stream[start] === " ") start++;
  }
  sentences.push({ start, end });
}

function sentenceOfLine(li) {
  const pos = lines[li].start;
  const i = sentences.findIndex((s) => s.end > pos);
  return i < 0 ? 0 : i;
}

// Bracketed spans of the whole stream, so a ( ... ) that runs across sentences is skipped too.
// Outermost matched pairs only; a stray ")" (as in "a) item") or an opener that never closes is ignored,
// and so is a "pair" more than BR_MAX characters apart, so one unmatched "(" can't silence a page.
const BR_OPEN = { "(": ")", "[": "]", "{": "}" }, BR_CLOSE = { ")": "(", "]": "[", "}": "{" }, BR_MAX = 1500;
let brStream = null, brRanges = [];
function bracketRanges() {
  if (brStream === stream) return brRanges;
  const out = [], stack = [];
  for (let i = 0; i < stream.length; i++) {
    const c = stream[i];
    if (BR_OPEN[c]) stack.push([c, i]);
    else if (BR_CLOSE[c]) {
      const k = stack.findLastIndex(([o]) => o === BR_CLOSE[c]);
      if (k < 0) continue;
      const [, at] = stack[k];
      stack.length = k;
      if (i - at > BR_MAX) continue;
      while (out.length && out[out.length - 1][0] >= at) out.pop(); // drop pairs nested inside this one
      out.push([at, i + 1]);
    }
  }
  brStream = stream; brRanges = out;
  return out;
}
function withoutBrackets(a, b) {
  let t = "", pos = a;
  for (const [x, y] of bracketRanges()) {
    if (y <= a) continue;
    if (x >= b) break;
    if (x > pos) t += stream.slice(pos, x);
    pos = Math.max(pos, y);
  }
  if (pos < b) t += stream.slice(pos, b);
  return t.replace(/\s+([,.;:!?])/g, "$1").replace(/\s{2,}/g, " ");
}

function speakable(s) {
  let t = skipBr.checked ? withoutBrackets(s.start, s.end) : stream.slice(s.start, s.end);
  if (!/[A-Za-z0-9]/.test(t)) return "";
  if (skipCit.checked) {
    t = t.replace(/\s?\[\s*\d+(?:\s*[,–-]\s*\d+)*\s*\]/g, "");                                   // [12], [3, 4], [5–7]
    t = t.replace(/\s?\((?:[^()]*?\b(?:19|20)\d{2}[a-z]?(?:\s*;\s*)?)+\)/g, (x) => (/[A-Z][a-z]/.test(x) ? "" : x)); // (Smith et al., 2020; ...)
  }
  return t.trim();
}

// ---------- playback ----------
const audio = new Audio();
let cur = 0, playing = false, token = 0, rafId = 0;
const cache = new Map(); // key -> Promise<objectURL>

function keyFor(i) { return `${i}|${voiceSel.value}|${speedIn.value}|${skipCit.checked}|${skipBr.checked}`; }

function getAudio(i) {
  const k = keyFor(i);
  if (!cache.has(k)) {
    const p = fetch("/api/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: speakable(sentences[i]) || ".", voice: voiceSel.value, speed: +speedIn.value }),
    }).then((r) => {
      if (!r.ok) { const e = new Error("TTS failed: " + r.status); e.code = r.status; throw e; }
      return r.blob();
    })
      .then((b) => URL.createObjectURL(b));
    p.catch(() => cache.delete(k));
    cache.set(k, p);
  }
  return cache.get(k);
}

function trimCache() {
  for (const [k, p] of cache) {
    const i = +k.split("|")[0];
    if (i < cur - 2 || i > cur + 4 || !k.endsWith(keyFor(i).slice(String(i).length))) {
      p.then((u) => URL.revokeObjectURL(u)).catch(() => {});
      cache.delete(k);
    }
  }
}

// Voice off: you read yourself. Moving (arrows, Space, ⏮ ⏭, clicking a line, Topics, bookmarks) only moves the
// reading point, which is highlighted and remembered like the spoken position.
let voiceOn = store.get("voiceOn", "1") === "1";
function movePoint(i) {
  if (!sentences.length) return;
  i = Math.max(0, Math.min(i, sentences.length - 1));
  playing = false; token++; audio.pause(); setPlayIcon();
  cur = i;
  highlight(i, 0);
  scrollToSentence(i);
  updateStatus();
  bmNoteProgress();
}
function setVoiceOn(on) {
  voiceOn = on;
  store.set("voiceOn", on ? "1" : "0");
  document.body.classList.toggle("self-read", !on);
  $("voiceon").checked = on;
  playBtn.hidden = !on;
  voiceSel.disabled = speedIn.disabled = !on;
  $("prev").title = on ? "Previous sentence (←)" : "Previous sentence (←, ↑ or Shift+Space)";
  $("next").title = on ? "Next sentence (→)" : "Next sentence (→, ↓ or Space)";
  if (!on && sentences.length) {
    if (playing) { playing = false; token++; audio.pause(); setPlayIcon(); bmSave(); }
    movePoint(cur);
  }
}
$("voiceon").onchange = (e) => setVoiceOn(e.target.checked);
// A tick box clicked with the mouse keeps the keyboard focus, which would send the arrow keys and Space to it instead
// of the reader. Hand the focus back to the page; keyboard users (Tab) keep it, as their focus is visible.
for (const id of ["voiceon", "skipcit", "skipbr"])
  $(id).addEventListener("change", (e) => { if (!e.target.matches(":focus-visible")) e.target.blur(); });

async function playFrom(i) {
  if (!sentences.length) return;
  if (!voiceOn) return movePoint(i);
  i = Math.max(0, Math.min(i, sentences.length - 1));
  while (i + 1 < sentences.length && !speakable(sentences[i])) i++; // a sentence that's all brackets
  const my = ++token;
  cur = i; playing = true;
  audio.pause();
  setPlayIcon();
  highlight(i, 0);
  scrollToSentence(i);
  updateStatus(true);
  trimCache();
  try {
    // When the user skips quickly, wait a moment so we don't synthesize sentences they skip past.
    if (!cache.has(keyFor(i))) {
      await new Promise((r) => setTimeout(r, 250));
      if (my !== token) return;
    }
    const url = await getAudio(i);
    if (my !== token) return;
    audio.src = url;
    audio.playbackRate = 1;
    await audio.play();
    updateStatus();
    bmNoteProgress();
    for (let k = 1, n = 0; n < 2 && i + k < sentences.length; k++) // prefetch the next two that have words
      if (speakable(sentences[i + k])) { getAudio(i + k); n++; }
    tick();
  } catch (err) {
    if (my !== token) return;
    playing = false; setPlayIcon();
    if (err.name === "NotAllowedError") { // browser blocks sound until you've clicked on the page once
      updateStatus();
      nowEl.textContent = "Press ▶ (or Space) to start reading — the browser needs one click before it plays sound.";
      playBtn.classList.add("pulse");
      return;
    }
    if (err.code === 503) { updateStatus(); checkModel(); return; } // voice not downloaded/loaded yet
    console.error(err);
    statusEl.textContent = "Speech server not responding — is Paper Reader still running?";
  }
}

audio.addEventListener("ended", () => {
  if (!playing) return;
  if (cur + 1 < sentences.length) playFrom(cur + 1);
  else { playing = false; setPlayIcon(); clearHighlight(); }
});

function togglePlay() {
  if (!sentences.length || !voiceOn) return;
  if (playing) { playing = false; token++; audio.pause(); setPlayIcon(); bmSave(); return; }
  if (audio.src && audio.currentTime > 0 && !audio.ended && audio.dataset.idx == cur && audio.dataset.key === keyFor(cur)) {
    playing = true; audio.play(); setPlayIcon(); tick();
  } else playFrom(cur);
}
audio.addEventListener("play", () => { audio.dataset.idx = cur; audio.dataset.key = keyFor(cur); });

function stop() { playing = false; token++; audio.pause(); audio.removeAttribute("src"); cache.clear(); clearHighlight(); setPlayIcon(); }

function tick() {
  cancelAnimationFrame(rafId);
  const step = () => {
    if (!playing || audio.paused) return;
    const frac = audio.duration ? audio.currentTime / audio.duration : 0;
    highlight(cur, frac);
    rafId = requestAnimationFrame(step);
  };
  rafId = requestAnimationFrame(step);
}

// ---------- highlighting ----------
let litIdx = -1, litLine = -1, lastFrac = 0, mdSentRange = null;
function clearHighlight() {
  if (mode === "pdf" && litIdx >= 0) for (const j of sentences[litIdx]?.lineIdx || []) lines[j]?.el.classList.remove("sent", "cur");
  CSS.highlights?.delete("pr-sent");
  if (mdLine) mdLine.style.display = "none";
  litIdx = -1; litLine = -1; mdSentRange = null;
}
function highlight(i, frac) {
  lastFrac = frac;
  // Position in the sentence, from audio progress (speech pace is close to uniform per character).
  const s = sentences[i];
  const pos = Math.floor(s.start + Math.min(0.999, Math.max(0, frac)) * (s.end - s.start));
  if (litIdx !== i) {
    clearHighlight();
    litIdx = i;
    nowEl.textContent = stream.slice(s.start, s.end);
    topicsFollow(i);
    figuresFollow(i);
    if (mode === "pdf") for (const j of s.lineIdx) lines[j].el.classList.add("sent");
    else {
      mdSentRange = mdRange(s.start, s.end);
      CSS.highlights?.set("pr-sent", new Highlight(mdSentRange));
    }
  }
  if (mode === "pdf") highlightPdfLine(s, pos);
  else highlightMdLine(s, pos);
  drawMap();
}
function highlightPdfLine(s, pos) {
  const j = s.lineIdx.find((j) => lines[j].end >= pos) ?? s.lineIdx[s.lineIdx.length - 1];
  if (j !== litLine) {
    if (litLine >= 0) lines[litLine].el.classList.remove("cur");
    lines[j]?.el.classList.add("cur");
    litLine = j;
    keepVisible(lines[j]?.el);
  }
}
// Markdown text reflows, so the "line" is measured on screen: take the rendered line boxes of
// the sentence and pick the one containing the character being spoken.
function highlightMdLine(s, pos) {
  const ch = mdRange(pos, Math.min(pos + 1, s.end)).getClientRects()[0];
  if (!ch) return;
  const mid = (ch.top + ch.bottom) / 2;
  const boxes = [...mdSentRange.getClientRects()].filter((r) => r.width > 0 && r.top <= mid && r.bottom >= mid);
  if (!boxes.length) return;
  const a = mdArticle.getBoundingClientRect();
  const left = Math.min(...boxes.map((r) => r.left)), right = Math.max(...boxes.map((r) => r.right));
  const top = Math.min(...boxes.map((r) => r.top)), bottom = Math.max(...boxes.map((r) => r.bottom));
  const key = Math.round(top - a.top) * 1e5 + Math.round(left - a.left);
  if (key === litLine) return;
  litLine = key;
  Object.assign(mdLine.style, {
    display: "block",
    left: left - a.left - 3 + "px", top: top - a.top - 1 + "px",
    width: right - left + 6 + "px", height: bottom - top + 2 + "px",
  });
  keepVisible(mdLine);
}
function keepVisible(el) {
  if (!el) return;
  const r = el.getBoundingClientRect();
  if (!r.width && !r.height) return; // hidden
  const top = 70, bottom = window.innerHeight - player.offsetHeight - 40;
  const dy = r.top < top || r.bottom > bottom ? r.top - window.innerHeight * 0.35 : 0;
  // When zoomed in, also follow the reading across columns horizontally.
  const dx = r.left < 0 || r.right > window.innerWidth
    ? (r.width > window.innerWidth - 32 ? r.left - 16 : r.left + r.width / 2 - window.innerWidth / 2) : 0;
  if (dx || dy) window.scrollBy({ top: dy, left: dx, behavior: "smooth" });
}
function scrollToSentence(i) { keepVisible(mode === "md" ? mdLine : lines[sentences[i].lineIdx[0]]?.el); }

// ---------- controls ----------
function setPlayIcon() { playBtn.textContent = playing ? "⏸" : "▶"; if (playing) playBtn.classList.remove("pulse"); }
function updateStatus(loading) {
  statusEl.innerHTML = (loading ? '<span class="spin"></span> ' : "") + `${sentences.length ? cur + 1 : 0} / ${sentences.length}`;
}
playBtn.onclick = togglePlay;
$("prev").onclick = () => playFrom(cur - 1);
$("next").onclick = () => playFrom(cur + 1);

function settingsChanged() {
  $("speedv").textContent = (+speedIn.value).toFixed(2) + "×";
  store.set("voice", voiceSel.value); store.set("speed", speedIn.value); store.set("skipcit", skipCit.checked ? "1" : "0");
  store.set("skipbr", skipBr.checked ? "1" : "0");
  trimCache();
  if (playing) playFrom(cur);
}
voiceSel.onchange = settingsChanged;
speedIn.onchange = settingsChanged;
speedIn.oninput = () => ($("speedv").textContent = (+speedIn.value).toFixed(2) + "×");
skipCit.onchange = settingsChanged;
skipBr.onchange = settingsChanged;

document.addEventListener("keydown", (e) => {
  if (e.target.matches?.("input, select, textarea") || e.target.closest?.("#topics") || !mode || document.querySelector("dialog[open]") || !$("setup").hidden) return;
  if (e.key === "Enter" && e.target.matches?.(".docimg img")) { e.preventDefault(); return showPicture(e.target); }
  // Zoom: + / - / 0 / W, and Ctrl +/- / Ctrl 0 zoom the paper rather than the whole app.
  const k = e.key;
  if (k === "+" || k === "=") { e.preventDefault(); return stepZoom(1); }
  if (k === "-" || k === "_") { e.preventDefault(); return stepZoom(-1); }
  if (k === "0") { e.preventDefault(); return setZoom(1); }
  if ((k === "w" || k === "W") && !e.ctrlKey && !e.metaKey) { e.preventDefault(); return setZoom(zoom === "fit" ? 1 : "fit"); }
  if (e.code === "KeyT" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) { e.preventDefault(); return showTopicsPanel($("topics").hidden); }
  if (e.code === "KeyM" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) { e.preventDefault(); return showMap(!mapOn); }
  if (e.code === "KeyV" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) { e.preventDefault(); return setVoiceOn(!voiceOn); }
  if (!sentences.length) return;
  if (e.code === "Space" && !voiceOn) { e.preventDefault(); movePoint(cur + (e.shiftKey ? -1 : 1)); }
  else if (e.code === "Space") { e.preventDefault(); togglePlay(); }
  else if ((e.code === "ArrowDown" || e.code === "ArrowUp") && !voiceOn && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault(); movePoint(cur + (e.code === "ArrowDown" ? 1 : -1)); // voice off: up / down move the reading point
  }
  else if (e.code === "ArrowRight") { e.preventDefault(); playFrom(cur + 1); }
  else if (e.code === "ArrowLeft") { e.preventDefault(); playFrom(cur - 1); }
  else if (e.code === "KeyB" && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); e.shiftKey ? bmNext() : bmToggle(); }
});

// ---------- documents sent by an agent (mcp_server.py) ----------
// The server pushes {type:"open", id} or {type:"control", action} over /api/events.
function goTo(i) {
  cur = Math.max(0, Math.min(i, sentences.length - 1));
  highlight(cur, 0);
  scrollToSentence(cur);
  updateStatus();
}

// Case- and whitespace-insensitive search; returns the index of the sentence containing the match.
function findSentence(query) {
  const q = query.replace(/^[#>*\s-]+/, "").replace(/[*_`]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  if (!q) return -1;
  // Prefer a sentence/heading that starts with the text ("4.3" -> the heading, not "see §4.3").
  const starts = sentences.findIndex((s) => stream.slice(s.start, s.end).toLowerCase().replace(/\s+/g, " ").trim().startsWith(q));
  if (starts >= 0) return starts;
  let flat = "";
  const map = []; // flat index -> stream index
  for (let k = 0; k < stream.length; k++) {
    const c = stream[k];
    if (/\s/.test(c)) { if (flat.endsWith(" ")) continue; flat += " "; }
    else flat += c.toLowerCase()[0];
    map.push(k);
  }
  const at = flat.indexOf(q);
  if (at < 0) return -1;
  const pos = map[at];
  return sentences.findIndex((s) => s.end > pos);
}

// ---------- "go to" for agents: a section, figure, table, page or any text ----------
// Captions start with "Figure 3.1", "Fig. 2", "Table 4" ...; the same label also appears in a list of
// figures and in the text ("see Figure 3"), so a sentence that starts with it, followed by ":" or ".",
// on a page that isn't a list of captions, wins.
const CAP_RE = /^(fig(?:ure)?|tab(?:le)?|image|chart|algorithm|listing)\.?\s*((?:[A-Z]\.)?\d+(?:[.\-]\d+)*[a-z]?)(?![\d])\s*([:.|—–-])?/i;
const capKind = (w) => (/^(fig|image|chart)/i.test(w) ? "figure" : /^tab/i.test(w) ? "table" : w.toLowerCase());
const capLabel = (kind, num) => `${kind} ${num.toLowerCase()}`;
const sentPage = (i) => (mode === "pdf" ? lines[sentences[i].lineIdx[0]]?.page : 0);

// PDFs are searched line by line (a caption can land mid-sentence when it sits beside the text);
// Word and Markdown documents sentence by sentence.
function captionLines(li) { // the caption's first line and the lines that continue it
  const out = [li];
  for (let j = li + 1; j < lines.length && out.length < 6; j++) {
    const p = lines[out[out.length - 1]], q = lines[j];
    const gap = q.rect[1] - (p.rect[1] + p.rect[3]);
    if (q.page !== p.page || gap < -0.2 || gap > p.rect[3] * 0.9 || Math.abs(q.rect[0] - lines[li].rect[0]) > 25 || CAP_RE.test(q.text)) break;
    out.push(j);
  }
  return out;
}
function findCaptions() {
  const found = [], perPage = {};
  const add = (text, i, li, page) => {
    const m = text.match(CAP_RE);
    if (!m) return;
    perPage[page] = (perPage[page] || 0) + 1;
    const kind = capKind(m[1]);
    found.push({ i, li, kind, label: capLabel(kind, m[2]), name: `${kind[0].toUpperCase()}${kind.slice(1)} ${m[2]}`, punct: !!m[3], page });
  };
  if (mode === "pdf") lines.forEach((ln, li) => add(ln.text.trim(), sentenceOfLine(li), li, ln.page));
  else sentences.forEach((s, i) => add(sentText(i), i, -1, 0));
  const best = new Map();
  for (const c of found) {
    c.score = (c.punct ? 2 : 0) - (mode === "pdf" && perPage[c.page] >= 4 ? 3 : 0);
    const b = best.get(c.label);
    if (!b || c.score > b.score) best.set(c.label, c);
  }
  for (const c of best.values()) {
    c.lis = c.li >= 0 ? captionLines(c.li) : [];
    c.text = c.li >= 0 ? c.lis.map((j) => lines[j].text.trim()).join(" ").replace(/\s+/g, " ") : sentText(c.i);
    if (c.li < 0) { const p = captionPicture(c); c.alt = p?.querySelector("img")?.title || p?.textContent || ""; } // a Word picture's description
  }
  return [...best.values()].sort((x, y) => x.i - y.i || x.li - y.li);
}
// "3.2 Threat model": PDF outlines often drop the number that the heading line itself carries, either at
// the start of the line or on a line of its own above it ("Chapter 3" over "Methodology").
function topicLabel(t) {
  if (t.label != null) return t.label;
  let num = null;
  if (mode === "pdf" && t.matched !== false && lines[t.li]) {
    num = lines[t.li].text.match(/^\s*((?:\d+|[A-Z])(?:\.\d+){0,3})\.?\s+\S/)?.[1];
    const above = lines[t.li - 1];
    if (!num && above && above.page === lines[t.li].page)
      num = above.text.trim().match(/^(?:chapter|part|appendix)\s+(\d+|[A-Z]|[IVXL]+)\.?$/i)?.[1];
  }
  const title = t.title.trim();
  return (t.label = num && !normT(title).startsWith(normT(num) + " ") && normT(title) !== normT(num) ? `${num} ${title}` : title);
}

const goWords = (s) => normT(s).split(" ").filter((w) => w.length > 2 && !["the", "and", "for", "with", "section", "chapter"].includes(w));
const wordHit = (w, words) => words.some((x) => x.startsWith(w) || (x.length >= 4 && w.startsWith(x)) || (w.length >= 6 && x.slice(0, 6) === w.slice(0, 6)));
function findTopic(q) {
  const nq = normT(q), num = /^\d+(?:\.\d+)*$/.test(q.trim()) ? q.trim().replace(/\./g, " ") : null;
  const qw = goWords(q);
  let best = null, bestScore = 0;
  topics.forEach((t, i) => {
    if (t.sent < 0) return;
    const nt = normT(topicLabel(t)), st = stripNum(nt), tw = nt.split(" ");
    let sc = 0;
    if (num) sc = nt === num || nt.startsWith(num + " ") ? 100 : 0;
    else if (nt === nq || st === nq) sc = 100;
    else if (st.startsWith(nq)) sc = 80;
    else if (nt.includes(nq)) sc = 60;
    else if (qw.length && qw.every((w) => wordHit(w, tw))) sc = 40;
    if (!sc) return;
    sc -= t.level; // prefer "3 Methodology" over "3.4 Methodology limitations"
    if (sc > bestScore) { best = i; bestScore = sc; }
  });
  return best;
}

function setCursor(i) {
  cur = Math.max(0, Math.min(i, sentences.length - 1));
  highlight(cur, 0);
  updateStatus();
}
// Scroll so a box (viewport coordinates) is in view: centred if it fits, otherwise its top near the top.
function scrollToBox(top, bottom, left = 0, right = 0) {
  const head = Math.max(70, (document.querySelector("header")?.offsetHeight || 53) + 16);
  const room = window.innerHeight - head - player.offsetHeight - 24;
  const y = bottom - top <= room ? top - head - (room - (bottom - top)) / 2 : top - head;
  // Sideways (zoomed in, or a panel open): keep it clear of the side panels and the map.
  const on = (c) => document.body.classList.contains(c) && window.innerWidth > 760;
  const vl = (on("topics-open") ? 340 : 0) + 8;
  const vr = window.innerWidth - (on("notes-open") ? 340 : 0) - (on("map-open") ? 26 : 0)
    - (parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--sbw")) || 0) - 8;
  let x = 0;
  if (right && (left < vl || right > vr)) x = right - left > vr - vl ? left - vl : (left + right) / 2 - (vl + vr) / 2;
  window.scrollTo({ top: window.scrollY + y, left: window.scrollX + x, behavior: "smooth" });
}
function flashPdf(page, [l, t, r, b]) {
  const wrap = viewer.querySelector(`.page[data-page="${page}"]`);
  if (!wrap) return;
  wrap.querySelector(".goto-flash")?.remove();
  const el = document.createElement("div");
  el.className = "goto-flash";
  Object.assign(el.style, { left: l + "%", top: t + "%", width: r - l + "%", height: b - t + "%" });
  wrap.append(el);
  setTimeout(() => el.remove(), 4000);
  const w = wrap.getBoundingClientRect();
  scrollToBox(w.top + (t / 100) * w.height, w.top + (b / 100) * w.height, w.left + (l / 100) * w.width, w.left + (r / 100) * w.width);
}
function flashEls(els) {
  els = els.filter(Boolean);
  if (!els.length) return;
  for (const el of els) { el.classList.remove("goto-flash-el"); void el.offsetWidth; el.classList.add("goto-flash-el"); }
  setTimeout(() => els.forEach((el) => el.classList.remove("goto-flash-el")), 4000);
  const rs = els.map((el) => el.getBoundingClientRect());
  scrollToBox(Math.min(...rs.map((r) => r.top)), Math.max(...rs.map((r) => r.bottom)));
}
// The picture a Word caption belongs to: in the caption's own paragraph, the block before it (captions usually sit
// below pictures) or the block after it.
function captionPicture(c) {
  const el = mdBlock(c.i);
  if (!el) return null;
  const pick = (b) => b && (b.matches(".docimg, .img") ? b : b.querySelector(".docimg, .img"));
  return pick(el) || pick(el.previousElementSibling) || (c.kind !== "table" && pick(el.nextElementSibling)) || null;
}
function mdBlock(i) {
  const n = mdRange(sentences[i].start, sentences[i].start + 1).startContainer;
  return (n.nodeType === 1 ? n : n.parentElement)?.closest("p, li, td, th, h1, h2, h3, h4, h5, h6, blockquote, pre");
}

// The figure or table that goes with a caption: the run of short lines (drawing labels, table cells, or
// nothing at all) between the caption and the nearest line of body text, on the side it sits on.
function captionBox(c) {
  const kind = c.kind, p = c.page;
  const cap = c.lis.map((j) => lines[j]);
  const cl = Math.min(...cap.map((l) => l.rect[0])), cr = Math.max(...cap.map((l) => l.rect[0] + l.rect[2]));
  const ct = Math.min(...cap.map((l) => l.rect[1])), cb = Math.max(...cap.map((l) => l.rect[1] + l.rect[3]));
  const [x0, x1] = cr <= 52 ? [1, 51] : cl >= 48 ? [49, 99] : [4, 96];
  const [a, b] = pageLines[p];
  const mine = new Set(c.lis), body = [];
  for (let j = a; j < b; j++) {
    if (mine.has(j)) continue;
    const [l, t, w, h] = lines[j].rect;
    if (l < x1 && l + w > x0 && w >= 0.55 * (x1 - x0)) body.push([t, t + h]);
  }
  const above = Math.max(3, ...body.filter(([, bt]) => bt <= ct + 0.3).map(([, bt]) => bt));
  const below = Math.min(97, ...body.filter(([t]) => t >= cb - 0.3).map(([t]) => t));
  const up = ct - above >= 5, down = below - cb >= 5;
  const fig = [x0, above + 0.3, x1, cb + 0.8], tab = [x0, ct - 0.8, x1, below - 0.3], capOnly = [x0, ct - 0.8, x1, cb + 0.8];
  if (kind === "table") return down ? tab : up ? fig : capOnly; // table captions usually sit above the table
  return up ? fig : down ? tab : capOnly;                         // figure captions usually sit below the figure
}

const pageNote = (i) => (mode === "pdf" ? ` on page ${sentPage(i)}` : "");
const quote = (i) => { const t = sentText(i); return `"${t.length > 120 ? t.slice(0, 117) + "…" : t}"`; };

function showCaption(c, read) {
  setCursor(c.i);
  if (mode === "pdf") flashPdf(c.page, captionBox(c));
  else { const el = mdBlock(c.i), p = captionPicture(c); flashEls([el, p && !el.contains(p) ? p : null]); }
  if (read) playFrom(cur);
  const t = c.text.length > 160 ? c.text.slice(0, 157) + "…" : c.text;
  return { ok: true, message: `Showing ${c.name}${c.page ? ` on page ${c.page}` : ""}: "${t}"` };
}
function showTopic(ti, read) {
  const t = topics[ti];
  setCursor(t.sent);
  topicJumpAt = performance.now();
  setTopicCur(ti);
  if (mode === "pdf") { const ln = lines[t.li]; if (ln) flashPdf(ln.page, [ln.rect[0] - 1, ln.rect[1] - 0.6, ln.rect[0] + ln.rect[2] + 1, ln.rect[1] + ln.rect[3] + 0.6]); }
  else flashEls([t.el]);
  if (read) playFrom(cur);
  return { ok: true, message: `Went to the section "${topicLabel(t)}"${pageNote(t.sent)}.` };
}
function showSentence(i, read, what) {
  setCursor(i);
  if (mode === "pdf") {
    const ls = sentences[i].lineIdx.map((j) => lines[j]).filter((l) => l.page === sentPage(i));
    flashPdf(ls[0].page, [Math.min(...ls.map((l) => l.rect[0])) - 1, Math.min(...ls.map((l) => l.rect[1])) - 0.6,
      Math.max(...ls.map((l) => l.rect[0] + l.rect[2])) + 1, Math.max(...ls.map((l) => l.rect[1] + l.rect[3])) + 0.6]);
  } else flashEls([mdBlock(i)]);
  if (read) playFrom(cur);
  return { ok: true, message: `Went to ${what}${pageNote(i)}: ${quote(i)}` };
}
function showPage(n, read) {
  if (mode !== "pdf") return { ok: false, message: "This document has no pages. Give a section, figure or some text instead." };
  if (!(n >= 1 && n <= pdfDoc.numPages)) return { ok: false, message: `There is no page ${n}; the PDF has ${pdfDoc.numPages} pages.` };
  const wrap = viewer.querySelector(`.page[data-page="${n}"]`);
  const i = sentences.findIndex((s, k) => sentPage(k) >= n);
  if (i >= 0 && sentPage(i) === n) setCursor(i);
  const head = Math.max(70, (document.querySelector("header")?.offsetHeight || 53) + 16);
  window.scrollTo({ top: window.scrollY + wrap.getBoundingClientRect().top - head + 8, behavior: "smooth" });
  if (read && i >= 0 && sentPage(i) === n) playFrom(cur);
  return { ok: true, message: `Went to page ${n} of ${pdfDoc.numPages}.` };
}

function navigate(target, kind = "auto", read = false) {
  if (!mode || !sentences.length) return { ok: false, message: "No document with readable text is open in Paper Reader." };
  const q = String(target || "").trim();
  if (!q) return { ok: false, message: "Say what to go to." };
  let m;
  // Pages: "page 12", "p. 12", or a bare number with kind "page".
  if ((m = q.match(/^(?:p(?:age|g)?\.?\s*)(\d+)$/i)) || (kind === "page" && (m = q.match(/^(\d+)$/)))) return showPage(+m[1], read);
  if (kind === "page") return { ok: false, message: `"${q}" isn't a page number.` };

  // Figures and tables: "Figure 3.1", "fig 2", "Table 4", or just "3.1" with kind figure/table.
  if (kind === "auto" || kind === "figure" || kind === "table") {
    const caps = docCaptions();
    const cm = q.match(CAP_RE) || (kind !== "auto" && /^(?:[A-Z]\.)?\d+(?:[.\-]\d+)*[a-z]?$/i.test(q) ? [q, kind, q] : null);
    if (cm) {
      const want = capLabel(capKind(cm[1]), cm[2]);
      const c = caps.find((x) => x.label === want);
      if (c) return showCaption(c, read);
      const i = findSentence(q);
      if (i >= 0) return showSentence(i, read, `the first mention of "${q}" (no caption found)`);
      const have = caps.filter((x) => x.kind === capKind(cm[1])).map((x) => x.name).slice(0, 60);
      return { ok: false, message: `Couldn't find ${q}.` + (have.length ? ` Captions found: ${have.join(", ")}.` : ` No ${capKind(cm[1])} captions were found.`) };
    }
    if (kind !== "auto") { // a description: "the architecture diagram"
      const qw = goWords(q);
      let best = null, bestHits = 0;
      for (const c of caps) {
        if (kind === "table" ? c.kind !== "table" : c.kind === "table") continue;
        const hits = qw.filter((w) => wordHit(w, normT(c.text + " " + (c.alt || "")).split(" "))).length;
        if (hits > bestHits) { best = c; bestHits = hits; }
      }
      if (best && bestHits >= Math.max(1, Math.ceil(qw.length / 2))) return showCaption(best, read);
      const have = caps.filter((c) => (kind === "table" ? c.kind === "table" : c.kind !== "table")).map((c) => `"${c.text.slice(0, 90)}"`).slice(0, 40);
      return { ok: false, message: `No ${kind} caption matches "${q}".` + (have.length ? ` Captions: ${have.join("; ")}` : "") };
    }
  }

  if (kind === "auto" || kind === "section") {
    const ti = findTopic(q);
    if (ti != null) return showTopic(ti, read);
    if (kind === "section") {
      const i = findSentence(q);
      if (i >= 0) return showSentence(i, read, `the text "${q}" (no section heading matched)`);
      const have = topics.map(topicLabel).slice(0, 80);
      return { ok: false, message: `No section matches "${q}".` + (have.length ? ` Sections: ${have.join("; ")}` : " This document has no detected sections.") };
    }
  }
  const i = findSentence(q);
  if (i >= 0) return showSentence(i, read, `"${q}"`);
  if (/^\d+$/.test(q) && mode === "pdf") return showPage(+q, read);
  return { ok: false, message: `Couldn't find "${q}" in the document.` + (topics.length ? ` Sections: ${topics.map(topicLabel).slice(0, 60).join("; ")}` : "") };
}

// What an agent can go to: sections, then figure and table captions.
function contentsText() {
  if (!mode) return "No document is open in Paper Reader.";
  const out = [`Document: ${$("filename").textContent || "untitled"}` + (mode === "pdf" && pdfDoc ? ` (PDF, ${pdfDoc.numPages} pages)` : "")];
  if (!sentences.length) return out.concat("No readable text.").join("\n");
  const pg = (i) => (mode === "pdf" ? ` (p. ${sentPage(i)})` : "");
  if (topics.length) {
    out.push("", "Sections:");
    for (const t of topics.slice(0, 400)) if (t.sent >= 0) out.push(`${"  ".repeat(Math.max(0, t.level - 1))}- ${topicLabel(t)}${pg(t.sent)}`);
  } else out.push("", "Sections: none detected.");
  const caps = docCaptions();
  if (caps.length) {
    out.push("", "Figures and tables:");
    for (const c of caps.slice(0, 300)) out.push(`- ${c.text.length > 110 ? c.text.slice(0, 107) + "…" : c.text}${c.page ? ` (p. ${c.page})` : ""}`);
  }
  return out.join("\n");
}

async function answerAsk(m) {
  let ans;
  try {
    ans = m.what === "contents" ? { ok: true, message: contentsText() }
      : m.what === "annotate" ? await agentAnnotate(m)
      : m.what === "annotations" ? agentListAnnots(m)
      : m.what === "unannotate" ? await agentRemoveAnnots(m)
      : navigate(m.target, m.kind, m.read);
  } catch (err) { ans = { ok: false, message: "Paper Reader hit an error: " + (err.message || err) }; }
  if (ans.ok && m.what === "goto") nowEl.textContent = ans.message;
  fetch(`/api/ask/${m.req}/answer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(ans) }).catch(() => {});
}

function ackDoc(id, body) {
  fetch(`/api/docs/${id}/ack`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => {});
}

async function loadPushedDoc(id) {
  try {
    const mr = await fetch(`/api/docs/${id}/meta`);
    if (!mr.ok) throw new Error(mr.status === 404 ? "it has expired — ask the agent to send it again" : "HTTP " + mr.status);
    const meta = await mr.json();
    ackDoc(id, { stage: "received" });
    const cr = await fetch(`/api/docs/${id}/content`);
    if (!cr.ok) throw new Error("HTTP " + cr.status);
    if (meta.format === "pdf") {
      const file = new File([await cr.blob()], meta.name, { type: "application/pdf" });
      await openDoc(meta.name, () => openPdf(file));
    } else if (meta.format === "docx") {
      const file = new File([await cr.blob()], meta.name, { type: DOCX_TYPE });
      await openDoc(meta.name, () => openDocx(file));
    } else {
      const text = await cr.text();
      await openDoc(meta.name, () => openText(text, meta.format));
    }
    let note = null, found = null;
    if (meta.go_to && sentences.length) {
      // Let the layout settle before scrolling. A minimised or hidden window doesn't draw frames, so don't wait for one.
      await new Promise((r) => { const t = setTimeout(r, 150); requestAnimationFrame(() => { clearTimeout(t); setTimeout(r, 50); }); });
      const r = navigate(meta.go_to, meta.go_to_kind || "auto", false);
      if (r.ok) found = r.message; else note = r.message + " Starting from the top.";
    } else if (meta.start_at && sentences.length) {
      const i = findSentence(meta.start_at);
      if (i >= 0) goTo(i);
      else note = `Couldn't find "${meta.start_at}" in the document; starting from the top.`;
    }
    ackDoc(id, { sentences: sentences.length, error: note, found });
    if (note) nowEl.textContent = note;
    if (meta.autoplay && sentences.length) playFrom(cur);
  } catch (err) {
    ackDoc(id, { error: String(err.message || err) });
    nowEl.textContent = "Couldn't open the document the agent sent: " + (err.message || err);
    player.classList.add("on");
  }
}

function remoteControl(action) {
  if (!sentences.length) return;
  if (action === "play") { if (!playing) togglePlay(); }
  else if (action === "pause") { if (playing) togglePlay(); }
  else if (action === "toggle") togglePlay();
  else if (action === "next") playFrom(cur + 1);
  else if (action === "previous") playFrom(cur - 1);
  else if (action === "stop") { if (playing) togglePlay(); goTo(0); }
}

// Tell the server when this page is in use, so agents' documents go to the tab you're using
// rather than an old background tab that reconnected.
let clientId = null, lastActive = 0, greeted = false;
function markActive() {
  const now = Date.now();
  if (!clientId || now - lastActive < 2000) return;
  lastActive = now;
  fetch(`/api/clients/${clientId}/active`, { method: "POST" }).catch(() => {});
}
for (const ev of ["pointerdown", "keydown", "focus"]) window.addEventListener(ev, markActive, true);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") markActive(); });

const isAppWindow = new URLSearchParams(location.search).has("app"); // opened by the desktop app
if (window.EventSource) {
  const es = new EventSource(isAppWindow ? "/api/events?app=1" : "/api/events"); // reconnects by itself
  es.onmessage = (e) => {
    let m;
    try { m = JSON.parse(e.data); } catch { return; }
    if (m.type === "hello") {
      clientId = m.client;
      lastActive = 0;
      // A freshly opened page counts as in use (even if its window is still appearing);
      // a background tab merely reconnecting after a restart doesn't.
      if (!greeted) markActive();
      greeted = true;
    }
    else if (m.type === "open") loadPushedDoc(m.id);
    else if (m.type === "control") remoteControl(m.action);
    else if (m.type === "ask") answerAsk(m);
  };
}
{
  const id = new URLSearchParams(location.search).get("doc");
  if (id) {
    history.replaceState(null, "", isAppWindow ? "/?app=1" : "/");
    loadPushedDoc(id);
  } else resumeAfterUpdate();
}

// ---------- voices ----------
async function loadVoices() {
  const label = (v) => {
    const accent = v[0] === "a" ? "US" : "UK", sex = v[1] === "f" ? "♀" : "♂";
    return `${v.slice(3, 4).toUpperCase()}${v.slice(4)} (${accent} ${sex})`;
  };
  try {
    const { voices, default: def } = await (await fetch("/api/voices")).json();
    if (!voices.length) return;
    voiceSel.innerHTML = voices.map((v) => `<option value="${v}">${label(v)}</option>`).join("");
    voiceSel.value = voices.includes(store.get("voice")) ? store.get("voice") : def;
  } catch { voiceSel.innerHTML = '<option value="af_heart">Heart (US ♀)</option>'; }
}
speedIn.value = store.get("speed", "1");
skipCit.checked = store.get("skipcit", "1") === "1";
skipBr.checked = store.get("skipbr", "0") === "1";
setVoiceOn(voiceOn);
$("speedv").textContent = (+speedIn.value).toFixed(2) + "×";

// ---------- first launch: voice model download ----------
const setupEl = $("setup");
const mb = (b) => (b / 1e6).toFixed(0);
let modelPoll = 0;

async function checkModel() {
  clearTimeout(modelPoll);
  let s;
  try { s = await (await fetch("/api/model", { cache: "no-store" })).json(); }
  catch { modelPoll = setTimeout(checkModel, 2000); return; }
  renderModel(s);
  if (s.state === "ready") { if (!voiceSel.options.length) await loadVoices(); return; }
  if (s.state === "downloading" || s.state === "loading") modelPoll = setTimeout(checkModel, 400);
}

function renderModel(s) {
  setupEl.hidden = s.state === "ready";
  if (s.state === "ready") return;
  const bar = $("setup-bar"), fill = $("setup-fill"), go = $("setup-go"), st = $("setup-status");
  $("setup-folder").textContent = s.state === "missing" ? "" : `Saved in: ${s.folder}`;
  fill.classList.toggle("indeterminate", s.state === "loading");
  if (s.state === "missing") {
    bar.hidden = true; go.hidden = false; go.disabled = false; go.textContent = "Download voice (340 MB)"; st.textContent = "";
  } else if (s.state === "downloading") {
    bar.hidden = false; go.hidden = true;
    fill.style.width = (100 * s.done / s.total).toFixed(1) + "%";
    st.textContent = `Downloading… ${mb(s.done)} of ${mb(s.total)} MB`;
  } else if (s.state === "loading") {
    bar.hidden = false; go.hidden = true; st.textContent = "Loading the voice…";
  } else if (s.state === "error") {
    bar.hidden = true; go.hidden = false; go.disabled = false; go.textContent = "Try again";
    st.textContent = `${s.error} — check your internet connection and try again. Partial downloads resume.`;
  }
}

$("setup-go").onclick = async () => {
  $("setup-go").disabled = true;
  try { await fetch("/api/model/download", { method: "POST" }); } catch {}
  checkModel();
};
checkModel();

// ---------- app info: agents panel, quit button ----------
let appInfo = null;
fetch("/api/info").then((r) => r.json()).then((i) => {
  appInfo = i;
  showVersion(i.version);
  $("quitbtn").hidden = !(i.mode === "browser" && i.can_quit); // only needed when there's no app window to close
}).catch(() => {});

$("quitbtn").onclick = async () => {
  if (!confirm("Quit Paper Reader?")) return;
  try { await fetch("/api/quit", { method: "POST" }); } catch {}
  document.body.innerHTML = '<p style="padding:40px;text-align:center">Paper Reader has quit. You can close this tab.</p>';
};

$("agentsbtn").onclick = () => {
  const cmd = appInfo?.mcp_command;
  const q = (s) => (/\s/.test(s) ? `"${s}"` : s);
  if (cmd) {
    $("agents-cmd").textContent = `claude mcp add paper-reader --scope user -- ${cmd.map(q).join(" ")}`;
    $("agents-json").textContent = JSON.stringify({ mcpServers: { "paper-reader": { command: cmd[0], args: cmd.slice(1) } } }, null, 2);
    $("agents-note").textContent = "If you move Paper Reader to another folder, run this again with the new path.";
  } else {
    $("agents-cmd").textContent = "Unavailable — start Paper Reader with the desktop app to see the command.";
    $("agents-json").textContent = "";
  }
  $("agentsdlg").showModal();
};
// ---------- header: always at the top; hides while reading, back when the mouse reaches the top ----------
const header = document.querySelector("header");
new ResizeObserver(() => document.documentElement.style.setProperty("--hdr-h", header.offsetHeight + "px")).observe(header);
const HDR_IDLE_MS = 2500, HDR_ZONE = 64; // px from the top edge that reveal it
let hdrTimer = 0, hdrScrollMark = window.scrollY;
function headerMayHide() {
  return mode && !header.matches(":hover") && !header.contains(document.activeElement)
    && !document.querySelector("dialog[open]") && $("setup").hidden;
}
function hideHeaderSoon(ms = HDR_IDLE_MS) {
  clearTimeout(hdrTimer);
  hdrTimer = setTimeout(() => (headerMayHide() ? document.body.classList.add("hdr-hide") : hideHeaderSoon(1000)), ms);
}
function showHeader() {
  document.body.classList.remove("hdr-hide");
  hdrScrollMark = window.scrollY;
  hideHeaderSoon();
}
document.addEventListener("mousemove", (e) => { if (e.clientY < HDR_ZONE) showHeader(); }, { passive: true });
document.addEventListener("touchstart", (e) => { if (e.touches[0]?.clientY < HDR_ZONE) showHeader(); }, { passive: true });
header.addEventListener("focusin", showHeader);
window.addEventListener("scroll", () => { // scrolling up by a screenful-ish fraction also brings it back
  const y = window.scrollY;
  if (y > hdrScrollMark) hdrScrollMark = y;
  else if (hdrScrollMark - y > 120 || y < 8) showHeader();
}, { passive: true });
showHeader();

// ---------- updates: tell the user when a newer release is out; the desktop app can install it itself ----------
function showVersion(v) { for (const el of document.querySelectorAll(".app-ver")) el.textContent = v; }
async function checkUpdate(force) {
  const r = await fetch(`/api/update${force ? "?force=1" : ""}`);
  const u = await r.json();
  showVersion(u.current);
  if (u.newer) {
    $("update-ver").textContent = u.latest;
    $("update-install").hidden = !u.can_install;
    $("update-get").classList.toggle("primary", !u.can_install);
    if (!updating) showUpdateMsg(!u.can_install ? u.install_note || ""
      : u.last_failure ? `The last try to update didn't work (${u.last_failure}), so this is still ${u.current}. `
        + "Close other programs that use Paper Reader and try again, or download the installer." : "");
    // A failed update shows even if the user chose "Later" for this version.
    if (force || u.last_failure || store.get("updateHidden") !== u.latest) $("updatebar").hidden = false;
  }
  return u;
}
let updating = false;
function showUpdateMsg(text) { $("update-msg").textContent = text; $("update-msg").hidden = !text; }
async function installUpdate() {
  updating = true;
  for (const id of ["update-install", "update-later"]) $(id).disabled = true;
  const fail = (msg) => {
    updating = false;
    showUpdateMsg(msg + " You can still download it yourself.");
    $("update-install").hidden = true; $("update-later").disabled = false;
    $("update-get").classList.add("primary");
  };
  try {
    showUpdateMsg("Downloading…");
    let r = await fetch("/api/update/install", { method: "POST" });
    let s = await r.json();
    if (!r.ok) return fail(s.detail || "The update couldn't start.");
    while (s.stage === "downloading" || s.stage === "verifying") {
      showUpdateMsg(s.stage === "verifying" ? "Checking the signature…"
        : s.total ? `Downloading… ${Math.floor((100 * s.done) / s.total)}% of ${(s.total / 1e6).toFixed(0)} MB` : "Downloading…");
      await new Promise((res) => setTimeout(res, 500));
      s = await (await fetch("/api/update/install")).json();
    }
    if (s.stage !== "ready") return fail(s.error || "The update failed.");
    showUpdateMsg("Saving your place and notes, then restarting…");
    stop();
    await flushAnnots();
    await bmSave(true);
    await saveForResume();
    r = await fetch("/api/update/restart", { method: "POST" });
    if (!r.ok) return fail((await r.json().catch(() => ({}))).detail || "The update couldn't be installed.");
    showUpdateMsg(`Installing ${s.version}. Paper Reader will reopen by itself in a moment.`);
  } catch (err) {
    fail("The update failed: " + (err.message || err) + ".");
  }
}
$("update-install").onclick = installUpdate;

// Reopen the document after an update's restart, at the sentence you were on.
async function saveForResume() {
  if (!docSource || !mode) return;
  const q = new URLSearchParams({ name: docSource.name || "Document", format: docSource.format, pos: sentences.length ? cur : 0 });
  try {
    await fetch(`/api/resume?${q}`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: docSource.blob });
  } catch {} // the update still goes ahead; the document just won't reopen by itself
}
async function resumeAfterUpdate() {
  try {
    const meta = await (await fetch("/api/resume")).json();
    if (!meta?.format) return;
    const r = await fetch("/api/resume/content");
    const blob = r.ok ? await r.blob() : null;
    fetch("/api/resume", { method: "DELETE" }).catch(() => {});
    if (!blob || mode) return; // something else was opened meanwhile
    if (meta.format === "pdf") await openDoc(meta.name, () => openPdf(new File([blob], meta.name, { type: "application/pdf" })));
    else if (meta.format === "docx") await openDoc(meta.name, () => openDocx(new File([blob], meta.name, { type: DOCX_TYPE })));
    else { const text = await blob.text(); await openDoc(meta.name, () => openText(text, meta.format)); }
    if (sentences.length && meta.pos > 0) goTo(meta.pos);
    nowEl.textContent = `Paper Reader was updated${meta.version ? " to " + meta.version : ""}. You're back where you were.`;
  } catch {}
}
$("autoupdate").checked = store.get("autoUpdate", "1") === "1";
$("autoupdate").onchange = () => store.set("autoUpdate", $("autoupdate").checked ? "1" : "0");
if ($("autoupdate").checked) setTimeout(() => checkUpdate(false).catch(() => {}), 3000);
$("update-get").onclick = () => { fetch("/api/update/open", { method: "POST" }).catch(() => {}); $("updatebar").hidden = true; };
$("update-later").onclick = () => { store.set("updateHidden", $("update-ver").textContent); $("updatebar").hidden = true; };
$("aboutbtn").onclick = () => { $("update-status").textContent = ""; $("aboutdlg").showModal(); };
$("update-now").onclick = async () => {
  const st = $("update-status");
  st.textContent = "Checking…";
  try {
    const u = await checkUpdate(true);
    st.textContent = u.error ? "Couldn't reach GitHub. Try again later."
      : u.newer ? `Version ${u.latest} is available.`
      : u.latest ? "You have the latest version." : "No releases found.";
    if (u.newer) $("aboutdlg").close();
  } catch { st.textContent = "Couldn't check for updates."; }
};

for (const b of document.querySelectorAll("[data-copy]")) {
  b.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText($(b.dataset.copy).textContent); b.textContent = "Copied"; }
    catch { b.textContent = "Select & copy"; }
    setTimeout(() => (b.textContent = "Copy"), 1500);
  });
}

// ---------- PDF highlights and notes ----------
// Annotations live in PDF user space (what PDF.js and other readers use) and are drawn in % of the page,
// so zoom never moves them. They auto-save to the app's data folder, keyed by the PDF's SHA-256.
// Item: {id, type: "highlight", page, color, quads: [[x1,y1,x2,y2]...], text, comment, created}
//    or {id, type: "note", page, color, point: [x,y], comment, created}
const HL_COLORS = [["#ffd400", "Yellow"], ["#ff6666", "Red"], ["#5fb236", "Green"], ["#2ea8e5", "Blue"], ["#a28ae5", "Purple"]];
let lastColor = store.get("hlColor", HL_COLORS[0][0]);
let annotTimer = 0, popId = null, pendingParts = null, drag = null, suppressClick = false, ctxPoint = null;

async function sha256Hex(buf) {
  try {
    const d = await crypto.subtle.digest("SHA-256", buf);
    return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch { return null; } // no WebCrypto: annotations still work, but aren't saved
}
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const pageEl = (p) => viewer.querySelector(`.page[data-page="${p}"]`);

function pdfToPct(p, x, y) {
  const vp = pageVps[p], [vx, vy] = vp.convertToViewportPoint(x, y);
  return [(vx / vp.width) * 100, (vy / vp.height) * 100];
}
function pctToPdf(p, px, py) { const vp = pageVps[p]; return vp.convertToPdfPoint((px / 100) * vp.width, (py / 100) * vp.height); }
function rectPct(p, [x1, y1, x2, y2]) {
  const [a, b] = pdfToPct(p, x1, y1), [c, d] = pdfToPct(p, x2, y2);
  return [Math.min(a, c), Math.min(b, d), Math.abs(c - a), Math.abs(d - b)];
}
function pointPct(e, wrap) {
  const r = wrap.getBoundingClientRect();
  return [((e.clientX - r.left) / r.width) * 100, ((e.clientY - r.top) / r.height) * 100];
}
// Box (PDF units) around characters [a, b) of a line.
function lineBox(ln, a = 0, b = ln.text.length) {
  const xa = ln.cx[a] ?? ln.x0, last = b - 1;
  const xb = last >= 0 && ln.cx[last] != null ? ln.cx[last] + ln.cw[last] : ln.x1;
  return [xa, ln.y - ln.h * 0.28, xb, ln.y + ln.h * 0.9];
}

// ----- picking text with the mouse -----
// Nearest line and caret position (0..text.length) under a screen point.
function caretAt(clientX, clientY) {
  const wrap = document.elementFromPoint(clientX, clientY)?.closest?.(".page");
  if (!wrap) return null;
  const p = +wrap.dataset.page, range = pageLines[p];
  if (!range || range[0] === range[1]) return null;
  const [x, y] = pctToPdf(p, ...pointPct({ clientX, clientY }, wrap));
  let best = -1, bestD = Infinity;
  for (let i = range[0]; i < range[1]; i++) {
    const ln = lines[i], y0 = ln.y - ln.h * 0.28, y1 = ln.y + ln.h * 0.9;
    const dy = y < y0 ? y0 - y : y > y1 ? y - y1 : 0;
    const dx = x < ln.x0 ? ln.x0 - x : x > ln.x1 ? x - ln.x1 : 0;
    const d = dy * 3 + dx; // prefer the line in the same row of the same column
    if (d < bestD) { bestD = d; best = i; }
  }
  const ln = lines[best];
  let ch = ln.cx.findIndex((cx, k) => x < cx + ln.cw[k] / 2);
  if (ch < 0) ch = ln.text.length;
  return { li: best, ch };
}
// Selection between two carets, widened to whole words, as per-line parts [{li, s, e}].
function selectionParts(a, b) {
  if (a.li > b.li || (a.li === b.li && a.ch > b.ch)) [a, b] = [b, a];
  const ta = lines[a.li].text, tb = lines[b.li].text;
  let s = a.ch, e = b.ch;
  while (s > 0 && ta[s - 1] !== " ") s--;
  while (e < tb.length && tb[e] !== " ") e++;
  const parts = [];
  for (let li = a.li; li <= b.li; li++) {
    const tx = lines[li].text;
    let ps = li === a.li ? s : 0, pe = li === b.li ? e : tx.length;
    while (ps < pe && tx[ps] === " ") ps++;
    while (pe > ps && tx[pe - 1] === " ") pe--;
    if (pe > ps) parts.push({ li, s: ps, e: pe });
  }
  return parts;
}
function partsText(parts) {
  let out = "";
  for (const { li, s, e } of parts) {
    const piece = lines[li].text.slice(s, e);
    if (/[A-Za-z]-$/.test(out) && /^[a-z]/.test(piece)) out = out.slice(0, -1) + piece; // re-join hyphenation
    else out += (out ? " " : "") + piece;
  }
  return out;
}
function drawTemp(parts) {
  for (const el of viewer.querySelectorAll(".hl.temp")) el.remove();
  for (const { li, s, e } of parts || []) {
    const ln = lines[li], [l, t, w, h] = rectPct(ln.page, lineBox(ln, s, e));
    const d = document.createElement("div");
    d.className = "hl temp";
    Object.assign(d.style, { left: l + "%", top: t + "%", width: w + "%", height: h + "%" });
    d.style.setProperty("--c", lastColor);
    pageEl(ln.page)?.querySelector(".annots").append(d);
  }
}

viewer.addEventListener("pointerdown", (e) => {
  if (mode !== "pdf" || e.button !== 0 || e.pointerType === "touch" || e.target.closest(".pin")) return;
  if (!e.target.closest(".page")) return;
  const c = caretAt(e.clientX, e.clientY);
  if (!c) return;
  drag = { start: c, x: e.clientX, y: e.clientY, moved: false, parts: null };
  e.preventDefault(); // no native image drag or text selection
});
document.addEventListener("pointermove", (e) => {
  if (!drag) return;
  if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
  drag.moved = true;
  const c = caretAt(e.clientX, e.clientY);
  if (c) { drag.parts = selectionParts(drag.start, c); drawTemp(drag.parts); }
  // keep scrolling while dragging near the top or bottom edge
  const bottom = window.innerHeight - player.offsetHeight - 30;
  if (e.clientY < 90) window.scrollBy(0, -12); else if (e.clientY > bottom) window.scrollBy(0, 12);
});
document.addEventListener("pointerup", (e) => {
  if (!drag) return;
  const d = drag;
  drag = null;
  if (!d.moved) return; // a plain click: the line reads from there
  suppressClick = true;
  setTimeout(() => (suppressClick = false), 0);
  if (!d.parts?.length) return drawTemp(null);
  pendingParts = d.parts;
  showFloating($("selbar"), { left: e.clientX + window.scrollX - 20, top: e.clientY + window.scrollY + 14 });
});
viewer.addEventListener("click", (e) => { if (suppressClick) { e.stopPropagation(); e.preventDefault(); } }, true);

// ----- creating, changing, deleting -----
function highlightItems(parts, extra) {
  const byPage = new Map(); // a PDF annotation belongs to one page, so split selections across pages
  for (const pt of parts) {
    const p = lines[pt.li].page;
    if (!byPage.has(p)) byPage.set(p, []);
    byPage.get(p).push(pt);
  }
  const made = [];
  for (const [page, ps] of byPage) {
    made.push({ id: newId(), type: "highlight", page, text: partsText(ps), comment: "", created: Date.now(), ...extra,
      quads: ps.map(({ li, s, e }) => lineBox(lines[li], s, e).map((v) => Math.round(v * 100) / 100)) });
  }
  return made;
}
function addHighlight(parts, color) {
  const made = highlightItems(parts, { color });
  annots.push(...made);
  lastColor = color;
  store.set("hlColor", color);
  annotsChanged();
  return made;
}
function findAnnot(id) { return annots.find((a) => a.id === id); }
function removeAnnot(id) { annots = annots.filter((a) => a.id !== id); annotsChanged(); }
function highlightAt(e, page) {
  const wrap = pageEl(page);
  if (!wrap || !annots.length) return null;
  const [px, py] = pointPct(e, wrap);
  return [...annots].reverse().find((a) => a.page === page && a.type === "highlight" && a.quads.some((q) => {
    const [l, t, w, h] = rectPct(page, q);
    return px >= l && px <= l + w && py >= t && py <= t + h;
  })) || null;
}

// ----- drawing -----
function renderAnnots() {
  for (const L of viewer.querySelectorAll(".annots, .pins")) L.replaceChildren();
  if (mode !== "pdf") return;
  for (const a of annots) {
    const wrap = pageEl(a.page);
    if (!wrap || !pageVps[a.page]) continue;
    if (a.type === "highlight") {
      let last = null;
      for (const q of a.quads) {
        const [l, t, w, h] = rectPct(a.page, q);
        const d = document.createElement("div");
        d.className = "hl";
        d.dataset.id = a.id;
        Object.assign(d.style, { left: l + "%", top: t + "%", width: w + "%", height: h + "%" });
        d.style.setProperty("--c", a.color);
        wrap.querySelector(".annots").append(d);
        last = [l + w, t];
      }
      if (a.comment?.trim() && last) addPin(wrap, a, last[0], last[1], "pin cpin", "Comment");
    } else {
      const [x, y] = pdfToPct(a.page, ...a.point);
      addPin(wrap, a, x, y, "pin npin", "Note");
    }
  }
  renderNotesList();
  mapMarks = null; drawMap();
}
function addPin(wrap, a, x, y, cls, label) {
  const b = document.createElement("button");
  b.className = cls;
  b.dataset.id = a.id;
  b.title = (a.comment || "").slice(0, 200) || label;
  b.setAttribute("aria-label", label);
  b.style.left = x + "%";
  b.style.top = y + "%";
  b.style.setProperty("--c", a.color);
  b.onclick = (e) => { e.stopPropagation(); openPopover(a.id); };
  wrap.querySelector(".pins").append(b);
}

// ----- floating bars: selection toolbar, note editor, right-click menu -----
function showFloating(el, { left, top }) {
  el.hidden = false;
  const w = el.offsetWidth, h = el.offsetHeight;
  const maxL = window.scrollX + window.innerWidth - w - 8, maxT = window.scrollY + window.innerHeight - h - 8;
  el.style.left = Math.max(window.scrollX + 8, Math.min(left, maxL)) + "px";
  el.style.top = Math.max(window.scrollY + 8, Math.min(top, maxT)) + "px";
}
function hideSelBar() { $("selbar").hidden = true; pendingParts = null; drawTemp(null); }
function hideCtx() { $("ctxmenu").hidden = true; ctxPoint = null; }

function swatches(container, onPick) {
  for (const [c, name] of HL_COLORS) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "sw";
    b.dataset.color = c;
    b.title = name;
    b.setAttribute("aria-label", name);
    b.style.setProperty("--c", c);
    b.onclick = () => onPick(c);
    container.append(b);
  }
}
swatches($("selbar-colors"), (c) => { const parts = pendingParts; hideSelBar(); if (parts) addHighlight(parts, c); });
// PDF selections are drawn by Paper Reader, not the browser, so copying is done here.
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; }
  catch {
    const prev = document.activeElement, ta = document.createElement("textarea");
    ta.value = text;
    ta.style.cssText = "position:fixed;left:-9999px;top:0";
    document.body.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch {}
    ta.remove();
    prev?.focus?.({ preventScroll: true });
    return ok;
  }
}
async function copyWithFeedback(text, btn) {
  if (!text) return;
  const ok = await copyText(text);
  if (!btn) return;
  const label = btn.dataset.label || (btn.dataset.label = btn.textContent);
  btn.textContent = ok ? "Copied" : "Couldn't copy";
  clearTimeout(btn._t);
  btn._t = setTimeout(() => (btn.textContent = label), 1200);
}
$("selbar-copy").onclick = () => pendingParts && copyWithFeedback(partsText(pendingParts), $("selbar-copy"));
$("annpop-copy").onclick = () => { const a = findAnnot(popId); if (a?.text) copyWithFeedback(a.text, $("annpop-copy")); };
$("selbar-comment").onclick = () => {
  const parts = pendingParts;
  hideSelBar();
  if (parts) { const [a] = addHighlight(parts, lastColor); openPopover(a.id, true); }
};
swatches($("annpop-colors"), (c) => {
  const a = findAnnot(popId);
  if (!a) return;
  a.color = c;
  if (a.by) a.edited = true;
  if (a.type === "highlight") { lastColor = c; store.set("hlColor", c); }
  markSwatch(c);
  annotsChanged();
});
function markSwatch(c) { for (const b of $("annpop-colors").children) b.classList.toggle("on", b.dataset.color === c); }

function openPopover(id, focus = true) {
  const a = findAnnot(id);
  if (!a) return;
  closePopover();
  popId = id;
  const pop = $("annpop");
  $("annpop-kind").textContent = (a.type === "note" ? `Note · page ${a.page}` : `Highlight · page ${a.page}`) + (a.by ? ` · ${a.by}` : "");
  $("annpop-text").value = a.comment || "";
  $("annpop-read").hidden = a.type !== "highlight";
  $("annpop-copy").hidden = a.type !== "highlight" || !a.text;
  markSwatch(a.color);
  const els = [...viewer.querySelectorAll(`[data-id="${id}"]`)];
  const rs = els.map((el) => el.getBoundingClientRect());
  const box = rs.length
    ? { l: Math.min(...rs.map((r) => r.left)), b: Math.max(...rs.map((r) => r.bottom)), t: Math.min(...rs.map((r) => r.top)) }
    : { l: window.innerWidth / 2 - 150, b: window.innerHeight / 3, t: window.innerHeight / 3 };
  pop.hidden = false;
  const below = box.b + 8 + pop.offsetHeight < window.innerHeight - player.offsetHeight - 16;
  showFloating(pop, { left: box.l + window.scrollX, top: (below ? box.b + 8 : box.t - pop.offsetHeight - 8) + window.scrollY });
  for (const el of els) { el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash"); }
  if (focus) $("annpop-text").focus({ preventScroll: true });
}
function closePopover() {
  if (popId == null) return;
  const a = findAnnot(popId);
  popId = null;
  $("annpop").hidden = true;
  if (a && a.type === "note" && !a.comment?.trim()) removeAnnot(a.id); // an empty note is just clutter
  else if (a) renderAnnots(); // show or hide its comment marker
}
$("annpop-text").addEventListener("input", (e) => {
  const a = findAnnot(popId);
  if (!a) return;
  a.comment = e.target.value;
  if (a.by) a.edited = true; // it holds the user's words now, so an agent can't delete it
  annotsChanged(false);
});
$("annpop-text").addEventListener("keydown", (e) => {
  if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) { e.preventDefault(); closePopover(); }
});
$("annpop-delete").onclick = () => { const id = popId; popId = null; $("annpop").hidden = true; removeAnnot(id); };
$("annpop-done").onclick = () => closePopover();
$("annpop-read").onclick = () => {
  const a = findAnnot(popId);
  closePopover();
  if (!a) return;
  const [x1, y1, x2, y2] = a.quads[0], range = pageLines[a.page] || [0, 0];
  for (let i = range[0]; i < range[1]; i++) {
    const [l, b, r, t] = lineBox(lines[i]);
    if (Math.min(r, Math.max(x1, x2)) > Math.max(l, Math.min(x1, x2)) && Math.min(t, Math.max(y1, y2)) > Math.max(b, Math.min(y1, y2))) {
      return playFrom(sentenceOfLine(i));
    }
  }
};

viewer.addEventListener("contextmenu", (e) => {
  const wrap = mode === "pdf" && e.target.closest(".page");
  if (!wrap || !pageVps[+wrap.dataset.page]) return;
  e.preventDefault();
  const p = +wrap.dataset.page;
  ctxPoint = { page: p, point: pctToPdf(p, ...pointPct(e, wrap)).map((v) => Math.round(v * 100) / 100) };
  showFloating($("ctxmenu"), { left: e.clientX + window.scrollX, top: e.clientY + window.scrollY });
});
$("ctx-note").onclick = () => {
  const at = ctxPoint;
  hideCtx();
  if (!at) return;
  const a = { id: newId(), type: "note", page: at.page, point: at.point, color: lastColor, comment: "", created: Date.now() };
  annots.push(a);
  annotsChanged();
  openPopover(a.id, true);
};

// Clicking anywhere else closes whatever is floating.
document.addEventListener("pointerdown", (e) => {
  if (e.target.closest?.("#annpop, #selbar, #ctxmenu")) return;
  if (!$("selbar").hidden) hideSelBar();
  if (!$("ctxmenu").hidden) hideCtx();
  if (popId != null && !e.target.closest?.(".pin")) closePopover();
}, true);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { hideSelBar(); hideCtx(); if (popId != null) closePopover(); }
  if ((e.ctrlKey || e.metaKey) && (e.key === "s" || e.key === "S") && mode === "pdf") { e.preventDefault(); exportAnnotated(); }
  // Ctrl/Cmd+C on a PDF selection. Text fields and normal page selections keep the system's own copy.
  if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === "c" || e.key === "C") && mode === "pdf"
      && !e.target.matches?.("input, textarea, select") && getSelection().isCollapsed) {
    const a = popId != null ? findAnnot(popId) : null;
    const text = pendingParts ? partsText(pendingParts) : a?.type === "highlight" ? a.text : "";
    if (text) { e.preventDefault(); copyWithFeedback(text, pendingParts ? $("selbar-copy") : $("annpop-copy")); }
  }
});

// ----- notes panel -----
function showNotesPanel(on) {
  if (on && window.innerWidth <= 760 && !$("topics").hidden) showTopicsPanel(false); // one panel at a time on narrow windows
  $("notes").hidden = !on;
  document.body.classList.toggle("notes-open", on);
  $("notesbtn").classList.toggle("on", on);
  store.set("notesOpen", on ? "1" : "0");
  if (zoom === "fit") { applyZoom(); rerenderSoon(); }
}
$("notesbtn").onclick = () => showNotesPanel($("notes").hidden);
$("notes-close").onclick = () => showNotesPanel(false);

function annotOrder(a) { // page, then top to bottom, then left to right
  const [x, y] = a.type === "note" ? a.point : [Math.min(...a.quads.map((q) => q[0])), Math.max(...a.quads.map((q) => q[3]))];
  const [px, py] = pdfToPct(a.page, x, y);
  return a.page * 1e6 + Math.round(py * 100) * 10 + px / 100;
}
function renderNotesList() {
  const list = $("notes-list");
  list.replaceChildren();
  $("notesbtn").textContent = annots.length ? `Notes (${annots.length})` : "Notes";
  if (!annots.length) {
    list.innerHTML = '<p class="hint notes-empty">Drag across text to highlight it, then pick a colour or add a comment.<br><br>Right-click a page to pin a note anywhere.</p>';
    return;
  }
  for (const a of annots.filter((x) => pageVps[x.page]).sort((x, y) => annotOrder(x) - annotOrder(y))) {
    const item = document.createElement("div");
    item.className = "note-item";
    item.style.setProperty("--c", a.color);
    const b = document.createElement("button"); // the entry itself: jumps to it
    b.className = "note-open";
    const del = document.createElement("button");
    del.className = "note-del";
    del.title = del.ariaLabel = a.type === "note" ? "Delete note" : "Delete highlight";
    del.innerHTML = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M6 2h4M2.5 4h11M4 4l.7 9.2a1 1 0 0 0 1 .8h4.6a1 1 0 0 0 1-.8L12 4M6.5 6.5v5M9.5 6.5v5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    del.onclick = () => deleteWithUndo(a.id);
    item.append(b, del);
    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = `Page ${a.page} · ${a.type === "note" ? "Note" : "Highlight"}${a.by ? ` · ${a.by}` : ""}`;
    b.append(meta);
    if (a.type === "highlight" && a.text) {
      const q = document.createElement("div");
      q.className = "quote";
      q.textContent = a.text;
      b.append(q);
    }
    if (a.comment?.trim()) {
      const c = document.createElement("div");
      c.className = "cmt";
      c.textContent = a.comment;
      b.append(c);
    }
    b.onclick = () => goToAnnot(a.id);
    list.append(item);
  }
}
// Delete straight from the list, with a way back.
function deleteWithUndo(id) {
  const i = annots.findIndex((a) => a.id === id);
  if (i < 0) return;
  const gone = annots[i];
  if (popId === id) { popId = null; $("annpop").hidden = true; }
  removeAnnot(id);
  const st = $("notes-saved"), undo = document.createElement("button");
  undo.type = "button";
  undo.className = "linkbtn";
  undo.textContent = "Undo";
  undo.onclick = () => { annots.splice(Math.min(i, annots.length), 0, gone); annotsChanged(); };
  st.replaceChildren(`Deleted ${gone.type === "note" ? "a note" : "a highlight"}. `, undo);
}
function goToAnnot(id) {
  const el = viewer.querySelector(`[data-id="${id}"]`);
  if (!el) return;
  const r = el.getBoundingClientRect();
  window.scrollBy({ top: r.top - window.innerHeight * 0.35, left: r.left < 0 || r.right > window.innerWidth ? r.left - 40 : 0 });
  setTimeout(() => openPopover(id), 60);
}

// ----- saving -----
function setSaved(text) { $("notes-saved").textContent = text; }
function annotsChanged(redraw = true) {
  if (redraw) renderAnnots();
  else renderNotesList();
  if (!docKey) return setSaved("Notes can't be saved in this window.");
  setSaved("Saving…");
  clearTimeout(annotTimer);
  annotTimer = setTimeout(() => { annotTimer = 0; saveAnnots(docKey, annots); }, 400);
}
async function saveAnnots(key, items) {
  try {
    const r = await fetch(`/api/annotations/${key}`, {
      method: "PUT", keepalive: true, headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version: 1, name: pdfName, updated: new Date().toISOString(), items }),
    });
    if (!r.ok) throw new Error("HTTP " + r.status);
    // keep an "Undo" offer on screen until the next change replaces it
    if (key === docKey && !$("notes-saved").querySelector(".linkbtn")) setSaved(items.length ? "Saved" : "");
    return true;
  } catch {
    if (key === docKey) setSaved("Couldn't save your notes. They're kept while this window is open.");
    return false;
  }
}
async function flushAnnots() {
  if (!annotTimer) return !!docKey;
  clearTimeout(annotTimer);
  annotTimer = 0;
  return docKey ? await saveAnnots(docKey, annots) : false;
}
window.addEventListener("pagehide", () => { flushAnnots(); });
let annotsReady = false; // the open PDF's saved notes are loaded, so an agent may add to them
function resetAnnots() {
  annotsReady = false;
  hideSelBar(); hideCtx();
  popId = null; $("annpop").hidden = true;
  annots = []; docKey = null; pdfBytes = null; pdfName = ""; pageVps = []; pageLines = [];
  setSaved("");
  $("export-status").textContent = "";
}
async function loadAnnots() {
  annots = [];
  if (docKey) {
    try {
      const d = await (await fetch(`/api/annotations/${docKey}`)).json();
      annots = (Array.isArray(d.items) ? d.items : []).filter((a) => a && a.id && pageVps[a.page]
        && ((a.type === "highlight" && Array.isArray(a.quads) && a.quads.length) || (a.type === "note" && Array.isArray(a.point))));
      if (d.error) setSaved(d.error);
    } catch {}
  }
  annotsReady = true;
  renderAnnots();
  if (annots.length) setSaved(`${annots.length} saved note${annots.length > 1 ? "s" : ""} restored.`);
}

// ----- highlights and comments made by an agent (mcp_server.py) -----
// An agent quotes the text to mark; its place on the page is worked out here. Items it makes carry `by` (the agent's
// name). It can remove those again, but never the user's own, nor one the user has since changed (`edited`).
let quoteIndex = null; // { src, text, li: [], ch: [] }: the document's letters and digits only, and where each one sits
const lettersOf = (c) => c.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
function buildQuoteIndex() {
  if (quoteIndex?.src === lines) return quoteIndex;
  const li = [], ch = [];
  let text = "";
  lines.forEach((ln, i) => {
    for (let k = 0; k < ln.text.length; k++) {
      const t = lettersOf(ln.text[k]); // "ﬁ" gives two letters from one character
      for (let n = 0; n < t.length; n++) { li.push(i); ch.push(k); }
      text += t;
    }
  });
  return (quoteIndex = { src: lines, text, li, ch });
}
// Every place a quote appears as whole words. Case, spacing, punctuation, ligatures and line-end hyphens don't matter.
function findQuote(quote, page) {
  const q = [...String(quote).split("")].map(lettersOf).join(""), ix = buildQuoteIndex(), hits = [];
  if (!q) return hits;
  const solid = (s) => s !== undefined && lettersOf(s) !== "";
  for (let at = ix.text.indexOf(q); at >= 0; at = ix.text.indexOf(q, at + 1)) {
    const z = at + q.length - 1, a = { li: ix.li[at], ch: ix.ch[at] }, b = { li: ix.li[z], ch: ix.ch[z] + 1 };
    if (solid(lines[a.li].text[a.ch - 1]) || solid(lines[b.li].text[b.ch])) continue; // inside a longer word
    if (page && lines[a.li].page !== page) continue;
    hits.push({ a, b, page: lines[a.li].page });
  }
  return hits;
}
function agentDocProblem(m) {
  if (!mode) return "No document is open in Paper Reader.";
  if (mode !== "pdf") return "Highlights and comments work on PDFs only, and the open document isn't a PDF.";
  if (!annotsReady) return "The document is still loading. Try again in a moment.";
  const open = $("filename").textContent;
  if (m.document && m.document.toLowerCase() !== open.toLowerCase())
    return `The open document is "${open}", not "${m.document}". Nothing was changed.`;
  return "";
}
const colorHex = (name) => HL_COLORS.find(([, n]) => n.toLowerCase() === name)?.[0] || HL_COLORS[0][0];
const colorName = (hex) => (HL_COLORS.find(([c]) => c === hex)?.[1] || "other").toLowerCase();
const clip = (t, n) => { t = String(t || "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };

async function agentAnnotate(m) {
  const bad = agentDocProblem(m);
  if (bad) return { ok: false, message: bad };
  const by = clip(m.by, 60) || "Agent", made = [], out = [];
  (m.items || []).forEach((it, k) => {
    const say = (t) => out.push(`${k + 1}. ${t}`);
    const comment = String(it.comment || "").trim(), color = colorHex(it.color), page = it.page || 0;
    if (page && !pageVps[page]) return say(`FAILED: there is no page ${page} (the PDF has ${pdfDoc.numPages}).`);
    const base = { color, comment, by, created: Date.now() };
    if (!it.quote) { // a note for the whole page, stacked down the right margin
      if (!page || !comment) return say("FAILED: give a quote to highlight, or a page and a comment for a page note.");
      if (annots.some((a) => a.by && a.type === "note" && a.page === page && a.comment === comment)) return say(`Already there: the same note on page ${page}.`);
      const n = annots.filter((a) => a.by && a.type === "note" && a.page === page).length;
      const a = { id: newId(), type: "note", page, point: pctToPdf(page, 94, 4 + (n % 28) * 3.2).map((v) => Math.round(v * 100) / 100), ...base };
      annots.push(a); made.push(a);
      return say(`Added a note on page ${page} [id ${a.id}].`);
    }
    const hits = findQuote(it.quote, page), nth = it.occurrence || 0;
    if (!hits.length) {
      const else_ = page ? [...new Set(findQuote(it.quote).map((h) => h.page))] : [];
      return say(`FAILED: "${clip(it.quote, 80)}" isn't in the text${page ? ` of page ${page}` : ""}.`
        + (else_.length ? ` It is on page ${else_.slice(0, 20).join(", ")}.` : " Quote the document's exact words; a shorter quote is more likely to match."));
    }
    if (hits.length > 1 && !nth) return say(`FAILED: "${clip(it.quote, 80)}" appears ${hits.length} times (page ${[...new Set(hits.map((h) => h.page))].slice(0, 20).join(", ")}). Use a longer quote, or set page and occurrence.`);
    const hit = hits[(nth || 1) - 1];
    if (!hit) return say(`FAILED: "${clip(it.quote, 80)}" appears only ${hits.length} time${hits.length > 1 ? "s" : ""}.`);
    const parts = [];
    for (let li = hit.a.li; li <= hit.b.li; li++) { // exactly the quoted words (a mouse selection widens to whole words)
      const tx = lines[li].text;
      let s = li === hit.a.li ? hit.a.ch : 0, e = li === hit.b.li ? hit.b.ch : tx.length;
      while (s < e && tx[s] === " ") s++;
      while (e > s && tx[e - 1] === " ") e--;
      if (e > s) parts.push({ li, s, e });
    }
    const items = highlightItems(parts, base);
    const same = (x) => annots.some((a) => a.by && a.type === "highlight" && a.page === x.page && a.comment === x.comment && JSON.stringify(a.quads) === JSON.stringify(x.quads));
    if (items.every((x, i) => same(i ? { ...x, comment: "" } : x))) return say(`Already there: the same highlight on page ${hit.page}.`);
    items.forEach((x, i) => { if (i) x.comment = ""; }); // across a page break, the comment goes on the first part
    annots.push(...items); made.push(...items);
    say(`Highlighted on page ${items.map((x) => x.page).join(" and ")} [id ${items.map((x) => x.id).join(", ")}]: "${clip(items[0].text, 80)}"`);
  });
  let saved = "";
  if (made.length) {
    const ids = new Set(made.map((a) => a.id));
    saved = await agentCommit(`${by} added ${made.length} item${made.length > 1 ? "s" : ""}. `,
      () => { annots = annots.filter((a) => !ids.has(a.id)); });
  }
  return { ok: !out.every((l) => l.includes("FAILED")), message: `In "${$("filename").textContent}":\n${out.join("\n")}${saved}` };
}
function agentListAnnots(m) {
  const bad = agentDocProblem(m);
  if (bad) return { ok: false, message: bad };
  const list = [...annots].sort((x, y) => annotOrder(x) - annotOrder(y));
  if (!list.length) return { ok: true, message: `"${$("filename").textContent}" has no highlights or notes.` };
  const out = [`"${$("filename").textContent}" has ${list.length} highlight${list.length > 1 ? "s and notes" : " or note"}:`];
  let size = 0;
  for (const a of list) {
    const row = `- [id ${a.id}] page ${a.page}, ${a.type}, ${colorName(a.color)}, by ${a.by ? a.by + (a.edited ? " (changed by the user)" : "") : "the user"}`
      + (a.text ? `: "${clip(a.text, 300)}"` : "") + (a.comment?.trim() ? ` | comment: ${clip(a.comment, 1000)}` : "");
    if ((size += row.length) > 80000) { out.push("… (the rest is left out)"); break; }
    out.push(row);
  }
  return { ok: true, message: out.join("\n") };
}
async function agentRemoveAnnots(m) {
  const bad = agentDocProblem(m);
  if (bad) return { ok: false, message: bad };
  const mine = (a) => a.by && !a.edited, out = [], gone = [];
  for (const id of new Set(m.ids || [])) {
    const a = findAnnot(id);
    if (!a) out.push(`${clip(id, 40)}: not found.`);
    else if (!mine(a)) out.push(`${id}: kept, because ${a.by ? "the user has changed it" : "the user made it"}. Only the user can delete it.`);
    else gone.push(a);
  }
  if (!gone.length) return { ok: false, message: out.join("\n") || "Nothing to remove." };
  const ids = new Set(gone.map((a) => a.id));
  if (ids.has(popId)) { popId = null; $("annpop").hidden = true; }
  annots = annots.filter((a) => !ids.has(a.id));
  const saved = await agentCommit(`${clip(m.by, 60) || "Agent"} removed ${gone.length} item${gone.length > 1 ? "s" : ""}. `, () => { annots.push(...gone); });
  return { ok: true, message: [`Removed ${gone.length}.`, ...out].join("\n") + saved };
}
// Show and save an agent's change, tell the user, and offer Undo in the Notes panel.
async function agentCommit(text, revert) {
  const key = docKey, undo = document.createElement("button");
  annotsChanged();
  undo.type = "button";
  undo.className = "linkbtn";
  undo.textContent = "Undo";
  undo.onclick = () => { if (key !== docKey) return; revert(); undo.remove(); annotsChanged(); };
  $("notes-saved").replaceChildren(text, undo);
  if (!playing) nowEl.textContent = text + "Open Notes to see or undo it.";
  return (await flushAnnots()) ? "" : "\nNote: this is on screen but couldn't be saved, so it will be lost when the window closes.";
}

// ----- "Save annotated copy": writes the annotations into a new PDF (the original is never changed) -----
async function exportAnnotated() {
  if (mode !== "pdf" || !pdfBytes) return;
  const st = $("export-status"), btn = $("export");
  if (!annots.length) { showNotesPanel(true); st.textContent = "Add a highlight or note first."; return; }
  btn.disabled = true;
  st.textContent = "Preparing…";
  try {
    const b64 = await new Promise((res, rej) => {
      const fr = new FileReader();
      fr.onload = () => res(String(fr.result).split(",")[1]);
      fr.onerror = () => rej(fr.error);
      fr.readAsDataURL(new Blob([pdfBytes], { type: "application/pdf" }));
    });
    const dialog = !!appInfo?.can_save;
    const r = await fetch("/api/export", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pdf: b64, items: annots, name: pdfName, dialog }),
    });
    if (!r.ok) {
      let msg = "HTTP " + r.status;
      try { msg = (await r.json()).detail || msg; } catch {}
      throw new Error(msg);
    }
    if (dialog) {
      const j = await r.json();
      st.textContent = j.saved ? `Saved: ${j.saved}` : "";
    } else {
      const url = URL.createObjectURL(await r.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = pdfName.replace(/\.pdf$/i, "") + " (annotated).pdf";
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      st.textContent = "Downloaded the annotated copy.";
    }
  } catch (err) {
    st.textContent = "Couldn't save the copy: " + (err.message || err);
  } finally {
    btn.disabled = false;
  }
}
$("export").onclick = exportAnnotated;

// ---------- bookmarks and "continue where you stopped" ----------
// Per document, saved in Paper Reader's data folder: `marks` are the bookmarks you set (B) and `last` is where
// reading last stopped (saved as you listen). Each is {i, snip, where, at}; `snip`, the start of the sentence,
// finds the spot again if the sentence numbering ever shifts. PDFs use the same key as their notes;
// Markdown and text use a hash of their text.
const bmBtn = $("bmbtn"), bmMenu = $("bmmenu");
const BM_MAX = 500;
let bmKey = null, bm = {}, bmDirty = false, bmTimer = 0;

const sentText = (i) => stream.slice(sentences[i].start, sentences[i].end).replace(/\s+/g, " ").trim();
function bmPlace(i) {
  if (mode === "pdf") { const l = lines[sentences[i]?.lineIdx?.[0]]; return l ? `page ${l.page}` : ""; }
  return `${Math.round((100 * i) / Math.max(1, sentences.length - 1))}%`;
}
function bmEntry(i) { return { id: newId(), i, snip: sentText(i).slice(0, 80), where: bmPlace(i), at: Date.now() }; }
function bmResolve(e) {
  if (!e || !sentences.length || !Number.isInteger(e.i)) return -1;
  const i = Math.max(0, Math.min(e.i, sentences.length - 1));
  if (!e.snip || sentText(i).startsWith(e.snip)) return i;
  const j = findSentence(e.snip);
  return j >= 0 ? j : i;
}
// Bookmarks resolved to sentence indexes, in reading order, one per sentence.
function bmList() {
  const seen = new Set(), out = [];
  for (const m of bm.marks || []) {
    const i = bmResolve(m);
    if (i >= 0 && !seen.has(i)) { seen.add(i); out.push({ m, i }); }
  }
  return out.sort((a, b) => a.i - b.i);
}

async function bmSave(keepalive = false) {
  clearTimeout(bmTimer); bmTimer = 0;
  if (!bmKey || !bmDirty) return;
  bmDirty = false;
  const body = {};
  if (bm.marks?.length) body.marks = bm.marks;
  if (bm.last) body.last = bm.last;
  try {
    const r = await fetch(`/api/bookmarks/${bmKey}`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), keepalive,
    });
    if (!r.ok) throw new Error(r.status);
  } catch { bmDirty = true; }
}
window.addEventListener("pagehide", () => { bmSave(true); });
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") bmSave(true); });

function bmReset() { bmKey = null; bm = {}; bmDirty = false; clearTimeout(bmTimer); bmTimer = 0; bmMenu.hidden = true; bmChanged(false); }
async function bmLoad() {
  if (!sentences.length) return;
  const key = mode === "pdf" ? docKey : await sha256Hex(new TextEncoder().encode(stream));
  if (!key) return;
  bmKey = key;
  try {
    const d = await (await fetch(`/api/bookmarks/${key}`)).json();
    if (key === bmKey && d && typeof d === "object") {
      bm = d;
      if (!Array.isArray(bm.marks)) bm.marks = [];
      if (bm.mark) { bm.marks.push({ id: newId(), ...bm.mark }); delete bm.mark; bmDirty = true; } // single bookmark (dev build)
    }
  } catch {}
  bmChanged(false);
}

// Called each time a sentence starts playing; saves at most every few seconds (and on pause / close).
function bmNoteProgress() {
  if (!bmKey || !sentences.length || bm.last?.i === cur) return;
  bm.last = bmEntry(cur);
  delete bm.last.id;
  bmDirty = true;
  if (!bmTimer) bmTimer = setTimeout(bmSave, 4000);
}

function bmChanged(save = true) {
  if (save) { bmDirty = true; bmSave(); }
  const n = bmList().length;
  bmBtn.classList.toggle("on", n > 0);
  bmBtn.title = n ? `${n} bookmark${n > 1 ? "s" : ""} (B adds or removes one at the current sentence)` : "Bookmarks (B)";
  bmMarkers();
  if (!bmMenu.hidden) bmFillMenu();
  mapMarks = null; drawMap();
}

// B: bookmark the current sentence, or remove its bookmark if it already has one.
function bmToggle() {
  if (!sentences.length || !bmKey) return;
  const here = bmList().find((b) => b.i === cur);
  if (here) {
    bm.marks = bm.marks.filter((m) => m !== here.m);
    nowEl.textContent = `Bookmark at ${bmPlace(cur)} removed.`;
  } else {
    if ((bm.marks ||= []).length >= BM_MAX) { nowEl.textContent = `You can have up to ${BM_MAX} bookmarks in a document.`; return; }
    const m = bmEntry(cur);
    bm.marks.push(m);
    nowEl.textContent = `Bookmarked at ${m.where}: “${m.snip}${sentText(cur).length > 80 ? "…" : ""}”`;
  }
  bmChanged();
}
function bmJump(i, play) {
  if (i < 0) return;
  if (play || playing) playFrom(i); else goTo(i);
}
// Shift+B: the next bookmark after the current sentence (wrapping round to the first).
function bmNext() {
  const list = bmList();
  if (!list.length) { nowEl.textContent = "No bookmarks in this document yet. Press B to add one."; return; }
  bmJump((list.find((b) => b.i > cur) || list[0]).i, false);
}
function bmRemove(m) { bm.marks = (bm.marks || []).filter((x) => x !== m); bmChanged(); }

// Small ribbons in the PDF margin next to bookmarked lines.
function bmMarkers() {
  viewer.querySelectorAll(".bmk").forEach((el) => el.remove());
  if (mode !== "pdf") return;
  for (const { i } of bmList()) {
    const ln = lines[sentences[i]?.lineIdx?.[0]];
    const layer = ln && pageEl(ln.page)?.querySelector(".pins");
    if (!layer) continue;
    const el = document.createElement("div");
    el.className = "bmk";
    el.style.left = ln.rect[0] + "%";
    el.style.top = ln.rect[1] + "%";
    layer.append(el);
  }
}

// When a document opens, offer to continue where you stopped and point out its bookmarks.
function bmPrompt() {
  const li = bmResolve(bm.last), list = bmList(), parts = [];
  if (li > 0 && li < sentences.length - 1)
    parts.push(`You stopped at ${bmPlace(li)}. <button class="linkbtn" data-bm="last">Continue reading</button>`);
  if (list.length === 1)
    parts.push(`Bookmark at ${bmPlace(list[0].i)}. <button class="linkbtn" data-bm="first">Go to it</button>`);
  else if (list.length > 1)
    parts.push(`${list.length} bookmarks. <button class="linkbtn" data-bm="menu">Show them</button>`);
  if (parts.length) nowEl.innerHTML = parts.map((p) => `<span class="bm-line">${p}</span>`).join(" · ");
}
nowEl.addEventListener("click", (e) => {
  const b = e.target.closest("[data-bm]");
  if (!b) return;
  if (b.dataset.bm === "last") bmJump(bmResolve(bm.last), true);
  else if (b.dataset.bm === "first") bmJump(bmList()[0]?.i ?? -1, false);
  else { e.stopPropagation(); bmMenuOpen(true); }
});

// ----- bookmark menu -----
function bmFillMenu() {
  const list = bmList(), li = bmResolve(bm.last);
  const here = list.some((b) => b.i === cur);
  $("bm-setlabel").textContent = here ? "Remove the bookmark here" : "Bookmark this sentence";
  $("bm-set").disabled = !sentences.length || !bmKey;
  $("bm-last").hidden = li < 0 || li === cur;
  $("bm-lastwhere").textContent = li >= 0 ? `(${bmPlace(li)})` : "";
  $("bm-head").hidden = !list.length;
  $("bm-list").replaceChildren(...list.map(({ m, i }) => {
    const row = document.createElement("div");
    row.className = "bm-item" + (i === cur ? " here" : "");
    const open = document.createElement("button");
    open.type = "button";
    open.className = "bm-open";
    open.setAttribute("role", "menuitem");
    const where = document.createElement("b");
    where.textContent = bmPlace(i);
    const snip = document.createElement("span");
    snip.textContent = sentText(i);
    open.title = sentText(i);
    open.append(where, snip);
    open.onclick = () => { bmMenuOpen(false); bmJump(i, false); };
    const del = document.createElement("button");
    del.type = "button";
    del.className = "bm-x";
    del.title = "Remove this bookmark";
    del.setAttribute("aria-label", `Remove the bookmark at ${bmPlace(i)}`);
    del.textContent = "×";
    del.onclick = (e) => { e.stopPropagation(); bmRemove(m); };
    row.append(open, del);
    return row;
  }));
}
function bmMenuOpen(on) {
  bmMenu.hidden = !on;
  bmBtn.setAttribute("aria-expanded", String(on));
  if (!on) return;
  bmFillMenu();
  const r = bmBtn.getBoundingClientRect();
  bmMenu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - bmMenu.offsetWidth - 8)) + "px";
  bmMenu.style.top = Math.max(8, r.top - bmMenu.offsetHeight - 6) + "px";
  $("bm-set").focus();
}
bmBtn.onclick = (e) => { e.stopPropagation(); bmMenuOpen(bmMenu.hidden); };
$("bm-set").onclick = () => { bmToggle(); bmMenuOpen(false); };
$("bm-last").onclick = () => { bmMenuOpen(false); bmJump(bmResolve(bm.last), false); };
document.addEventListener("pointerdown", (e) => {
  if (!bmMenu.hidden && !bmMenu.contains(e.target) && !bmBtn.contains(e.target) && !e.target.closest?.("[data-bm]")) bmMenuOpen(false);
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !bmMenu.hidden) { bmMenuOpen(false); bmBtn.focus(); } });

// ---------- topics panel: the document's sections, on the left ----------
// PDFs: the PDF's own table of contents (outline) when it has one, otherwise headings detected from the
// text. Markdown: its headings. Each topic knows the sentence it starts at, so clicking one reads from there.
const normT = (s) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim();
const NUM_PREFIX = /^(?:(?:chapter|part|section|appendix)\s+)?(?:(?:\d+|[a-z])(?:\s\d+){0,3}|[ivxlc]+)\s+(?=\S)/; // "3 2", "a 1", "iv"
const stripNum = (s) => s.replace(NUM_PREFIX, "");
let topicOpen = new Set(), topicCur = -1, topicFilter = "", topicOrder = [], topicJumpAt = 0;

function titleMatches(lineText, title) {
  const l = normT(lineText), t = normT(title);
  if (!l || !t) return false;
  for (const [a, b] of [[l, t], [stripNum(l), stripNum(t)], [stripNum(l), t], [l, stripNum(t)]])
    if (a && b && (a.startsWith(b.slice(0, 30)) || (a.length >= 4 && b.startsWith(a)))) return true;
  return false;
}

// The line an outline entry points to: on its page, below (and right of) the destination point,
// preferring a line whose text matches the entry's title.
function lineForTopic(page, left, top, title) {
  const [a, b] = pageLines[page] || [0, 0];
  if (a >= b) return { li: -1 };
  const all = [];
  for (let i = a; i < b; i++) all.push(i);
  const below = top == null ? all : all.filter((i) => lines[i].y <= top + lines[i].h * 0.5 && (left == null || lines[i].x1 > left));
  const topmost = (arr) => arr.reduce((m, i) => (m < 0 || lines[i].y > lines[m].y ? i : m), -1);
  const near = below.filter((i) => titleMatches(lines[i].text, title));
  if (near.length) return { li: topmost(near), matched: true };
  const anywhere = all.filter((i) => titleMatches(lines[i].text, title));
  if (anywhere.length) return { li: top == null ? topmost(anywhere) : anywhere.reduce((m, i) => (Math.abs(lines[i].y - top) < Math.abs(lines[m].y - top) ? i : m)), matched: true };
  return { li: topmost(below.length ? below : all), matched: false };
}

async function resolveDest(dest, title) {
  try {
    if (typeof dest === "string") dest = await pdfDoc.getDestination(dest);
    if (!Array.isArray(dest) || !dest.length) return null;
    const ref = dest[0];
    const page = (typeof ref === "number" ? ref : await pdfDoc.getPageIndex(ref)) + 1;
    if (!pageLines[page]) return null;
    const kind = dest[1]?.name;
    const left = kind === "XYZ" && typeof dest[2] === "number" ? dest[2] : null;
    const top = kind === "XYZ" ? dest[3] : kind === "FitH" || kind === "FitBH" ? dest[2] : null;
    const { li, matched } = lineForTopic(page, left, typeof top === "number" ? top : null, title);
    return li < 0 ? null : { page, li, matched };
  } catch { return null; }
}

// A heading line starts a new sentence, and so does the text after it, so a heading is never read
// together with the paragraph below it. Titles that wrap onto the next line(s) are followed.
function markHeading(li, title) {
  const t = stripNum(normT(title));
  let j = li, acc = stripNum(normT(lines[li].text));
  lines[li].hStart = true;
  while (j + 1 < lines.length && j - li < 3 && lines[j + 1].page === lines[li].page && acc.length < t.length) {
    const next = acc + " " + normT(lines[j + 1].text);
    if (!t.startsWith(next.slice(0, t.length))) break;
    acc = next; j++;
  }
  if (acc.length <= t.length + 3) lines[j].hEnd = true; // a run-in heading shares its line with body text: no cut after it
}

async function pdfOutlineTopics() {
  let outline = null;
  try { outline = await pdfDoc.getOutline(); } catch {}
  if (!outline?.length) return [];
  const out = [];
  const walk = async (items, level) => {
    for (const it of items) {
      if (out.length >= 3000) return;
      const title = (it.title || "").replace(/[\u0000-\u001f\u007f�]/g, " ").replace(/\s+/g, " ").trim();
      const at = title ? await resolveDest(it.dest, title) : null;
      if (at) out.push({ title, level, page: at.page, li: at.li, matched: at.matched });
      if (it.items?.length) await walk(it.items, at ? level + 1 : level);
    }
  };
  await walk(outline, 1);
  return out;
}

// No outline: find heading-like lines (larger type, numbered titles with space above, usual section names).
const SECTION_NAMES = /^(abstract|introduction|background|related work|methods?|methodology|results?|discussion|evaluation|conclusions?|future work|references|bibliography|acknowledge?ments?|appendix(?: [a-z0-9]+)?)$/;
function detectedTopics() {
  if (lines.length < 4) return [];
  const sizes = new Map(); // body text = the line height carrying the most characters
  for (const ln of lines) { const k = Math.round(ln.h * 2) / 2; sizes.set(k, (sizes.get(k) || 0) + ln.text.length); }
  const body = [...sizes].sort((x, y) => y[1] - x[1])[0][0];
  const cands = [];
  lines.forEach((ln, i) => {
    const txt = ln.text.trim(), words = txt.split(/\s+/).length;
    if (txt.length < 2 || txt.length > 120 || !/[A-Za-z]{2}/.test(txt) || /[,;]$/.test(txt)) return;
    const prev = lines[i - 1];
    const spaced = !prev || prev.page !== ln.page || prev.y - ln.y > Math.max(prev.h, ln.h) * 1.6;
    const big = ln.h >= body * 1.15 && words <= 16;
    const num = txt.match(/^(?:(\d{1,2}(?:\.\d{1,2}){0,3})\.?|[IVX]{1,5}\.|(?:Chapter|Part|Appendix|Section)\s+[\dA-Z]+[.:]?)\s+[A-Z]/);
    const numbered = num && spaced && words <= 12 && !/[.:]$/.test(txt);
    const named = SECTION_NAMES.test(stripNum(normT(txt))) && (spaced || big);
    if (big || numbered || named) cands.push({ i, txt, h: ln.h, big, depth: num?.[1] ? num[1].split(".").length : num ? 1 : 0 });
  });
  if (!cands.length || cands.length > lines.length / 4) return []; // too many to be headings: don't guess
  // Join a heading that wraps onto the next line; drop running heads repeated on many pages.
  const merged = [];
  for (const c of cands) {
    const last = merged[merged.length - 1];
    if (last && last.big && c.big && c.i === last.end + 1 && lines[c.i].page === lines[last.i].page && Math.abs(c.h - last.h) < 0.5 && !c.depth)
      { last.txt += " " + c.txt; last.end = c.i; continue; }
    merged.push({ ...c, end: c.i });
  }
  const pagesOf = new Map();
  for (const c of merged) { const k = normT(c.txt).replace(/\d+/g, "#"); if (!pagesOf.has(k)) pagesOf.set(k, new Set()); pagesOf.get(k).add(lines[c.i].page); }
  const kept = merged.filter((c) => pagesOf.get(normT(c.txt).replace(/\d+/g, "#")).size < 3);
  // Numbered headings give their own level (2.1 -> 2); an unnumbered one takes the level of numbered
  // headings in the same type size, or else ranks by size.
  const size = (c) => Math.round(c.h * 2) / 2;
  const levelOfSize = new Map();
  for (const c of kept) if (c.depth) levelOfSize.set(size(c), Math.min(levelOfSize.get(size(c)) ?? 9, c.depth));
  const bigSizes = [...new Set(kept.filter((c) => c.big).map(size))].sort((x, y) => y - x);
  return kept.map((c) => ({
    title: c.txt, page: lines[c.i].page, li: c.i,
    level: c.depth || levelOfSize.get(size(c)) || (c.big ? Math.min(bigSizes.indexOf(size(c)) + 1, 3) : 1),
  }));
}

async function buildPdfTopics() {
  let list = await pdfOutlineTopics();
  topicSrc = list.length ? "outline" : "";
  if (list.length) { for (const t of list) if (t.matched) markHeading(t.li, t.title); }
  else { list = detectedTopics(); topicSrc = list.length ? "detected" : ""; }
  topics = list;
}
function pdfTopicSentences() { for (const t of topics) t.sent = sentenceOfLine(t.li); }

function buildMdTopics() {
  topics = [...mdArticle.querySelectorAll("h1, h2, h3, h4")].map((h) => {
    const title = h.textContent.replace(/\s+/g, " ").trim();
    if (!title) return null;
    const tw = document.createTreeWalker(h, NodeFilter.SHOW_TEXT);
    let pos = -1;
    for (let n; (n = tw.nextNode()); ) if (mdNodeStart.has(n)) { pos = mdNodeStart.get(n); break; }
    return { title, level: +h.tagName[1], el: h, sent: pos < 0 ? -1 : sentences.findIndex((s) => s.end > pos) };
  }).filter(Boolean);
  topicSrc = topics.length ? "md" : "";
}

// Levels start at 1; each topic knows its parent; the top level starts unfolded.
function initTopicTree() {
  const min = Math.min(...topics.map((t) => t.level));
  const stack = [];
  topics.forEach((t, i) => {
    t.level = Math.min(t.level - min + 1, 6);
    while (stack.length && topics[stack[stack.length - 1]].level >= t.level) stack.pop();
    t.parent = stack.length ? stack[stack.length - 1] : -1;
    t.kids = false;
    if (t.parent >= 0) topics[t.parent].kids = true;
    stack.push(i);
  });
  topicOpen = new Set(topics.map((t, i) => (t.level === 1 ? i : -1)).filter((i) => i >= 0));
  topicOrder = topics.map((t, i) => i).filter((i) => topics[i].sent >= 0).sort((a, b) => topics[a].sent - topics[b].sent || a - b);
  topicCur = -1;
}

function resetTopics() {
  topics = []; topicSrc = ""; topicOpen = new Set(); topicOrder = []; topicCur = -1; topicFilter = "";
  $("topics-search").value = "";
  figCache = null; figCur = -1; mapMarks = null;
  findReset();
}

function topicVisible(i) {
  for (let p = topics[i].parent; p >= 0; p = topics[p].parent) if (!topicOpen.has(p)) return false;
  return true;
}
function renderTopics() {
  const list = $("topics-list");
  list.replaceChildren();
  $("topics-src").textContent = topicSrc === "outline" ? "From the PDF's table of contents"
    : topicSrc === "detected" ? "Detected headings (some may be missed or wrong)" : "";
  $("topics-src").hidden = !$("topics-src").textContent;
  $("topics-search").hidden = topics.length <= 30;
  if (!topics.length) {
    list.innerHTML = `<p class="hint notes-empty">${mode === "pdf" && !sentences.length
      ? "This PDF has no text (it may be a scanned image), so there are no topics."
      : "This document has no headings to list."}</p>`;
    return;
  }
  const q = normT(topicFilter);
  let shown = 0;
  topics.forEach((t, i) => {
    if (q ? !normT(topicLabel(t)).includes(q) : !topicVisible(i)) return;
    shown++;
    const row = document.createElement("div");
    row.className = `tp l${t.level}` + (i === topicCur ? " on" : "");
    row.dataset.i = i;
    row.setAttribute("role", "treeitem");
    row.setAttribute("aria-level", t.level);
    row.style.paddingLeft = (q ? 0 : (t.level - 1) * 14) + "px";
    const fold = document.createElement("button");
    fold.type = "button";
    fold.tabIndex = -1;
    fold.className = "tp-fold" + (t.kids && !q ? "" : " none");
    if (t.kids && !q) {
      const open = topicOpen.has(i);
      fold.textContent = open ? "▾" : "▸";
      fold.title = fold.ariaLabel = open ? "Fold" : "Unfold";
      row.setAttribute("aria-expanded", open);
      fold.onclick = () => toggleTopicFold(i);
    }
    const go = document.createElement("button");
    go.type = "button";
    go.className = "tp-go";
    const s = document.createElement("span");
    s.textContent = topicLabel(t);
    go.append(s);
    if (t.page) { const b = document.createElement("b"); b.textContent = t.page; b.title = "Page " + t.page; go.append(b); }
    go.onclick = () => goToTopic(i);
    row.append(fold, go);
    list.append(row);
  });
  if (!shown) list.innerHTML = '<p class="hint notes-empty">No topic matches.</p>';
}
function topicRow(i) { return $("topics-list").querySelector(`.tp[data-i="${i}"]`); }
function focusTopic(i) { topicRow(i)?.querySelector(".tp-go").focus(); }
function toggleTopicFold(i, keepFocus) {
  if (topicOpen.has(i)) topicOpen.delete(i); else topicOpen.add(i);
  renderTopics();
  if (keepFocus) focusTopic(i);
}

function topicEl(t) { return mode === "pdf" ? lines[t.li]?.el : t.el; }
function goToTopic(i) {
  const t = topics[i];
  if (!t || t.sent < 0) return;
  const el = topicEl(t);
  if (el) {
    const r = el.getBoundingClientRect();
    window.scrollBy({ top: r.top - Math.max(90, window.innerHeight * 0.12), left: r.left < 0 || r.right > window.innerWidth ? r.left - 40 : 0 });
  }
  topicJumpAt = performance.now(); // the scroll this causes shouldn't pick the heading just below
  setTopicCur(i);
  if (playing) playFrom(t.sent); else goTo(t.sent);
  if (window.innerWidth <= 760) showTopicsPanel(false);
}

// The current topic: while reading, the section being read; otherwise the one scrolled to.
function setTopicCur(i) {
  if (i === topicCur) return;
  topicCur = i;
  if ($("topics").hidden) return;
  let unfolded = false;
  if (!topicFilter && i >= 0) for (let p = topics[i].parent; p >= 0; p = topics[p].parent) if (!topicOpen.has(p)) { topicOpen.add(p); unfolded = true; }
  if (unfolded) renderTopics();
  else for (const row of $("topics-list").querySelectorAll(".tp")) row.classList.toggle("on", +row.dataset.i === i);
  topicRow(i)?.scrollIntoView({ block: "nearest" });
}
function topicsFollow(sentIdx) {
  if (!topicOrder.length) return;
  let best = -1;
  for (const i of topicOrder) { if (topics[i].sent > sentIdx) break; best = i; }
  setTopicCur(best);
}
function topicFromScroll() {
  if (!topicOrder.length) return;
  const mark = Math.max(120, window.innerHeight * 0.25);
  let best = -1;
  for (const i of topicOrder) {
    const el = topicEl(topics[i]);
    if (!el) continue;
    const top = el.getBoundingClientRect().top;
    if (top <= mark) best = i;
    else if (top > mark + window.innerHeight * 2) break; // well below the screen: later topics are too
  }
  setTopicCur(best);
}
let topicScrollRaf = 0;
window.addEventListener("scroll", () => {
  if (playing || !topicOrder.length || $("topics").hidden || topicScrollRaf || performance.now() - topicJumpAt < 600) return;
  topicScrollRaf = requestAnimationFrame(() => { topicScrollRaf = 0; topicFromScroll(); });
}, { passive: true });

function showTopicsPanel(on) {
  if (on && window.innerWidth <= 760 && !$("notes").hidden) showNotesPanel(false); // one panel at a time on narrow windows
  $("topics").hidden = !on;
  document.body.classList.toggle("topics-open", on);
  $("topicsbtn").classList.toggle("on", on);
  $("topicsbtn").setAttribute("aria-expanded", on);
  store.set("topicsOpen", on ? "1" : "0");
  if (zoom === "fit") { applyZoom(); rerenderSoon(); }
  if (on) {
    const was = topicCur;
    topicCur = -2; // force a refresh of the highlighted row
    renderTopics();
    if (playing || litIdx >= 0) topicsFollow(cur); else if (was >= 0) setTopicCur(was); else topicFromScroll();
  }
}
// Called by openDoc once the document is loaded.
function topicsReady() {
  initTopicTree();
  $("topicsbtn").hidden = false;
  if (store.get("topicsOpen", "0") === "1" && window.innerWidth > 760) showTopicsPanel(true);
  else renderTopics();
  sideToolsReady();
}

$("topicsbtn").onclick = () => showTopicsPanel($("topics").hidden);
$("topics-close").onclick = () => { showTopicsPanel(false); $("topicsbtn").focus(); };
$("topics-search").addEventListener("input", (e) => { topicFilter = e.target.value; renderTopics(); });
$("topics").addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    e.preventDefault();
    if (topicFilter) { topicFilter = ""; $("topics-search").value = ""; renderTopics(); $("topics-search").focus(); }
    else { showTopicsPanel(false); $("topicsbtn").focus(); }
    return;
  }
  const rows = [...$("topics-list").querySelectorAll(".tp")];
  if (e.target === $("topics-search")) {
    if (e.key === "ArrowDown" && rows[0]) { e.preventDefault(); rows[0].querySelector(".tp-go").focus(); }
    else if (e.key === "Enter" && rows[0]) { e.preventDefault(); goToTopic(+rows[0].dataset.i); }
    return;
  }
  const row = e.target.closest?.(".tp");
  if (!row) return;
  const k = rows.indexOf(row), i = +row.dataset.i, t = topics[i];
  const focusRow = (r) => r?.querySelector(".tp-go").focus();
  if (e.key === "ArrowDown") { e.preventDefault(); focusRow(rows[k + 1]); }
  else if (e.key === "ArrowUp") { e.preventDefault(); if (k) focusRow(rows[k - 1]); else if (!$("topics-search").hidden) $("topics-search").focus(); }
  else if (e.key === "Home") { e.preventDefault(); focusRow(rows[0]); }
  else if (e.key === "End") { e.preventDefault(); focusRow(rows[rows.length - 1]); }
  else if (e.key === "ArrowRight" && t.kids && !topicFilter) { e.preventDefault(); if (!topicOpen.has(i)) toggleTopicFold(i, true); else focusRow(rows[k + 1]); }
  else if (e.key === "ArrowLeft" && !topicFilter) {
    e.preventDefault();
    if (t.kids && topicOpen.has(i)) toggleTopicFold(i, true); else if (t.parent >= 0) focusTopic(t.parent);
  }
});

// ---------- find in the document (Ctrl/Cmd+F) ----------
// Case- and spacing-insensitive search over the text Paper Reader reads (the same text the voice uses), so a
// phrase split across lines or pages is still found. Matches are marked on the page; the current one is outlined.
const FIND_MAX = 5000;
let findSrc = null, findFlat = "", findMap = [], findHits = [], findCur = -1, findQuery = "", findTimer = 0;
function findIndex() {
  if (findSrc === stream) return;
  findSrc = stream;
  const flat = [], map = [];
  let space = false;
  for (let k = 0; k < stream.length; k++) {
    const c = stream[k];
    if (/\s/.test(c)) { if (space) continue; space = true; flat.push(" "); }
    else { space = false; flat.push(c.toLowerCase()[0]); }
    map.push(k);
  }
  findFlat = flat.join(""); findMap = map;
}
function lineAt(pos) { // the PDF line holding stream offset pos (lines are in stream order)
  let lo = 0, hi = lines.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lines[mid].start <= pos) lo = mid; else hi = mid - 1; }
  return lo;
}
function hitBoxes(h) { // PDF: [{page, rect%}] for each line a match touches
  const out = [];
  for (let j = lineAt(h[0]); j < lines.length && lines[j].start < h[1]; j++) {
    const ln = lines[j], s = Math.max(h[0], ln.start) - ln.start, e = Math.min(h[1], ln.end) - ln.start;
    if (e > s) out.push({ page: ln.page, rect: rectPct(ln.page, lineBox(ln, s, e)) });
  }
  return out;
}
function clearFindMarks() {
  for (const el of viewer.querySelectorAll(".find-hit")) el.remove();
  CSS.highlights?.delete("pr-find");
  CSS.highlights?.delete("pr-find-cur");
}
function drawFindMarks() {
  if (mode === "pdf") {
    findHits.forEach((h, k) => {
      h.els = [];
      for (const { page, rect: [l, t, w, ht] } of hitBoxes(h)) {
        const wrap = pageEl(page);
        if (!wrap) continue;
        const d = document.createElement("div");
        d.className = "find-hit";
        Object.assign(d.style, { left: l + "%", top: t + "%", width: w + "%", height: ht + "%" });
        wrap.querySelector(".overlay").before(d); // under the clickable lines
        h.els.push(d);
      }
    });
  } else if (CSS.highlights && findHits.length) {
    CSS.highlights.set("pr-find", new Highlight(...findHits.map((h) => mdRange(h[0], h[1]))));
  }
}
function hitRect(h) { // viewport box of a match
  if (mode === "pdf") {
    const rs = (h.els || []).map((el) => el.getBoundingClientRect());
    if (!rs.length) return null;
    return { top: Math.min(...rs.map((r) => r.top)), bottom: Math.max(...rs.map((r) => r.bottom)),
      left: Math.min(...rs.map((r) => r.left)), right: Math.max(...rs.map((r) => r.right)) };
  }
  return mdRange(h[0], h[1]).getBoundingClientRect();
}
function findRun(q) {
  findQuery = q;
  clearFindMarks();
  findHits = []; findCur = -1;
  const nq = q.toLowerCase().replace(/\s+/g, " ").trim();
  if (nq && sentences.length) {
    findIndex();
    for (let at = findFlat.indexOf(nq); at >= 0 && findHits.length < FIND_MAX; at = findFlat.indexOf(nq, at + 1))
      findHits.push([findMap[at], findMap[at + nq.length - 1] + 1]);
  }
  drawFindMarks();
  mapMarks = null; drawMap();
  if (!findHits.length) return updateFindCount();
  // Start at the first match from the top of the screen down (matches are in reading order).
  const top = Math.max(70, $("findbar").getBoundingClientRect().bottom);
  let lo = 0, hi = findHits.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; const r = hitRect(findHits[mid]); if (r && r.top < top) lo = mid + 1; else hi = mid; }
  findGo(lo < findHits.length ? lo : 0);
}
function findGo(k) {
  if (!findHits.length) return;
  const n = findHits.length;
  const prev = findHits[findCur];
  findCur = ((k % n) + n) % n;
  const h = findHits[findCur];
  if (mode === "pdf") { prev?.els?.forEach((el) => el.classList.remove("cur")); h.els?.forEach((el) => el.classList.add("cur")); }
  else CSS.highlights?.set("pr-find-cur", new Highlight(mdRange(h[0], h[1])));
  const r = hitRect(h);
  if (r) scrollToBox(r.top, r.bottom, r.left, r.right);
  updateFindCount();
  drawMap();
}
function updateFindCount() {
  const c = $("find-count");
  c.textContent = !findQuery.trim() ? "" : !findHits.length ? "No matches"
    : `${findCur + 1} of ${findHits.length}${findHits.length >= FIND_MAX ? "+" : ""}`;
  c.classList.toggle("none", !!findQuery.trim() && !findHits.length);
}
function openFind() {
  if (!mode) return;
  $("findbar").hidden = false;
  $("findbtn").classList.add("on");
  const sel = String(window.getSelection?.() || "").trim();
  if (sel && sel.length < 200 && !sel.includes("\n")) { $("find-q").value = sel; findRun(sel); }
  $("find-q").focus();
  $("find-q").select();
}
function closeFind() {
  $("findbar").hidden = true;
  $("findbtn").classList.remove("on");
  clearFindMarks();
  findHits = []; findCur = -1; findQuery = "";
  mapMarks = null; drawMap();
}
function findReset() { closeFind(); $("find-q").value = ""; findSrc = null; }
$("findbtn").onclick = () => ($("findbar").hidden ? openFind() : closeFind());
$("find-close").onclick = closeFind;
$("find-next").onclick = () => (findQuery !== $("find-q").value ? findRun($("find-q").value) : findGo(findCur + 1));
$("find-prev").onclick = () => (findQuery !== $("find-q").value ? findRun($("find-q").value) : findGo(findCur - 1));
$("find-q").addEventListener("input", () => { clearTimeout(findTimer); findTimer = setTimeout(() => findRun($("find-q").value), 200); });
$("find-q").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    clearTimeout(findTimer);
    if (findQuery !== $("find-q").value) findRun($("find-q").value); else findGo(findCur + (e.shiftKey ? -1 : 1));
  } else if (e.key === "Escape") { e.preventDefault(); closeFind(); }
});
document.addEventListener("keydown", (e) => {
  if (!mode || document.querySelector("dialog[open]")) return;
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && !e.altKey && k === "f") { e.preventDefault(); e.stopPropagation(); openFind(); }
  else if ((e.key === "F3" || ((e.ctrlKey || e.metaKey) && k === "g")) && findHits.length) {
    e.preventDefault(); e.stopPropagation(); findGo(findCur + (e.shiftKey ? -1 : 1));
  } else if (e.key === "Escape" && !$("findbar").hidden && !e.target.closest?.("#topics, dialog")) closeFind();
}, true);

// ---------- figures and tables, in the left panel's Figures tab ----------
let figCache = null, figFilter = "all", figQuery = "", figCur = -1, figObserver = null, thumbChain = Promise.resolve();
let topicsTab = store.get("topicsTab", "sections") === "figures" ? "figures" : "sections";
function docCaptions() { return (figCache ??= mode && sentences.length ? findCaptions() : []); }
function captionRest(c) { return c.text.replace(CAP_RE, "").trim(); }
function setTopicsTab(t) {
  topicsTab = t;
  store.set("topicsTab", t);
  for (const [id, name] of [["tab-sections", "sections"], ["tab-figures", "figures"]]) {
    $(id).setAttribute("aria-selected", t === name);
    $(id).classList.toggle("on", t === name);
  }
  $("sections-pane").hidden = t !== "sections";
  $("figures-pane").hidden = t !== "figures";
  if (t === "figures") renderFigures();
}
function renderFigures() {
  const list = $("figures-list");
  figObserver?.disconnect();
  list.replaceChildren();
  const all = docCaptions();
  $("figures-search").hidden = all.length <= 12;
  const counts = { figure: all.filter((c) => c.kind === "figure").length, table: all.filter((c) => c.kind === "table").length };
  for (const b of $("fig-filter").children) {
    const f = b.dataset.f;
    b.classList.toggle("on", f === figFilter);
    b.textContent = f === "all" ? `All ${all.length}` : f === "figure" ? `Figures ${counts.figure}` : `Tables ${counts.table}`;
  }
  if (!all.length) {
    list.innerHTML = `<p class="hint notes-empty">No figure or table captions were found. Paper Reader looks for captions that start with "Figure", "Fig.", "Table" and similar, followed by a number.</p>`;
    return;
  }
  const q = normT(figQuery);
  const shown = all.map((c, k) => [c, k]).filter(([c]) =>
    (figFilter === "all" || (figFilter === "table" ? c.kind === "table" : c.kind !== "table")) && (!q || normT(c.text).includes(q)));
  if (!shown.length) { list.innerHTML = '<p class="hint notes-empty">Nothing matches.</p>'; return; }
  if (mode === "pdf") figObserver = new IntersectionObserver(onThumbVisible, { root: list, rootMargin: "300px 0px" });
  for (const [c, k] of shown) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "fig" + (k === figCur ? " on" : "");
    b.dataset.k = k;
    if (mode === "pdf") {
      const cv = document.createElement("canvas");
      cv.className = "fig-thumb";
      cv.width = 280; cv.height = 90;
      cv.setAttribute("aria-hidden", "true");
      b.append(cv);
      figObserver.observe(cv);
    } else {
      const src = captionPicture(c)?.querySelector?.("img")?.src;
      if (src) {
        const im = document.createElement("img");
        im.className = "fig-thumb ready";
        im.src = src; im.alt = ""; im.setAttribute("aria-hidden", "true");
        b.append(im);
      }
    }
    const name = document.createElement("span"); name.className = "fig-name"; name.textContent = c.name;
    const pg = document.createElement("b"); pg.textContent = c.page ? "p. " + c.page : "";
    const cap = document.createElement("span"); cap.className = "fig-cap"; cap.textContent = captionRest(c) || c.text;
    b.append(name, pg, cap);
    b.title = c.text;
    b.onclick = () => { setFigCur(k); topicJumpAt = performance.now() + 800; showCaption(c, false); if (window.innerWidth <= 760) showTopicsPanel(false); };
    list.append(b);
  }
}
function onThumbVisible(entries) {
  for (const e of entries) {
    if (!e.isIntersecting || e.target.dataset.done) continue;
    e.target.dataset.done = "1";
    figObserver.unobserve(e.target);
    const c = docCaptions()[+e.target.closest(".fig").dataset.k];
    thumbChain = thumbChain.then(() => renderThumb(c, e.target)).catch(() => {});
  }
}
// A picture of the figure or table: the region found by captionBox, rendered from the PDF page.
async function renderThumb(c, canvas) {
  if (!pdfDoc || !canvas.isConnected) return;
  const doc = pdfDoc;
  const [x0, t, x1, b] = captionBox(c);
  const page = await doc.getPage(c.page);
  const base = page.getViewport({ scale: 1 });
  const cw = ((x1 - x0) / 100) * base.width, ch = ((b - t) / 100) * base.height;
  if (cw <= 0 || ch <= 0) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const scale = Math.min((300 * dpr) / cw, (220 * dpr) / ch);
  const vp = page.getViewport({ scale, offsetX: -(x0 / 100) * base.width * scale, offsetY: -(t / 100) * base.height * scale });
  const off = document.createElement("canvas");
  off.width = Math.max(1, Math.ceil(cw * scale)); off.height = Math.max(1, Math.ceil(ch * scale));
  await page.render({ canvasContext: off.getContext("2d"), viewport: vp }).promise;
  if (doc !== pdfDoc || !canvas.isConnected) return;
  canvas.width = off.width; canvas.height = off.height;
  canvas.getContext("2d").drawImage(off, 0, 0);
  canvas.classList.add("ready");
}
function setFigCur(k) {
  if (k === figCur) return;
  figCur = k;
  if ($("topics").hidden || topicsTab !== "figures") return;
  for (const b of $("figures-list").querySelectorAll(".fig")) b.classList.toggle("on", +b.dataset.k === k);
  $("figures-list").querySelector(`.fig[data-k="${k}"]`)?.scrollIntoView({ block: "nearest" });
}
function figuresFollow(sentIdx) { // while reading: the last caption at or before the sentence being read
  if (topicsTab !== "figures" || $("topics").hidden || !figCache?.length) return;
  let best = -1;
  figCache.forEach((c, k) => { if (c.i <= sentIdx) best = k; });
  setFigCur(best);
}
function figuresFromScroll() {
  if (topicsTab !== "figures" || $("topics").hidden || !figCache?.length || performance.now() - topicJumpAt < 600) return;
  const mark = window.innerHeight * 0.6;
  let best = -1;
  figCache.forEach((c, k) => { const y = captionTop(c); if (y != null && y - window.scrollY <= mark) best = k; });
  setFigCur(best);
}
function captionTop(c) { // document y of a caption
  if (mode === "pdf") { const ln = lines[c.li]; return ln ? pageY(ln.page, ln.rect[1]) : null; }
  const el = mdBlock(c.i);
  return el ? el.getBoundingClientRect().top + window.scrollY : null;
}
$("tab-sections").onclick = () => setTopicsTab("sections");
$("tab-figures").onclick = () => setTopicsTab("figures");
for (const b of $("fig-filter").children) b.onclick = () => { figFilter = b.dataset.f; renderFigures(); };
$("figures-search").addEventListener("input", (e) => { figQuery = e.target.value; renderFigures(); });

// ---------- paper map: the whole document as a thin strip on the right ----------
// Pages, section starts, figures and tables, your highlights and bookmarks, search matches, where the voice is
// reading and the part on screen. Click or drag to go there; hover to see the section and page.
let mapOn = store.get("mapOpen", "1") === "1", mapMarks = null, mapRaf = 0, mapDrag = false;
const pm = $("papermap"), pmCanvas = pm.querySelector("canvas");
function pageY(p, pct) { // document y of a point on a PDF page, pct = % of the page height
  const w = pageEl(p);
  if (!w) return 0;
  const r = w.getBoundingClientRect();
  return r.top + window.scrollY + (pct / 100) * r.height;
}
function sentY(i) {
  const s = sentences[i];
  if (!s) return null;
  if (mode === "pdf") { const ln = lines[s.lineIdx[0]]; return ln ? pageY(ln.page, ln.rect[1]) : null; }
  const r = mdRange(s.start, Math.min(s.start + 1, s.end)).getBoundingClientRect();
  return r.top + window.scrollY;
}
function buildMapMarks() {
  const m = { H: document.documentElement.scrollHeight, pages: [], sections: [], figs: [], hls: [], bms: [], finds: [] };
  if (mode === "pdf") {
    for (const w of viewer.querySelectorAll(".page")) {
      const r = w.getBoundingClientRect();
      m.pages.push({ top: r.top + window.scrollY, h: r.height, p: +w.dataset.page });
    }
  } else if (mdArticle) {
    const r = mdArticle.getBoundingClientRect();
    m.pages.push({ top: r.top + window.scrollY, h: r.height, p: 0 });
  }
  for (const t of topics) {
    if (t.sent < 0) continue;
    const y = mode === "pdf" ? (lines[t.li] ? pageY(lines[t.li].page, lines[t.li].rect[1]) : null)
      : t.el ? t.el.getBoundingClientRect().top + window.scrollY : null;
    if (y != null) m.sections.push({ y, level: t.level, title: topicLabel(t) });
  }
  m.sections.sort((a, b) => a.y - b.y);
  for (const c of docCaptions()) { const y = captionTop(c); if (y != null) m.figs.push({ y, kind: c.kind, name: c.name }); }
  if (mode === "pdf") {
    for (const a of annots) {
      if (!pageVps[a.page]) continue;
      const [x, yy] = a.type === "note" ? a.point : [a.quads[0][0], a.quads[0][3]];
      m.hls.push({ y: pageY(a.page, pdfToPct(a.page, x, yy)[1]), color: a.type === "note" ? "#f59e0b" : a.color });
    }
  }
  for (const { i } of bmList()) { const y = sentY(i); if (y != null) m.bms.push(y); }
  if (findHits.length) {
    const step = Math.max(1, Math.floor(findHits.length / 600)); // enough to show where they cluster
    for (let k = 0; k < findHits.length; k += step) {
      const h = findHits[k];
      const y = mode === "pdf" ? (() => { const ln = lines[lineAt(h[0])]; return ln ? pageY(ln.page, ln.rect[1]) : null; })()
        : mdRange(h[0], h[1]).getBoundingClientRect().top + window.scrollY;
      if (y != null) m.finds.push(y);
    }
  }
  return m;
}
function drawMap() {
  if (mapRaf) return;
  mapRaf = requestAnimationFrame(() => { mapRaf = 0; paintMap(); });
}
function paintMap() {
  if (pm.hidden) return;
  const r = pm.getBoundingClientRect();
  if (!r.height) return;
  const dpr = window.devicePixelRatio || 1;
  const W = Math.round(r.width * dpr), Hc = Math.round(r.height * dpr);
  if (pmCanvas.width !== W || pmCanvas.height !== Hc) { pmCanvas.width = W; pmCanvas.height = Hc; }
  const g = pmCanvas.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, r.width, r.height);
  const m = (mapMarks ??= buildMapMarks());
  const k = r.height / m.H, w = r.width;
  const css = getComputedStyle(document.documentElement);
  const v = (n) => css.getPropertyValue(n).trim();
  const Y = (y) => Math.round(y * k) + 0.5;
  // pages
  g.fillStyle = v("--paper") || "#fff";
  for (const p of m.pages) g.fillRect(3, Y(p.top), w - 6, Math.max(1, p.h * k - (m.pages.length > 1 ? 1 : 0)));
  // section starts
  g.strokeStyle = v("--muted");
  for (const s of m.sections) {
    g.lineWidth = s.level <= 1 ? 2 : 1;
    g.beginPath(); g.moveTo(3, Y(s.y)); g.lineTo(s.level <= 1 ? w - 3 : w * 0.6, Y(s.y)); g.stroke();
  }
  // figures and tables
  for (const f of m.figs) { g.fillStyle = f.kind === "table" ? "#0f766e" : "#2563eb"; g.fillRect(w - 8, Y(f.y) - 2, 5, 5); }
  // highlights and notes
  for (const h of m.hls) { g.fillStyle = h.color; g.fillRect(1, Y(h.y) - 1, 5, 3); }
  // search matches
  g.fillStyle = "rgba(234, 179, 8, .95)";
  for (const y of m.finds) g.fillRect(w * 0.3, Y(y) - 1, w * 0.4, 2);
  // bookmarks
  g.fillStyle = v("--accent");
  for (const y of m.bms) { g.beginPath(); g.moveTo(w, Y(y) - 4); g.lineTo(w - 6, Y(y)); g.lineTo(w, Y(y) + 4); g.fill(); }
  // the part on screen
  const top = window.scrollY * k, h = Math.max(6, window.innerHeight * k);
  g.fillStyle = "rgba(194, 65, 12, .14)";
  g.fillRect(0, top, w, h);
  g.strokeStyle = v("--accent"); g.lineWidth = 1;
  g.strokeRect(0.5, top + 0.5, w - 1, h - 1);
  // where the voice is
  if (litIdx >= 0) {
    const y = sentY(litIdx);
    if (y != null) { g.fillStyle = v("--accent"); g.fillRect(0, Y(y) - 1, w, 3); }
  }
}
function showMap(on) {
  mapOn = on;
  store.set("mapOpen", on ? "1" : "0");
  const vis = on && !!mode;
  pm.hidden = !vis;
  document.body.classList.toggle("map-open", vis);
  $("mapbtn").classList.toggle("on", on);
  $("mapbtn").setAttribute("aria-pressed", on);
  setScrollbarWidth();
  if (zoom === "fit") { applyZoom(); rerenderSoon(); }
  mapMarks = null; drawMap();
}
function setScrollbarWidth() {
  document.documentElement.style.setProperty("--sbw", Math.max(0, window.innerWidth - document.documentElement.clientWidth) + "px");
}
function mapDocY(e) { const r = pm.getBoundingClientRect(); return ((e.clientY - r.top) / r.height) * (mapMarks?.H || document.documentElement.scrollHeight); }
function mapJump(e) { window.scrollTo({ top: mapDocY(e) - window.innerHeight / 2, behavior: "auto" }); }
function mapTip(e) {
  const tip = $("map-tip"), m = mapMarks;
  if (!m) return;
  const y = mapDocY(e), near = (4 / pm.getBoundingClientRect().height) * m.H;
  const fig = m.figs.find((f) => Math.abs(f.y - y) <= near);
  let sec = null;
  for (const s of m.sections) { if (s.y <= y) sec = s; else break; }
  const pg = m.pages.find((p) => y >= p.top && y < p.top + p.h + 18);
  const parts = [fig?.name, sec?.title, pg?.p ? "p. " + pg.p : ""].filter(Boolean);
  if (!parts.length) { tip.hidden = true; return; }
  tip.textContent = parts.join(" · ");
  tip.hidden = false;
  tip.style.top = Math.max(0, e.clientY - pm.getBoundingClientRect().top - 12) + "px";
}
pm.addEventListener("pointerdown", (e) => { mapDrag = true; pm.setPointerCapture(e.pointerId); mapJump(e); e.preventDefault(); });
pm.addEventListener("pointermove", (e) => { if (mapDrag) mapJump(e); mapTip(e); });
pm.addEventListener("pointerup", () => { mapDrag = false; });
pm.addEventListener("pointercancel", () => { mapDrag = false; });
pm.addEventListener("pointerleave", () => { if (!mapDrag) $("map-tip").hidden = true; });
$("mapbtn").onclick = () => showMap(!mapOn);
window.addEventListener("scroll", () => { drawMap(); if (!playing && !$("topics").hidden && topicsTab === "figures") figuresFromScroll(); }, { passive: true });
let mapResizeT = 0;
window.addEventListener("resize", () => { setScrollbarWidth(); clearTimeout(mapResizeT); mapResizeT = setTimeout(() => { mapMarks = null; drawMap(); }, 200); });
new ResizeObserver(() => { mapMarks = null; drawMap(); }).observe(viewer); // zoom, reflow, panels
function sideToolsReady() { // called when a document has loaded
  $("findbtn").hidden = false;
  $("mapbtn").hidden = false;
  showMap(mapOn);
  setTopicsTab(topicsTab);
}

import * as pdfjsLib from "/static/pdfjs/pdf.min.mjs?v=3";
import { renderMarkdown, renderPlainText } from "/static/md.js?v=11";
pdfjsLib.GlobalWorkerOptions.workerSrc = "/static/pdfjs/pdf.worker.min.mjs?v=3";

const $ = (id) => document.getElementById(id);
const viewer = $("viewer"), drop = $("drop"), player = $("player");
const playBtn = $("play"), statusEl = $("status"), nowEl = $("now");
const voiceSel = $("voice"), speedIn = $("speed"), skipCit = $("skipcit");

// ---------- document model ----------
// mode:      "pdf" | "md" | null (nothing open)
// stream:    all readable text, concatenated; sentences are [start, end) offsets into it
// PDF  lines:     {page, text, rect:[l,t,w,h] in % of page, start, end, el}; sentences get lineIdx
// MD   mdNodes:   text nodes of the rendered document with their offset in `stream`
let mode = null, sentences = [], stream = "";
let lines = [], pdfDoc = null, renderObserver = null;
let mdArticle = null, mdLine = null, mdNodes = [], mdNodeStart = new Map();

// ---------- settings (remembered per browser, best effort) ----------
const store = {
  get(k, d) { try { return localStorage.getItem("pr." + k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem("pr." + k, v); } catch {} },
};

// ---------- opening files ----------
const isPdf = (f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);
const isText = (f) => /\.(md|markdown|mdown|txt)$/i.test(f.name) || f.type === "text/markdown" || f.type === "text/plain";

$("file").addEventListener("change", (e) => { if (e.target.files[0]) openFile(e.target.files[0]); e.target.value = ""; });
for (const ev of ["dragover", "dragenter"]) document.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); });
for (const ev of ["dragleave", "drop"]) document.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("over"); });
document.addEventListener("drop", (e) => {
  const f = [...(e.dataTransfer?.files || [])].find((f) => isPdf(f) || isText(f));
  if (f) openFile(f);
});

async function openFile(file) {
  if (isPdf(file)) return openDoc(file.name, () => openPdf(file));
  const md = /\.(md|markdown|mdown)$/i.test(file.name) || file.type === "text/markdown";
  const text = await file.text();
  return openDoc(file.name, () => openText(text, md ? "md" : "text"));
}

async function openDoc(name, load) {
  stop();
  $("filename").textContent = name;
  renderObserver?.disconnect();
  renderObserver = null;
  pdfDoc = null; lines = []; mdArticle = mdLine = null; mdNodes = []; mdNodeStart = new Map();
  await load();
  window.scrollTo(0, 0);
  player.classList.add("on");
  $("zoombar").hidden = false;
  applyZoom();
  cur = 0;
  updateStatus();
  nowEl.innerHTML = '<span class="hint">Click any line to start reading from there.</span>';
  if (!sentences.length) nowEl.textContent = mode === "pdf"
    ? "No readable text found (the PDF may be a scanned image)."
    : "No readable text found in this file.";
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
function openText(text, format) {
  mode = "md";
  const html = format === "md" ? renderMarkdown(text) : renderPlainText(text);
  viewer.innerHTML = `<article class="md"><div class="mdline"></div>${html}</article>`;
  mdArticle = viewer.querySelector("article.md");
  mdLine = mdArticle.querySelector(".mdline");
  mdArticle.addEventListener("click", onMarkdownClick);
  buildMarkdownSentences();
}

async function openPdf(file) {
  mode = "pdf";
  viewer.innerHTML = '<p class="hint"><span class="spin"></span> Reading PDF…</p>';
  pdfDoc = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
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
    const overlay = document.createElement("div");
    overlay.className = "overlay";
    wrap.append(overlay);
    viewer.append(wrap);
    renderObserver.observe(wrap);

    for (const ln of extractLines(await page.getTextContent(), vp)) {
      ln.page = p;
      const el = document.createElement("div");
      el.className = "ln";
      const [l, t, w, h] = ln.rect;
      Object.assign(el.style, { left: l + "%", top: t + "%", width: w + "%", height: h + "%" });
      const idx = lines.length;
      el.addEventListener("click", () => playFrom(sentenceOfLine(idx)));
      overlay.append(el);
      ln.el = el;
      lines.push(ln);
    }
  }
  buildSentences();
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

function pageWidthPx() { return zoom === "fit" ? window.innerWidth - 32 : BASE_W * zoom; }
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
function extractLines(content, vp) {
  const out = [];
  let ln = null;
  const flush = () => {
    if (ln && ln.text.trim()) {
      const [x1, y1, x2, y2] = vp.convertToViewportRectangle([ln.x0, ln.y - ln.h * 0.28, ln.x1, ln.y + ln.h * 0.9]);
      const l = Math.min(x1, x2), t = Math.min(y1, y2);
      ln.rect = [(l / vp.width) * 100, (t / vp.height) * 100, (Math.abs(x2 - x1) / vp.width) * 100, (Math.abs(y2 - y1) / vp.height) * 100];
      ln.text = ln.text.replace(/\s+/g, " ").trim();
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
      const newLine = !ln || Math.abs(y - ln.y) > h * 0.5 || x < ln.x1 - h * 2 || x > ln.x1 + h * 4;
      if (newLine) { flush(); ln = { text: "", x0: x, x1: x, y, h }; }
      const gap = x - ln.x1;
      if (ln.text && gap > h * 0.12 && !/\s$/.test(ln.text) && !/^\s/.test(it.str)) ln.text += " ";
      ln.text += it.str;
      ln.x1 = Math.max(ln.x1, x + it.width);
      ln.h = Math.max(ln.h, h);
    } else if (ln && it.str.length) {
      ln.text += " ";
    }
    if (it.hasEOL) flush();
  }
  flush();
  return out;
}

// ---------- sentences ----------
const ABBR = /(?:\bet al|\be\.g|\bi\.e|\bcf|\bvs|\bFigs?|\bEqs?|\bTab|\bSec|\bRefs?|\bNo|\bvol|\bpp|\bDr|\bMr|\bMs|\bresp|\bapprox|\bincl|\bal|\b[A-Z])\.$/;
const MAXLEN = 320;

function buildSentences() {
  stream = "";
  const cuts = new Set([0]);
  lines.forEach((ln, i) => {
    const prev = lines[i - 1];
    if (prev) {
      const samePage = prev.page === ln.page;
      const gap = samePage ? prev.y - ln.y : 0; // PDF y grows upwards
      const fontJump = Math.abs(ln.h - prev.h) / prev.h > 0.2;           // heading <-> body text
      const paraBreak = samePage && gap > Math.max(prev.h, ln.h) * 1.9;  // blank space between blocks
      if (paraBreak || fontJump) cuts.add(stream.length + 1);
      if (/[A-Za-z]-$/.test(stream) && /^[a-z]/.test(ln.text)) stream = stream.slice(0, -1); // re-join hyphenated words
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
  let m;
  while ((m = re.exec(stream))) {
    if (m[1] === "." && ABBR.test(stream.slice(Math.max(0, m.index - 7), m.index + 1))) continue;
    if (/[a-z]/.test(stream[re.lastIndex] || "")) continue;
    cuts.add(re.lastIndex);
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

function speakable(s) {
  let t = stream.slice(s.start, s.end);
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

function keyFor(i) { return `${i}|${voiceSel.value}|${speedIn.value}|${skipCit.checked}`; }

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

async function playFrom(i) {
  if (!sentences.length) return;
  i = Math.max(0, Math.min(i, sentences.length - 1));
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
    for (let k = 1; k <= 2 && i + k < sentences.length; k++) getAudio(i + k); // prefetch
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
  if (!sentences.length) return;
  if (playing) { playing = false; token++; audio.pause(); setPlayIcon(); return; }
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
    if (mode === "pdf") for (const j of s.lineIdx) lines[j].el.classList.add("sent");
    else {
      mdSentRange = mdRange(s.start, s.end);
      CSS.highlights?.set("pr-sent", new Highlight(mdSentRange));
    }
  }
  if (mode === "pdf") highlightPdfLine(s, pos);
  else highlightMdLine(s, pos);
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
  trimCache();
  if (playing) playFrom(cur);
}
voiceSel.onchange = settingsChanged;
speedIn.onchange = settingsChanged;
speedIn.oninput = () => ($("speedv").textContent = (+speedIn.value).toFixed(2) + "×");
skipCit.onchange = settingsChanged;

document.addEventListener("keydown", (e) => {
  if (e.target.matches?.("input, select, textarea") || !mode || document.querySelector("dialog[open]") || !$("setup").hidden) return;
  // Zoom: + / - / 0 / W, and Ctrl +/- / Ctrl 0 zoom the paper rather than the whole app.
  const k = e.key;
  if (k === "+" || k === "=") { e.preventDefault(); return stepZoom(1); }
  if (k === "-" || k === "_") { e.preventDefault(); return stepZoom(-1); }
  if (k === "0") { e.preventDefault(); return setZoom(1); }
  if ((k === "w" || k === "W") && !e.ctrlKey && !e.metaKey) { e.preventDefault(); return setZoom(zoom === "fit" ? 1 : "fit"); }
  if (!sentences.length) return;
  if (e.code === "Space") { e.preventDefault(); togglePlay(); }
  else if (e.code === "ArrowRight") { e.preventDefault(); playFrom(cur + 1); }
  else if (e.code === "ArrowLeft") { e.preventDefault(); playFrom(cur - 1); }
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
    } else {
      const text = await cr.text();
      await openDoc(meta.name, () => openText(text, meta.format));
    }
    let note = null;
    if (meta.start_at && sentences.length) {
      const i = findSentence(meta.start_at);
      if (i >= 0) goTo(i);
      else note = `Couldn't find "${meta.start_at}" in the document; starting from the top.`;
    }
    ackDoc(id, { sentences: sentences.length, error: note });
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
  };
}
{
  const id = new URLSearchParams(location.search).get("doc");
  if (id) {
    history.replaceState(null, "", isAppWindow ? "/?app=1" : "/");
    loadPushedDoc(id);
  }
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

// ---------- updates: tell the user when a newer release is out (they download it themselves) ----------
function showVersion(v) { for (const el of document.querySelectorAll(".app-ver")) el.textContent = v; }
async function checkUpdate(force) {
  const r = await fetch(`/api/update${force ? "?force=1" : ""}`);
  const u = await r.json();
  showVersion(u.current);
  if (u.newer) {
    $("update-ver").textContent = u.latest;
    if (force || store.get("updateHidden") !== u.latest) $("updatebar").hidden = false;
  }
  return u;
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

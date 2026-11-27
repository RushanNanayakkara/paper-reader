// Small, dependency-free Markdown -> HTML renderer for reading documents aloud.
// Covers what papers and notes typically use: headings, paragraphs, emphasis, links,
// lists (nested, ordered, task lists), block quotes, tables, code, math blocks, rules.
// Raw HTML in the source is shown as text (escaped), never executed.
// Elements marked .noread are displayed but skipped by the reader.

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const RE = {
  blank: /^\s*$/,
  fence: /^ {0,3}(`{3,}|~{3,})/,
  heading: /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/,
  hr: /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/,
  quote: /^ {0,3}>\s?(.*)$/,
  item: /^(\s*)([-*+]|\d{1,9}[.)])(\s+)(.*)$/,
  tableSep: /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/,
  math: /^\s*\$\$/,
};

const indentOf = (l) => l.match(/^\s*/)[0].replace(/\t/g, "    ").length;

export function renderMarkdown(src) {
  src = src.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  src = src.replace(/^---\n[\s\S]*?\n(?:---|\.\.\.)\n/, ""); // YAML front matter
  src = src.replace(/<!--[\s\S]*?-->/g, "");                 // HTML comments
  return blocks(src.split("\n"));
}

// Plain text: blank lines separate paragraphs; single line breaks are treated as wrapping
// (common when text is copied out of a PDF), except lines that start a bullet or numbered item.
export function renderPlainText(src) {
  src = src.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const ITEM = /^\s*([-*•–·]|\(?\d{1,3}[.)])\s+/;
  const paras = [];
  for (const block of src.split(/\n\s*\n/)) {
    let curr = null;
    for (const raw of block.split("\n")) {
      const line = raw.trim();
      if (!line) continue;
      if (!curr || ITEM.test(raw)) { curr = [line]; paras.push(curr); continue; }
      const prev = curr[curr.length - 1];
      if (/[A-Za-z]-$/.test(prev) && /^[a-z]/.test(line)) curr[curr.length - 1] = prev.slice(0, -1) + line; // re-join hyphenation
      else curr.push(line);
    }
  }
  return paras.map((p) => `<p>${esc(p.join(" "))}</p>`).join("");
}

function isTableStart(lines, i) {
  return lines[i].includes("|") && i + 1 < lines.length && lines[i + 1].includes("-") && RE.tableSep.test(lines[i + 1]);
}

function startsBlock(lines, i) {
  const l = lines[i];
  return RE.fence.test(l) || RE.heading.test(l) || RE.hr.test(l) || RE.quote.test(l) ||
    RE.item.test(l) || RE.math.test(l) || isTableStart(lines, i);
}

function blocks(lines) {
  let out = "", i = 0, m;
  while (i < lines.length) {
    const line = lines[i];
    if (RE.blank.test(line)) { i++; continue; }

    if ((m = line.match(RE.fence))) {
      const fence = m[1], body = [];
      i++;
      while (i < lines.length && !lines[i].trimStart().startsWith(fence)) body.push(lines[i++]);
      i++;
      out += `<pre class="noread"><code>${esc(body.join("\n"))}</code></pre>`;
      continue;
    }

    if (RE.math.test(line)) {
      const body = [line], t = line.trim();
      i++;
      if (!(t.length > 4 && t.endsWith("$$"))) {
        while (i < lines.length && !lines[i].includes("$$")) body.push(lines[i++]);
        if (i < lines.length) body.push(lines[i++]);
      }
      out += `<div class="math noread">${esc(body.join("\n"))}</div>`;
      continue;
    }

    if ((m = line.match(RE.heading))) {
      const n = m[1].length;
      out += `<h${n}>${inline(m[2])}</h${n}>`;
      i++;
      continue;
    }

    if (RE.hr.test(line)) { out += "<hr>"; i++; continue; }

    if (RE.quote.test(line)) {
      const body = [];
      while (i < lines.length) {
        const q = lines[i].match(RE.quote);
        if (q) body.push(q[1]);
        else if (!RE.blank.test(lines[i]) && body.length && !RE.blank.test(body[body.length - 1])) body.push(lines[i]); // lazy continuation
        else break;
        i++;
      }
      out += `<blockquote>${blocks(body)}</blockquote>`;
      continue;
    }

    if (RE.item.test(line)) {
      const [html, next] = list(lines, i);
      out += html;
      i = next;
      continue;
    }

    if (isTableStart(lines, i)) {
      const [html, next] = table(lines, i);
      out += html;
      i = next;
      continue;
    }

    const para = [line.trimStart()];
    i++;
    while (i < lines.length && !RE.blank.test(lines[i]) && !startsBlock(lines, i)) para.push(lines[i++].trimStart());
    out += `<p>${inline(para.join("\n"))}</p>`;
  }
  return out;
}

function list(lines, i) {
  const first = lines[i].match(RE.item);
  const base = indentOf(lines[i]);
  const ordered = /\d/.test(first[2]);
  const items = [];
  let cur = null, sawBlank = false, loose = false;

  while (i < lines.length) {
    const l = lines[i];
    const m = l.match(RE.item);
    if (m && indentOf(l) === base) {
      if (/\d/.test(m[2]) !== ordered) break; // a different kind of list starts here
      if (cur && sawBlank) loose = true;
      cur = { lines: [m[4]], contentIndent: m[1].length + m[2].length + m[3].length };
      items.push(cur);
      sawBlank = false;
      i++;
      continue;
    }
    if (m && indentOf(l) < base) break;
    if (RE.blank.test(l)) {
      let j = i + 1;
      while (j < lines.length && RE.blank.test(lines[j])) j++;
      if (j >= lines.length) break;
      const nl = lines[j];
      if (indentOf(nl) > base || (RE.item.test(nl) && indentOf(nl) === base)) { cur.lines.push(""); sawBlank = true; i++; continue; }
      break;
    }
    if (indentOf(l) > base) {
      const strip = Math.min(indentOf(l), cur.contentIndent);
      cur.lines.push(l.replace(/\t/g, "    ").slice(strip));
      i++;
      continue;
    }
    if (!sawBlank && !startsBlock(lines, i)) { cur.lines.push(l.trim()); i++; continue; } // lazy continuation
    break;
  }

  const tag = ordered ? "ol" : "ul";
  const start = ordered ? parseInt(first[2], 10) : 1;
  let html = `<${tag}${ordered && start !== 1 ? ` start="${start}"` : ""}>`;
  for (const it of items) {
    let task = "";
    const t = it.lines[0].match(/^\[([ xX])\]\s+(.*)$/);
    if (t) { task = `<span class="task noread">${t[1] === " " ? "☐" : "☑"}</span> `; it.lines[0] = t[2]; }
    let inner = blocks(it.lines);
    if (!loose) inner = inner.replace(/^<p>([\s\S]*?)<\/p>/, "$1");
    html += `<li>${task}${inner}</li>`;
  }
  return [html + `</${tag}>`, i];
}

function table(lines, i) {
  const row = (l) => {
    let s = l.trim();
    if (s.startsWith("|")) s = s.slice(1);
    if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
    return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
  };
  const head = row(lines[i]);
  const aligns = row(lines[i + 1]).map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : ""));
  const al = (k) => (aligns[k] ? ` style="text-align:${aligns[k]}"` : "");
  i += 2;
  let html = "<thead><tr>" + head.map((c, k) => `<th${al(k)}>${inline(c)}</th>`).join("") + "</tr></thead><tbody>";
  while (i < lines.length && !RE.blank.test(lines[i]) && lines[i].includes("|")) {
    const r = row(lines[i++]);
    html += "<tr>" + head.map((_, k) => `<td${al(k)}>${inline(r[k] ?? "")}</td>`).join("") + "</tr>";
  }
  return [`<div class="table-wrap"><table>${html}</tbody></table></div>`, i];
}

function inline(s) {
  // Finished HTML is parked behind placeholders so the emphasis rules below can't touch it
  // (e.g. the underscores in target="_blank" or in a URL).
  const codes = [];
  const keep = (html) => { codes.push(html); return `\u0000${codes.length - 1}\u0000`; };
  s = s.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_, __, c) => keep(`<code>${esc(c.trim())}</code>`));
  s = esc(s);
  s = s.replace(/\\([\\`*_{}\[\]()#+\-.!|~$])/g, (_, c) => `\u0001${c.charCodeAt(0)}\u0001`); // backslash escapes
  const href = (u) => (/^\s*(javascript|data|vbscript):/i.test(u) ? "#" : u);
  const URL_ = String.raw`((?:[^()\s]|\([^()\s]*\))+)`; // allows one level of (parentheses) inside URLs
  s = s.replace(new RegExp(String.raw`!\[([^\]]*)\]\(` + URL_ + String.raw`(?:\s+&quot;.*?&quot;)?\)`, "g"), (_, alt) => keep(`<span class="img noread">[image${alt ? ": " + alt : ""}]</span>`));
  s = s.replace(/\[\^([^\]]+)\]/g, (_, n) => keep(`<sup class="noread">[${n}]</sup>`));
  s = s.replace(new RegExp(String.raw`\[([^\]]+)\]\(` + URL_ + String.raw`(?:\s+&quot;.*?&quot;)?\)`, "g"), (_, t, u) => keep(`<a href="${href(u)}" target="_blank" rel="noopener">`) + t + "</a>");
  s = s.replace(/&lt;(https?:\/\/[^\s&]+(?:&amp;[^\s&]+)*)&gt;/g, (_, u) => keep(`<a href="${u}" target="_blank" rel="noopener">${u}</a>`));
  s = s.replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "<strong>$2</strong>");
  s = s.replace(/(^|[^\w*])\*(?=\S)([\s\S]*?\S)\*(?!\*)/g, "$1<em>$2</em>");
  s = s.replace(/(^|[^\w_])_(?=\S)([\s\S]*?\S)_(?!\w)/g, "$1<em>$2</em>");
  s = s.replace(/~~(?=\S)([\s\S]*?\S)~~/g, "<del>$1</del>");
  s = s.replace(/ {2,}\n/g, "<br>").replace(/\\\n/g, "<br>").replace(/\n/g, " ");
  s = s.replace(/\u0001(\d+)\u0001/g, (_, c) => esc(String.fromCharCode(+c)));
  s = s.replace(/\u0000(\d+)\u0000/g, (_, k) => codes[+k]);
  return s;
}

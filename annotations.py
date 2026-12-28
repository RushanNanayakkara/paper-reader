"""Write Paper Reader's highlights and notes into a copy of a PDF as standard PDF annotations.

Highlights become /Highlight annotations and notes become /Text ("sticky note") annotations, each with
an appearance stream, so they look the same in Acrobat, Edge/Chrome, Firefox, Preview, Zotero...
Coordinates arrive in PDF user space (what PDF.js reports), so page rotation and crop boxes need no
special handling here.
"""
import io
import math
import time

from pypdf import PdfReader, PdfWriter
from pypdf.generic import (ArrayObject, BooleanObject, DecodedStreamObject, DictionaryObject, FloatObject, NameObject,
                           NumberObject, TextStringObject)

MAX_ITEMS = 5000
MAX_QUADS = 400
NOTE_SIZE = 20.0  # points


class ExportError(ValueError):
    pass


def _num(v) -> float:
    f = float(v)
    if not math.isfinite(f) or abs(f) > 1e6:
        raise ExportError("bad coordinate")
    return f


def _color(hex_color: str):
    h = (hex_color or "").lstrip("#")
    if len(h) != 6:
        h = "ffd400"
    try:
        return tuple(int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))
    except ValueError:
        return (1.0, 0.83, 0.0)


def _arr(values) -> ArrayObject:
    return ArrayObject(FloatObject(round(v, 3)) for v in values)


def _pdf_date() -> str:
    return time.strftime("D:%Y%m%d%H%M%S", time.gmtime()) + "Z"


def _appearance(writer: PdfWriter, bbox, content: str, alpha: float | None = None, multiply: bool = False):
    stream = DecodedStreamObject()
    stream.set_data(content.encode("latin-1"))
    stream.update({
        NameObject("/Type"): NameObject("/XObject"),
        NameObject("/Subtype"): NameObject("/Form"),
        NameObject("/BBox"): _arr(bbox),
    })
    if alpha is not None or multiply:
        gs = DictionaryObject({NameObject("/Type"): NameObject("/ExtGState")})
        if alpha is not None:
            gs[NameObject("/ca")] = FloatObject(alpha)
        if multiply:
            gs[NameObject("/BM")] = NameObject("/Multiply")
        stream[NameObject("/Resources")] = DictionaryObject({
            NameObject("/ExtGState"): DictionaryObject({NameObject("/GS0"): gs})})
    return writer._add_object(stream)  # streams must be indirect objects


def _common(item: dict, subtype: str, rect, rgb) -> DictionaryObject:
    annot = DictionaryObject({
        NameObject("/Type"): NameObject("/Annot"),
        NameObject("/Subtype"): NameObject(subtype),
        NameObject("/Rect"): _arr(rect),
        NameObject("/C"): _arr(rgb),
        NameObject("/F"): NumberObject(4),  # print
        NameObject("/M"): TextStringObject(_pdf_date()),
        NameObject("/NM"): TextStringObject("paper-reader-" + str(item.get("id", ""))[:64]),
    })
    if item.get("by"):  # made by an agent: other readers show this as the author
        annot[NameObject("/T")] = TextStringObject(str(item["by"])[:60])
    comment = str(item.get("comment") or "").strip()
    if comment:
        annot[NameObject("/Contents")] = TextStringObject(comment[:20000])
    return annot


def _highlight(writer: PdfWriter, item: dict):
    quads = item.get("quads") or []
    if not quads or len(quads) > MAX_QUADS:
        raise ExportError("bad highlight")
    boxes = []
    for q in quads:
        x1, y1, x2, y2 = (_num(v) for v in q)
        boxes.append((min(x1, x2), min(y1, y2), max(x1, x2), max(y1, y2)))
    rect = (min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes))
    rgb = _color(item.get("color"))
    qp = []
    for l, b, r, t in boxes:  # upper-left, upper-right, lower-left, lower-right (what viewers expect)
        qp += [l, t, r, t, l, b, r, b]
    annot = _common(item, "/Highlight", rect, rgb)
    annot[NameObject("/QuadPoints")] = _arr(qp)
    annot[NameObject("/CA")] = FloatObject(0.5)
    body = "/GS0 gs {:.3f} {:.3f} {:.3f} rg\n".format(*rgb)
    body += "".join(f"{l:.3f} {b:.3f} {r - l:.3f} {t - b:.3f} re f\n" for l, b, r, t in boxes)
    ap = _appearance(writer, rect, body, alpha=0.5, multiply=True)
    annot[NameObject("/AP")] = DictionaryObject({NameObject("/N"): ap})
    return annot


def _note(writer: PdfWriter, item: dict):
    x, y = (_num(v) for v in (item.get("point") or [None, None]))
    s = NOTE_SIZE
    rect = (x, y - s, x + s, y)
    rgb = _color(item.get("color"))
    annot = _common(item, "/Text", rect, rgb)
    annot[NameObject("/Name")] = NameObject("/Comment")
    annot[NameObject("/Open")] = BooleanObject(False)
    annot[NameObject("/F")] = NumberObject(4 | 8 | 16)  # print, no zoom, no rotate (like other readers' notes)
    # A speech-bubble icon: coloured rounded square with three text lines.
    l, b = x, y - s
    body = (
        "{r:.3f} {g:.3f} {b_:.3f} rg 0.25 0.25 0.25 RG 0.8 w\n"
        "{x0:.3f} {y0:.3f} {w:.3f} {h:.3f} re B\n"
        "0.25 0.25 0.25 RG 1 w\n"
    ).format(r=rgb[0], g=rgb[1], b_=rgb[2], x0=l + 1, y0=b + 4, w=s - 2, h=s - 5)
    for i, frac in enumerate((0.75, 0.55, 0.35)):
        yy = b + 4 + (s - 5) * frac
        body += f"{l + 4:.3f} {yy:.3f} m {l + s - (8 if i == 2 else 4):.3f} {yy:.3f} l S\n"
    body += f"{l + 4:.3f} {b + 4:.3f} m {l + 4:.3f} {b + 0.5:.3f} l {l + 8:.3f} {b + 4:.3f} l h f\n"
    ap = _appearance(writer, rect, body)
    annot[NameObject("/AP")] = DictionaryObject({NameObject("/N"): ap})
    return annot


def export_pdf(pdf: bytes, items: list) -> bytes:
    if not isinstance(items, list) or len(items) > MAX_ITEMS:
        raise ExportError("too many annotations")
    try:
        reader = PdfReader(io.BytesIO(pdf))
        if reader.is_encrypted:
            reader.decrypt("")  # opens without a password; otherwise pypdf raises below
        writer = PdfWriter(clone_from=reader)
    except Exception as e:
        raise ExportError(f"couldn't read this PDF ({e.__class__.__name__})") from e
    n = len(writer.pages)
    for item in items:
        if not isinstance(item, dict):
            continue
        try:
            page = int(item.get("page", 0)) - 1
        except (TypeError, ValueError):
            continue
        if not 0 <= page < n:
            continue
        kind = item.get("type")
        if kind == "highlight":
            annot = _highlight(writer, item)
        elif kind == "note":
            annot = _note(writer, item)
        else:
            continue
        writer.add_annotation(page_number=page, annotation=annot)
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()

"""Turn an uploaded PDF / PNG / JPEG into numbered text lines. Everything runs on this machine.

Each PDF page uses its text layer when it has one, otherwise local OCR. File type comes from the bytes,
never from the name. The returned text is UNTRUSTED document content.
"""
from __future__ import annotations

import hashlib
import io
import logging
import math
import re
import threading
from dataclasses import dataclass, field
from functools import lru_cache
from typing import Optional

MAX_BYTES = 5 * 1024 * 1024
MAX_PAGES = 10
MAX_IMAGE_PIXELS = 40_000_000   # refuse decompression bombs before decoding
RENDER_PIXELS = 6_000_000       # cap for one rendered page
RENDER_DPI = 200
MIN_TEXT_LAYER_CHARS = 20       # fewer letters/digits than this: treat the page as a scan
MAX_LINE_CHARS = 400
MAX_LINES = 2000

# PDFium is not thread-safe and OCR is CPU-heavy: one document at a time.
_ENGINE_LOCK = threading.RLock()


class DocumentRejected(ValueError):
    """The file cannot be read safely. The message is safe to show to the user."""


@dataclass(frozen=True)
class Line:
    page: int
    line: int
    text: str
    source: str                     # "text" (PDF text layer) or "ocr"
    score: Optional[float] = None   # OCR recognition score; None for a text layer


@dataclass(frozen=True)
class Document:
    sha256: str
    kind: str
    n_pages: int
    ocr_pages: tuple[int, ...]
    lines: tuple[Line, ...]
    raw: bytes = field(repr=False)


def sniff(raw: bytes) -> str:
    if b"%PDF-" in raw[:1024]:
        return "pdf"
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if raw.startswith(b"\xff\xd8\xff"):
        return "jpeg"
    raise DocumentRejected("Unsupported file: upload a PDF, PNG or JPEG")


@lru_cache(maxsize=1)
def _ocr_engine():
    from rapidocr import RapidOCR  # heavy import: only when a scan is actually read
    logging.getLogger("RapidOCR").setLevel(logging.WARNING)
    return RapidOCR()


def ocr_image(image) -> list[tuple[str, float]]:
    """Rows of text in reading order. Boxes on the same row (label | value) are joined."""
    import numpy as np
    rgb = np.array(image.convert("RGB"))
    with _ENGINE_LOCK:
        out = _ocr_engine()(rgb[:, :, ::-1])
    if out is None or out.boxes is None or not out.txts:
        return []
    boxes = []
    for box, text, score in zip(out.boxes, out.txts, out.scores):
        ys, xs = [float(p[1]) for p in box], [float(p[0]) for p in box]
        boxes.append((sum(ys) / len(ys), max(ys) - min(ys), min(xs), str(text), float(score)))
    boxes.sort(key=lambda b: b[0])
    rows: list[list[tuple]] = []
    for b in boxes:
        if rows and abs(b[0] - rows[-1][0][0]) < 0.5 * min(b[1], rows[-1][0][1]):
            rows[-1].append(b)
        else:
            rows.append([b])
    # a row is only as reliable as its weakest box
    return [(" ".join(b[3] for b in sorted(r, key=lambda b: b[2])), min(b[4] for b in r)) for r in rows]


def _open_pdf(raw: bytes):
    import pypdfium2 as pdfium
    try:
        pdf = pdfium.PdfDocument(raw)
    except pdfium.PdfiumError as e:
        if "password" in str(e).lower():
            raise DocumentRejected("Password-protected PDF: upload an unlocked copy") from e
        raise DocumentRejected("The PDF is damaged or not a valid PDF") from e
    if len(pdf) == 0:
        raise DocumentRejected("The PDF has no pages")
    if len(pdf) > MAX_PAGES:
        n = len(pdf)
        pdf.close()
        raise DocumentRejected(f"The PDF has {n} pages; the limit is {MAX_PAGES}")
    return pdf


def _render(page):
    w, h = page.get_size()
    if not (w > 0 and h > 0):
        raise DocumentRejected("The PDF contains a page with no size")
    return page.render(scale=min(RENDER_DPI / 72, math.sqrt(RENDER_PIXELS / (w * h)))).to_pil()


def _open_image(raw: bytes):
    from PIL import Image, ImageOps
    try:
        img = Image.open(io.BytesIO(raw), formats=("PNG", "JPEG"))
        if img.width * img.height > MAX_IMAGE_PIXELS:
            raise DocumentRejected("The image is too large (limit: 40 megapixels)")
        img = ImageOps.exif_transpose(img).convert("RGB")
    except DocumentRejected:
        raise
    except Exception as e:  # Pillow raises many types on corrupt input
        raise DocumentRejected("The image is damaged or cannot be decoded") from e
    if img.width * img.height > RENDER_PIXELS:
        k = math.sqrt(RENDER_PIXELS / (img.width * img.height))
        img = img.resize((int(img.width * k), int(img.height * k)))
    return img


def _clean(text: str) -> str:
    return re.sub(r"\s+", " ", "".join(c if c.isprintable() else " " for c in text)).strip()[:MAX_LINE_CHARS]


def read_document(raw: bytes) -> Document:
    if not raw:
        raise DocumentRejected("The file is empty")
    if len(raw) > MAX_BYTES:
        raise DocumentRejected("The file is too large (limit: 5 MB)")
    kind = sniff(raw)
    lines: list[Line] = []
    ocr_pages: list[int] = []

    def add(page_no: int, rows, source: str) -> None:
        n = 0
        for text, score in rows:
            text = _clean(text)
            if text:
                n += 1
                lines.append(Line(page_no, n, text, source, score))

    with _ENGINE_LOCK:
        if kind == "pdf":
            pdf = _open_pdf(raw)
            try:
                for i in range(len(pdf)):
                    page = pdf[i]
                    layer = page.get_textpage().get_text_range()
                    if sum(c.isalnum() for c in layer) >= MIN_TEXT_LAYER_CHARS:
                        add(i + 1, [(t, None) for t in re.split(r"[\r\n]+", layer)], "text")
                    else:
                        ocr_pages.append(i + 1)
                        add(i + 1, ocr_image(_render(page)), "ocr")
                n_pages = len(pdf)
            finally:
                pdf.close()
        else:
            n_pages, ocr_pages = 1, [1]
            add(1, ocr_image(_open_image(raw)), "ocr")
    if not lines:
        raise DocumentRejected("No readable text was found in this file")
    if len(lines) > MAX_LINES:
        raise DocumentRejected("The document has too much text to be a supporting note")
    return Document(hashlib.sha256(raw).hexdigest(), kind, n_pages, tuple(ocr_pages), tuple(lines), raw)


def visible_rows(doc: Document, page_no: int) -> list[str]:
    """What a person sees on a PDF page (rendered, then OCR): used to expose hidden text layers."""
    with _ENGINE_LOCK:
        pdf = _open_pdf(doc.raw)
        try:
            return [t for t, _ in ocr_image(_render(pdf[page_no - 1]))]
        finally:
            pdf.close()

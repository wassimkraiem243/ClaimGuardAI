"""Find the passages of one document that answer a question: BM25, fused with local embeddings when available."""
from __future__ import annotations

import math
import re
from collections import Counter
from dataclasses import dataclass
from typing import Optional

from .extractor import looks_like_instruction
from .reader import Document

WINDOW, STEP = 3, 2
_STOP = set("a an and are as at be by did do does for from had has have how in is it of on or that the this to was "
            "were what when where which who why with document report note".split())


@dataclass(frozen=True)
class Passage:
    id: str
    page: int
    first_line: int
    last_line: int
    text: str


def tokens(text: str) -> list[str]:
    out = []
    for w in re.findall(r"[a-z0-9]+(?:-[a-z0-9]+)*", text.lower()):
        if w not in _STOP:
            out.append(w[:-1] if len(w) > 4 and w.endswith("s") else w)
    return out


def passages(doc: Document) -> list[Passage]:
    """Overlapping three-line windows that never cross a page. Instruction-like lines are left out."""
    out: list[Passage] = []
    for page in range(1, doc.n_pages + 1):
        lines = [ln for ln in doc.lines if ln.page == page and not looks_like_instruction(ln.text)]
        for i in range(0, len(lines), STEP):
            win = lines[i:i + WINDOW]
            if i and len(win) <= WINDOW - STEP:
                break  # already covered by the previous window
            out.append(Passage(f"P{len(out) + 1}", page, win[0].line, win[-1].line, "\n".join(w.text for w in win)))
    return out


def bm25(question: str, ps: list[Passage], k1: float = 1.5, b: float = 0.75) -> list[float]:
    docs = [Counter(tokens(p.text)) for p in ps]
    avg = (sum(sum(d.values()) for d in docs) / len(docs)) or 1.0
    q = set(tokens(question))
    df = {t: sum(t in d for d in docs) for t in q}
    scores = []
    for d in docs:
        n = sum(d.values())
        scores.append(sum(math.log(1 + (len(docs) - df[t] + 0.5) / (df[t] + 0.5)) * d[t] * (k1 + 1)
                          / (d[t] + k1 * (1 - b + b * n / avg)) for t in q if d[t]))
    return scores


def _cosine(a: list[float], b: list[float]) -> float:
    na, nb = math.sqrt(sum(x * x for x in a)), math.sqrt(sum(x * x for x in b))
    return sum(x * y for x, y in zip(a, b)) / (na * nb) if na and nb else 0.0


def rank(question: str, ps: list[Passage], vectors: Optional[list[list[float]]] = None,
         q_vector: Optional[list[float]] = None, top_k: int = 3, min_cosine: float = 0.55) -> list[Passage]:
    """Reciprocal-rank fusion. Returns nothing when neither signal finds a relevant passage."""
    if not ps:
        return []
    fused: Counter = Counter()

    def vote(scores, floor):
        order = [i for i in sorted(range(len(ps)), key=lambda i: -scores[i]) if scores[i] > floor]
        for r, i in enumerate(order):
            fused[i] += 1 / (60 + r)

    vote(bm25(question, ps), 0.0)
    if vectors and q_vector:
        vote([_cosine(q_vector, v) for v in vectors], min_cosine)
    return [ps[i] for i, _ in fused.most_common(top_k)]

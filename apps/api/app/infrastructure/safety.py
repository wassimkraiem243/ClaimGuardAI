"""Prompt / response guards: block obvious clinical-advice patterns in LLM output."""
import re

# A tuple, not a generator: a generator is empty after its first use and the filter would then accept everything.
_CLINICAL_PATTERNS = tuple(
    re.compile(p, re.I)
    for p in (
        r"\b(take|stop|start|increase|decrease)\s+((the|this|your|their|his|her)\s+)?(medication|medicine|dose|dosage)\b",
        r"\btake\s+\d+(\.\d+)?\s*(mg|ml|mcg|g|tablets?|pills?)\b",
        r"\bpatient should\s+(take|use|avoid|stop|start)\b",
        r"\bprescrib(e|ed|ing)\b",
        # Claims talk about "the diagnosis code" all the time: only making a diagnosis is clinical.
        r"\bdiagnosed with\b|\bdiagnose\s+(the|this|a)\s+patient\b",
        r"\b(suggests?|indicates?|confirms?|likely|probable|possible)\s+(a\s+|the\s+)?diagnosis of\b",
        r"\b(chemotherapy|radiation therapy|surgical intervention)\b",
    )
)

_DISCLAIMER = (
    " This is an administrative pre-submission check only — not medical advice."
)


def contains_clinical_advice(text: str) -> bool:
    return any(p.search(text) for p in _CLINICAL_PATTERNS)


def guard_analysis_fields(parsed: dict) -> dict:
    """Strip or neutralize fields that look like clinical advice; never fail the HTTP request."""
    out = dict(parsed)
    for key in ("explanation", "suggestedFix", "falsePositiveReasoning"):
        val = out.get(key)
        if isinstance(val, str) and contains_clinical_advice(val):
            out[key] = (
                "Administrative validation note only: refer to payer policy and a licensed reviewer. "
                "Automated clinical-style wording was suppressed."
                + _DISCLAIMER
            )
    return out

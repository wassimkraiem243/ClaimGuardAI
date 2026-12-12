"""The filter that keeps medical advice out of AI-written text."""
import pytest

from app.infrastructure.safety import contains_clinical_advice, guard_analysis_fields

ADVICE = [
    "The patient should take 20mg daily",
    "Increase the dose to twice a day",
    "You should stop your medication",
    "Prescribe antibiotics for one week",
    "The patient was diagnosed with diabetes",
    "These results suggest a diagnosis of asthma",
    "Consider chemotherapy",
]
ADMINISTRATIVE = [
    "The diagnosis code is missing from the claim",
    "Verify the diagnosis against the source record",
    "You should use the service code from the catalogue",
    "You should avoid submitting the same line twice",
    "Request the authorization reference before submission",
]


def test_filter_still_works_after_many_calls():
    assert all(contains_clinical_advice(ADVICE[0]) for _ in range(50))


@pytest.mark.parametrize("text", ADVICE)
def test_medical_advice_is_detected(text):
    assert contains_clinical_advice(text)


@pytest.mark.parametrize("text", ADMINISTRATIVE)
def test_normal_claim_wording_is_kept(text):
    assert not contains_clinical_advice(text)


def test_only_the_unsafe_field_is_replaced():
    for _ in range(5):
        out = guard_analysis_fields({"explanation": ADVICE[1], "suggestedFix": ADMINISTRATIVE[0]})
        assert "suppressed" in out["explanation"] and out["suggestedFix"] == ADMINISTRATIVE[0]

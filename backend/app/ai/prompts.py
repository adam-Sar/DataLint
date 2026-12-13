"""Prompt construction for the AI reasoning layer.

The prompt carries a bounded, structured context:
finding summaries plus a small slice of the profile metrics. It never embeds raw dataset rows. The expected
response shape is a Pydantic model that the provider must
materialize; free-form text output is rejected.
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field

from app.ai.types import HypothesisCategory

# Maximum payload size in characters; the service truncates any
# single field that would push the prompt past this budget. The

DEFAULT_PROMPT_CHAR_BUDGET: int = 8_000


class InterpretationHypothesisSchema(BaseModel):
    """Structured hypothesis returned by the LLM provider."""

    category: HypothesisCategory
    summary: str = Field(min_length=1, max_length=500)
    affected_columns: list[str] = Field(default_factory=list)
    supporting_finding_ids: list[str] = Field(default_factory=list)
    confidence: float = Field(ge=0.0, le=1.0)


class InterpretationResponseSchema(BaseModel):
    """Pydantic response model the LLM provider must populate."""

    summary: str = Field(min_length=1, max_length=2000)
    overall_confidence: float = Field(ge=0.0, le=1.0)
    hypotheses: list[InterpretationHypothesisSchema] = Field(default_factory=list, max_length=10)


def build_interpretation_prompt(
    *,
    dataset_name: str,
    profile_id: str,
    score: float | None,
    grade: str | None,
    findings: list[dict[str, Any]],
    column_summaries: list[dict[str, Any]] | None = None,
) -> str:
    """Return the deterministic prompt the LLM provider receives."""

    header = (
        "You are a senior data quality engineer. Read the dataset profile context\n"
        "and findings below and produce an insightful, common-sense engineering\n"
        "interpretation. Reason critically about each column's real-world semantic\n"
        "role (e.g. free-text titles/descriptions and unique IDs naturally have high\n"
        "distinct rates and should NOT be described as problems or collapsed into 'Other').\n"
        "Distinguish true defects (nulls, sentinels, corruption, duplicates, outliers)\n"
        "from benign/expected cardinality signals, citing supporting finding_ids.\n"
        "Return JSON matching InterpretationResponseSchema under 2000 characters.\n"
    )
    context_lines = [
        f"dataset_name: {dataset_name}",
        f"profile_id: {profile_id}",
        f"current_score: {score if score is not None else 'unknown'}",
        f"current_grade: {grade if grade is not None else 'unknown'}",
        f"finding_count: {len(findings)}",
    ]
    if column_summaries:
        context_lines.append("columns:")
        for col in column_summaries[:30]:
            context_lines.append(
                "  - name={name} type={physical_type} null_rate={null_rate} "
                "distinct_rate={distinct_rate} str_mean_len={mean_len} top_values={top}".format(
                    name=col.get("name", ""),
                    physical_type=col.get("physical_type", ""),
                    null_rate=col.get("null_rate"),
                    distinct_rate=col.get("distinct_rate"),
                    mean_len=col.get("mean_len"),
                    top=col.get("top_values"),
                )
            )
    if findings:
        context_lines.append("findings:")
        for item in findings:
            context_lines.append(
                "  - id={finding_id} kind={kind} severity={severity} "
                "column={column} value={value} threshold={threshold} "
                "summary={summary}".format(
                    finding_id=item.get("finding_id", "n/a"),
                    kind=item.get("kind", "n/a"),
                    severity=item.get("severity", "n/a"),
                    column=item.get("column") or "<dataset>",
                    value=item.get("value", "n/a"),
                    threshold=item.get("threshold", "n/a"),
                    summary=item.get("summary", ""),
                )
            )
    return header + "\n".join(context_lines)


__all__ = [
    "DEFAULT_PROMPT_CHAR_BUDGET",
    "InterpretationHypothesisSchema",
    "InterpretationResponseSchema",
    "build_interpretation_prompt",
]

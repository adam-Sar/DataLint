"""Deterministic recommendation rule engine.

Maps persisted findings into concrete, dry-run-validatable recommendations
(with multiple actionable alternatives where appropriate) and calibrated
confidence scores.
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from typing import Any, Final
from uuid import UUID

from app.detection.types import Finding, FindingKind, FindingSeverity
from app.recommendations.types import (
    RECOMMENDATION_FORMULA_VERSION,
    OperationKind,
    Recommendation,
    RecommendationKind,
    RecommendationOperation,
    RecommendationRun,
    RecommendationSeverity,
)
from app.scoring.formula import confidence_for
from app.scoring.types import FindingConfidence

SEVERITY_WEIGHTS: Final[dict[RecommendationSeverity, int]] = {
    RecommendationSeverity.CRITICAL: 100,
    RecommendationSeverity.HIGH: 75,
    RecommendationSeverity.MEDIUM: 45,
    RecommendationSeverity.LOW: 20,
    RecommendationSeverity.INFO: 5,
}

_KIND_MAP: Final[dict[FindingKind, RecommendationKind]] = {
    FindingKind.MISSINGNESS: RecommendationKind.MISSINGNESS_TREATMENT,
    FindingKind.DUPLICATES: RecommendationKind.DUPLICATE_REMOVAL,
    FindingKind.INVALID_VALUES: RecommendationKind.DATA_QUALITY_FIX,
    FindingKind.OUTLIER: RecommendationKind.OUTLIER_TREATMENT,
    FindingKind.CARDINALITY: RecommendationKind.CARDINALITY_REDUCTION,
}

_SEVERITY_MAP: Final[dict[FindingSeverity, RecommendationSeverity]] = {
    FindingSeverity.CRITICAL: RecommendationSeverity.CRITICAL,
    FindingSeverity.HIGH: RecommendationSeverity.HIGH,
    FindingSeverity.MEDIUM: RecommendationSeverity.MEDIUM,
    FindingSeverity.LOW: RecommendationSeverity.LOW,
    FindingSeverity.INFO: RecommendationSeverity.INFO,
}

MISSING_DROP_VALUE_THRESHOLD: Final[float] = 0.80
MISSING_DROP_SEVERITIES: Final[frozenset[RecommendationSeverity]] = frozenset(
    {RecommendationSeverity.CRITICAL}
)
OUTLIER_CAP_SEVERITIES: Final[frozenset[RecommendationSeverity]] = frozenset(
    {
        RecommendationSeverity.CRITICAL,
        RecommendationSeverity.HIGH,
        RecommendationSeverity.MEDIUM,
    }
)

_NUMERIC_METRICS: Final[frozenset[str]] = frozenset(
    {"mean", "median", "std", "min", "max", "sum"}
)


def _supporting_ids(finding: Finding) -> tuple[UUID, ...]:
    return (finding.id,) if finding.id is not None else ()


def _recommendation_severity_for(finding: Finding) -> RecommendationSeverity:
    severity = finding.severity
    if isinstance(severity, FindingSeverity):
        return _SEVERITY_MAP[severity]
    return _SEVERITY_MAP[FindingSeverity(str(severity))]  # type: ignore[unreachable]


def _confidence(finding: Finding) -> FindingConfidence:
    return confidence_for(finding)


def _calibrated_confidence(confidence: FindingConfidence) -> float:
    """Combine detection and data-error confidences without collapsing to single digits."""

    det = max(0.0, min(1.0, confidence.detection_confidence))
    err = max(0.0, min(1.0, confidence.data_error_confidence))
    if det >= 0.999 and err >= 0.999:
        return 1.0
    if det <= 0.0:
        return round(max(0.35, 0.50 * err), 4)
    blended = 0.50 * det + 0.50 * err
    return round(max(0.55, min(1.0, blended)), 4)


def _impute_strategy(finding: Finding) -> str:
    physical_type = str(finding.details.get("physical_type") or "").lower()
    if any(tok in physical_type for tok in ("int", "float", "decimal")):
        return "median"
    metric = (finding.metric or "").lower()
    if metric in _NUMERIC_METRICS:
        return "mean"
    return "mode"


def _priority_for(severity: RecommendationSeverity, confidence_value: float) -> int:
    base = SEVERITY_WEIGHTS[severity]
    bounded_confidence = max(0.0, min(1.0, confidence_value))
    return round(base * bounded_confidence)


def _build_missingness_recommendations(
    finding: Finding,
    *,
    confidence_value: float,
    priority: int,
) -> tuple[Recommendation, ...]:
    severity = _recommendation_severity_for(finding)
    column = finding.column_name or "<dataset>"
    strategy = _impute_strategy(finding)

    impute_rec = Recommendation(
        kind=RecommendationKind.MISSINGNESS_TREATMENT,
        severity=severity,
        title=f"Impute missing values in '{column}' ({strategy})",
        rationale=(
            f"Column '{column}' has a null rate of {finding.value:.1%}, exceeding the "
            f"threshold ({finding.threshold:.1%}). Fill NULL values using '{strategy}' "
            "to preserve row coverage."
        ),
        affected_columns=(column,),
        supporting_finding_ids=_supporting_ids(finding),
        confidence=confidence_value,
        priority=priority,
        operation=RecommendationOperation(
            kind=OperationKind.IMPUTE_MISSING,
            params={"column": column, "strategy": strategy},
        ),
    )

    if severity in MISSING_DROP_SEVERITIES or finding.value >= MISSING_DROP_VALUE_THRESHOLD:
        drop_rec = Recommendation(
            kind=RecommendationKind.MISSINGNESS_TREATMENT,
            severity=severity,
            title=f"Drop sparse column '{column}'",
            rationale=(
                f"Column '{column}' has a null rate of {finding.value:.1%}, above the "
                f"safe threshold ({MISSING_DROP_VALUE_THRESHOLD:.0%}). Drop the column "
                "if downstream consumers do not depend on it."
            ),
            affected_columns=(column,),
            supporting_finding_ids=_supporting_ids(finding),
            confidence=confidence_value,
            priority=priority,
            operation=RecommendationOperation(
                kind=OperationKind.DROP_COLUMN,
                params={"column": column, "strategy": "drop"},
            ),
        )
        if finding.value < 0.95:
            return (drop_rec, impute_rec)
        return (drop_rec,)

    if finding.value <= 0.35:
        filter_rec = Recommendation(
            kind=RecommendationKind.MISSINGNESS_TREATMENT,
            severity=severity,
            title=f"Drop rows where '{column}' is null",
            rationale=(
                f"Column '{column}' has {finding.value:.1%} missing values. If '{column}' "
                "is required, remove rows where it is NULL instead of imputing."
            ),
            affected_columns=(column,),
            supporting_finding_ids=_supporting_ids(finding),
            confidence=round(max(0.50, confidence_value - 0.05), 4),
            priority=max(1, priority - 5),
            operation=RecommendationOperation(
                kind=OperationKind.FILTER_ROWS,
                params={
                    "filters": [{"column": column, "op": "is_null"}],
                    "action": "remove",
                },
            ),
        )
        return (impute_rec, filter_rec)

    return (impute_rec,)


def _build_duplicates_recommendations(
    finding: Finding,
    *,
    confidence_value: float,
    priority: int,
) -> tuple[Recommendation, ...]:
    severity = _recommendation_severity_for(finding)
    if finding.column_name:
        col = finding.column_name
        return (
            Recommendation(
                kind=RecommendationKind.DUPLICATE_REMOVAL,
                severity=severity,
                title=f"Deduplicate rows by '{col}'",
                rationale=(
                    f"Duplicate values detected in '{col}' ({finding.value:.2%}). "
                    f"Keep the first record per unique '{col}' value if '{col}' should be unique."
                ),
                affected_columns=(col,),
                supporting_finding_ids=_supporting_ids(finding),
                confidence=confidence_value,
                priority=priority,
                operation=RecommendationOperation(
                    kind=OperationKind.DROP_DUPLICATES,
                    params={
                        "subset_columns": [col],
                        "scope": "column_subset",
                        "keep": "first",
                    },
                ),
            ),
        )
    if finding.value <= 0.0:
        return ()
    return (
        Recommendation(
            kind=RecommendationKind.DUPLICATE_REMOVAL,
            severity=severity,
            title="Drop exact duplicate rows",
            rationale=(
                f"Duplicate rate of {finding.value:.1%} exceeds the configured threshold "
                f"({finding.threshold:.1%}). Remove duplicate rows while keeping the first occurrence."
            ),
            affected_columns=("<dataset>",),
            supporting_finding_ids=_supporting_ids(finding),
            confidence=confidence_value,
            priority=priority,
            operation=RecommendationOperation(
                kind=OperationKind.DROP_DUPLICATES,
                params={"scope": "exact_rows", "keep": "first"},
            ),
        ),
    )


def _build_invalid_values_recommendations(
    finding: Finding,
    *,
    confidence_value: float,
    priority: int,
) -> tuple[Recommendation, ...]:
    severity = _recommendation_severity_for(finding)
    column = finding.column_name or "<dataset>"
    sentinels = finding.details.get("sentinels") or []

    out: list[Recommendation] = []
    if isinstance(sentinels, list) and sentinels:
        mapping: dict[str, Any] = {}
        for item in sentinels:
            if isinstance(item, dict) and "value" in item:
                mapping[str(item["value"])] = None
        if mapping:
            out.append(
                Recommendation(
                    kind=RecommendationKind.DATA_QUALITY_FIX,
                    severity=severity,
                    title=f"Replace placeholder strings with NULL in '{column}'",
                    rationale=(
                        f"Column '{column}' contains sentinel placeholders "
                        f"({', '.join(repr(k) for k in list(mapping)[:4])}). Replace them with proper NULLs."
                    ),
                    affected_columns=(column,),
                    supporting_finding_ids=_supporting_ids(finding),
                    confidence=confidence_value,
                    priority=priority,
                    operation=RecommendationOperation(
                        kind=OperationKind.REPLACE_VALUES,
                        params={"column": column, "mapping": mapping, "case_sensitive": False},
                    ),
                )
            )

    out.append(
        Recommendation(
            kind=RecommendationKind.DATA_QUALITY_FIX,
            severity=severity,
            title=f"Normalize & cast column '{column}'",
            rationale=(
                f"Column '{column}' reports {finding.value:.2f} invalid placeholder signal "
                f"above threshold ({finding.threshold:.2f}). Clean sentinels and cast column type."
            ),
            affected_columns=(column,),
            supporting_finding_ids=_supporting_ids(finding),
            confidence=confidence_value if not out else round(max(0.50, confidence_value - 0.05), 4),
            priority=priority if not out else max(1, priority - 5),
            operation=RecommendationOperation(
                kind=OperationKind.CAST_TYPE,
                params={"column": column, "reason": "invalid_values"},
            ),
        )
    )
    return tuple(out)


def _build_outlier_recommendations(
    finding: Finding,
    *,
    confidence_value: float,
    priority: int,
) -> tuple[Recommendation, ...]:
    severity = _recommendation_severity_for(finding)
    column = finding.column_name or "<dataset>"
    if severity in OUTLIER_CAP_SEVERITIES:
        raw_upper = finding.details.get("p99")
        if raw_upper is None:
            raw_upper = finding.details.get("max_value")
        cap_value = float(raw_upper) if raw_upper is not None else float(finding.threshold)
        raw_lower = finding.details.get("p01")
        params: dict[str, Any] = {
            "column": column,
            "upper": cap_value,
            "threshold": cap_value,
        }
        if raw_lower is not None:
            params["lower"] = float(raw_lower)

        cap_rec = Recommendation(
            kind=RecommendationKind.OUTLIER_TREATMENT,
            severity=severity,
            title=f"Cap outliers in '{column}' at {cap_value:g}",
            rationale=(
                f"Column '{column}' has an outlier skew signal of {finding.value:.2f} "
                f"(above {finding.threshold:.2f}). Winsorize values beyond {cap_value:g} "
                "to stabilize numeric aggregates without dropping rows."
            ),
            affected_columns=(column,),
            supporting_finding_ids=_supporting_ids(finding),
            confidence=confidence_value,
            priority=priority,
            operation=RecommendationOperation(
                kind=OperationKind.CAP_OUTLIERS,
                params=params,
            ),
        )
        if finding.details.get("p99") is not None:
            remove_rec = Recommendation(
                kind=RecommendationKind.OUTLIER_TREATMENT,
                severity=severity,
                title=f"Filter extreme upper outliers in '{column}' (> {cap_value:g})",
                rationale=(
                    f"Remove rows where '{column}' exceeds the 99th percentile ({cap_value:g}) "
                    "if extreme tail entries represent invalid measurements."
                ),
                affected_columns=(column,),
                supporting_finding_ids=_supporting_ids(finding),
                confidence=round(max(0.50, confidence_value - 0.06), 4),
                priority=max(1, priority - 6),
                operation=RecommendationOperation(
                    kind=OperationKind.FILTER_ROWS,
                    params={
                        "filters": [{"column": column, "op": "gt", "value": cap_value}],
                        "action": "remove",
                    },
                ),
            )
            return (cap_rec, remove_rec)
        return (cap_rec,)

    return (
        Recommendation(
            kind=RecommendationKind.OUTLIER_TREATMENT,
            severity=severity,
            title=f"Review mild outliers in '{column}'",
            rationale=(
                f"Column '{column}' has a mild outlier signal ({finding.value:.4f}). "
                "Review distribution before deciding whether to cap."
            ),
            affected_columns=(column,),
            supporting_finding_ids=_supporting_ids(finding),
            confidence=confidence_value,
            priority=priority,
            operation=RecommendationOperation(
                kind=OperationKind.REVIEW,
                params={"column": column, "reason": "mild_outliers"},
            ),
        ),
    )


_PROSE_COLUMN_NAMES: Final[frozenset[str]] = frozenset(
    {
        "title",
        "headline",
        "description",
        "desc",
        "summary",
        "notes",
        "note",
        "comment",
        "comments",
        "body",
        "text",
        "content",
        "message",
        "bio",
        "address",
        "street",
        "city",
        "town",
        "state",
        "province",
        "country",
        "zip",
        "postal_code",
        "company",
        "organization",
        "first_name",
        "last_name",
        "full_name",
        "name",
        "phone",
        "phone_1",
        "phone_2",
        "mobile",
        "website",
        "domain",
        "url",
        "link",
        "slug",
        "email",
        "uuid",
        "index",
        "sku",
        "code",
    }
)


def _looks_like_identifier(column: str, finding: Finding) -> bool:
    if finding.details.get("is_free_text"):
        return True
    mean_len = finding.details.get("mean_length")
    if isinstance(mean_len, (int, float)) and mean_len >= 18.0:
        return True

    distinct_count = finding.details.get("distinct_count")
    non_null_count = finding.details.get("non_null_count")
    normalized = re.sub(r"[\s\-]+", "_", column.strip().lower())
    is_prose_or_key = normalized in _PROSE_COLUMN_NAMES or normalized.endswith(
        (
            "_id",
            "_uuid",
            "_key",
            "email",
            "_title",
            "_description",
            "_notes",
            "_text",
            "_summary",
            "_name",
            "_city",
            "_company",
            "_phone",
            "_address",
            "_website",
            "_url",
        )
    )
    if is_prose_or_key:
        return True
    if isinstance(distinct_count, (int, float)) and distinct_count >= 100:
        return True
    if (
        isinstance(distinct_count, (int, float))
        and isinstance(non_null_count, (int, float))
        and non_null_count > 0
    ):
        ratio = distinct_count / non_null_count
        if ratio >= 0.60:
            return True
    return False


def _build_cardinality_recommendations(
    finding: Finding,
    *,
    confidence_value: float,
    priority: int,
) -> tuple[Recommendation, ...]:
    severity = _recommendation_severity_for(finding)
    column = finding.column_name or "<dataset>"
    distinct_count = finding.details.get("distinct_count")
    non_null_count = finding.details.get("non_null_count")

    if _looks_like_identifier(column, finding):
        return (
            Recommendation(
                kind=RecommendationKind.CARDINALITY_REDUCTION,
                severity=severity,
                title=f"Review unique / identifier column '{column}'",
                rationale=(
                    f"Column '{column}' has mostly unique values ({int(distinct_count or 0)}/"
                    f"{int(non_null_count or 0)}). Verify it is a key before modifying."
                ),
                affected_columns=(column,),
                supporting_finding_ids=_supporting_ids(finding),
                confidence=confidence_value,
                priority=priority,
                operation=RecommendationOperation(
                    kind=OperationKind.REVIEW,
                    params={"column": column, "reason": "high_cardinality_identifier_or_key"},
                ),
            ),
        )

    group_rec = Recommendation(
        kind=RecommendationKind.CARDINALITY_REDUCTION,
        severity=severity,
        title=f"Group rare categories in '{column}'",
        rationale=(
            f"Column '{column}' has high categorical spread ({finding.value:.1%}). "
            "Group values occurring fewer than 5 times into 'Other' to reduce noise."
        ),
        affected_columns=(column,),
        supporting_finding_ids=_supporting_ids(finding),
        confidence=confidence_value,
        priority=priority,
        operation=RecommendationOperation(
            kind=OperationKind.GROUP_RARE_CATEGORICAL,
            params={"column": column, "min_count": 5, "bucket_label": "Other"},
        ),
    )

    physical_type = str(finding.details.get("physical_type") or "").lower()
    if "str" in physical_type or "utf8" in physical_type or not physical_type:
        norm_rec = Recommendation(
            kind=RecommendationKind.SCHEMA_NORMALIZATION,
            severity=severity,
            title=f"Trim & normalize text casing in '{column}'",
            rationale=(
                f"Trim leading/trailing spaces and normalize whitespace/casing in '{column}' "
                "to merge accidental categorical duplicates."
            ),
            affected_columns=(column,),
            supporting_finding_ids=_supporting_ids(finding),
            confidence=round(max(0.50, confidence_value - 0.04), 4),
            priority=max(1, priority - 4),
            operation=RecommendationOperation(
                kind=OperationKind.NORMALIZE_TEXT,
                params={"column": column, "trim": True, "case": "none", "collapse_whitespace": True},
            ),
        )
        return (group_rec, norm_rec)

    return (group_rec,)


def build_recommendations(finding: Finding) -> tuple[Recommendation, ...]:
    """Build one or more deterministic actionable recommendations for a finding."""

    confidence = _confidence(finding)
    severity = _recommendation_severity_for(finding)
    confidence_value = _calibrated_confidence(confidence)
    priority = _priority_for(severity, confidence_value)
    kind = finding.kind
    if isinstance(kind, str):
        kind = FindingKind(kind)
    if kind is FindingKind.MISSINGNESS:
        return _build_missingness_recommendations(
            finding, confidence_value=confidence_value, priority=priority
        )
    if kind is FindingKind.DUPLICATES:
        return _build_duplicates_recommendations(
            finding, confidence_value=confidence_value, priority=priority
        )
    if kind is FindingKind.INVALID_VALUES:
        return _build_invalid_values_recommendations(
            finding, confidence_value=confidence_value, priority=priority
        )
    if kind is FindingKind.OUTLIER:
        return _build_outlier_recommendations(
            finding, confidence_value=confidence_value, priority=priority
        )
    if kind is FindingKind.CARDINALITY:
        return _build_cardinality_recommendations(
            finding, confidence_value=confidence_value, priority=priority
        )
    return (  # type: ignore[unreachable]
        Recommendation(
            kind=RecommendationKind.PIPELINE_REVIEW,
            severity=severity,
            title="Review unsupported finding",
            rationale=f"Finding kind '{finding.kind}' is not supported by the rule engine.",
            affected_columns=(finding.column_name or "<dataset>",),
            supporting_finding_ids=_supporting_ids(finding),
            confidence=confidence_value,
            priority=priority,
            operation=RecommendationOperation(
                kind=OperationKind.REVIEW,
                params={"reason": "unsupported_finding_kind"},
            ),
        ),
    )


def build_recommendation(finding: Finding) -> Recommendation:
    """Build the primary deterministic recommendation for one finding."""

    return build_recommendations(finding)[0]


def compute_recommendation_run(
    *,
    dataset_id: object,
    profile_id: object,
    findings: Iterable[Finding],
    max_recommendations: int | None = None,
) -> RecommendationRun:
    """Run the deterministic rule engine over an immutable finding batch."""

    materialised = tuple(findings)
    recommendations: list[Recommendation] = []
    by_kind: dict[str, int] = {}
    by_severity: dict[str, int] = {}
    for finding in materialised:
        for rec in build_recommendations(finding):
            recommendations.append(rec)
            kind_value = rec.kind.value if hasattr(rec.kind, "value") else str(rec.kind)
            by_kind[kind_value] = by_kind.get(kind_value, 0) + 1
            severity_value = rec.severity.value if hasattr(rec.severity, "value") else str(rec.severity)
            by_severity[severity_value] = by_severity.get(severity_value, 0) + 1
    if max_recommendations is not None and len(recommendations) > max_recommendations:
        recommendations.sort(key=lambda item: (-item.priority, item.title))
        recommendations = recommendations[:max_recommendations]
    return RecommendationRun(
        dataset_id=dataset_id,  # type: ignore[arg-type]
        profile_id=profile_id,  # type: ignore[arg-type]
        recommendations=tuple(recommendations),
        recommendation_count=len(recommendations),
        by_kind=by_kind,
        by_severity=by_severity,
        formula_version=RECOMMENDATION_FORMULA_VERSION,
    )


__all__ = [
    "MISSING_DROP_SEVERITIES",
    "MISSING_DROP_VALUE_THRESHOLD",
    "OUTLIER_CAP_SEVERITIES",
    "SEVERITY_WEIGHTS",
    "build_recommendation",
    "build_recommendations",
    "compute_recommendation_run",
]

"""Threshold-driven quality detectors over profile metrics."""

from __future__ import annotations

from collections.abc import Iterable

from app.detection.types import (
    DetectorResult,
    Finding,
    FindingKind,
    FindingSeverity,
)
from app.profiling.types import (
    ColumnProfileResult,
    DatasetProfileResult,
    DatasetVersionProfile,
)


def _severity_for_missingness(rate: float, threshold: float) -> FindingSeverity:
    """Bucket the missingness rate into a deterministic severity band."""

    if rate >= 0.80:
        return FindingSeverity.CRITICAL
    if rate >= 0.40:
        return FindingSeverity.HIGH
    if rate >= 0.10:
        return FindingSeverity.MEDIUM
    if rate >= threshold:
        return FindingSeverity.LOW
    return FindingSeverity.INFO


def missingness_detector(
    columns: Iterable[ColumnProfileResult],
    *,
    threshold: float,
) -> DetectorResult:
    """Flag columns whose null rate exceeds the configured threshold.

 The threshold comes from ``Settings.profile_null_threshold`` (default
 0.5). Empty samples (``sample_size == 0``) are skipped.
 """

    findings: list[Finding] = []
    for column in columns:
        if column.sample_size == 0:
            continue
        rate = column.null_rate
        if rate < threshold:
            continue
        findings.append(
            Finding(
                kind=FindingKind.MISSINGNESS,
                severity=_severity_for_missingness(rate, threshold),
                column_name=column.name,
                metric="null_rate",
                value=rate,
                threshold=threshold,
                description=(
                    f"Column '{column.name}' has {column.null_count} null values "
                    f"({rate:.1%}) which is above the threshold "
                    f"({threshold:.1%})."
                ),
                details={
                    "null_count": column.null_count,
                    "non_null_count": column.non_null_count,
                    "sample_size": column.sample_size,
                    "physical_type": column.physical_type,
                },
            )
        )
    return DetectorResult(kind=FindingKind.MISSINGNESS, findings=tuple(findings))


_PROSE_OR_ID_TOKENS: Final[frozenset[str]] = frozenset(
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
    }
)


def _is_prose_or_text_column(column: ColumnProfileResult) -> bool:
    mean_len = column.string_length.mean_length
    max_len = column.string_length.max_length
    if mean_len is not None and mean_len >= 18.0:
        return True
    if max_len is not None and max_len >= 60:
        return True
    if column.distinct_count >= 100:
        return True
    normalized = column.name.strip().lower().replace("-", "_").replace(" ", "_")
    if normalized in _PROSE_OR_ID_TOKENS:
        return True
    return any(
        normalized.endswith(f"_{tok}")
        for tok in (
            "id",
            "title",
            "description",
            "notes",
            "text",
            "summary",
            "body",
            "comment",
            "address",
            "url",
            "name",
            "city",
            "company",
            "phone",
            "website",
        )
    )


def _cardinality_severity(
    distinct_rate: float,
    sample_size: int,
    *,
    is_free_text: bool = False,
) -> FindingSeverity:
    """Map a high-cardinality column to a severity band."""

    if is_free_text or sample_size < 100:
        return FindingSeverity.INFO
    if distinct_rate >= 0.95:
        return FindingSeverity.HIGH
    if distinct_rate >= 0.8:
        return FindingSeverity.MEDIUM
    return FindingSeverity.LOW


def cardinality_detector(
    columns: Iterable[ColumnProfileResult],
) -> DetectorResult:
    """Flag high-cardinality string columns (rare categories) and likely unique keys."""

    findings: list[Finding] = []
    for column in columns:
        if column.sample_size == 0 or column.non_null_count == 0:
            continue
        rate = column.distinct_count / column.non_null_count
        is_string_like = "str" in column.physical_type.lower() or "utf8" in column.physical_type.lower()
        is_free_text = is_string_like and _is_prose_or_text_column(column)
        noisy_categorical = (
            is_string_like and not is_free_text and column.distinct_count >= 25 and rate >= 0.35
        )
        if rate < 0.8 and not noisy_categorical:
            continue
        threshold = 0.8 if rate >= 0.8 else 0.35
        note = (
            "free-form text or unique identifier; leave distinct values intact rather than grouping into 'Other'."
            if is_free_text
            else "it may be a primary key, free-form text, or contain rare categories."
        )
        findings.append(
            Finding(
                kind=FindingKind.CARDINALITY,
                severity=_cardinality_severity(rate, column.sample_size, is_free_text=is_free_text),
                column_name=column.name,
                metric="distinct_rate",
                value=rate,
                threshold=threshold,
                description=(
                    f"Column '{column.name}' has {column.distinct_count} distinct "
                    f"values across {column.non_null_count} non-null rows "
                    f"({rate:.1%}); {note}"
                ),
                details={
                    "distinct_count": column.distinct_count,
                    "non_null_count": column.non_null_count,
                    "physical_type": column.physical_type,
                    "mean_length": column.string_length.mean_length,
                    "is_free_text": is_free_text,
                },
            )
        )
    return DetectorResult(kind=FindingKind.CARDINALITY, findings=tuple(findings))


def duplicates_detector(
    columns: Iterable[ColumnProfileResult],
    *,
    full_row_count: int,
    distinct_count: int,
) -> DetectorResult:
    """Flag when the dataset's distinct-row ratio is low.

 We approximate duplicate rows using the dataset's overall sample
 size and the row count reported in the profile. This is an upper
 bound: it only counts exact duplicates across the sampled frame.
 """

    if full_row_count <= 0 or distinct_count <= 0:
        return DetectorResult(kind=FindingKind.DUPLICATES, findings=())
    duplicate_count = max(full_row_count - distinct_count, 0)
    if duplicate_count == 0:
        return DetectorResult(kind=FindingKind.DUPLICATES, findings=())
    rate = duplicate_count / full_row_count
    if rate < 0.05:
        return DetectorResult(kind=FindingKind.DUPLICATES, findings=())
    severity = (
        FindingSeverity.HIGH
        if rate >= 0.5
        else FindingSeverity.MEDIUM
        if rate >= 0.2
        else FindingSeverity.LOW
    )
    finding = Finding(
        kind=FindingKind.DUPLICATES,
        severity=severity,
        column_name=None,
        metric="duplicate_rate",
        value=rate,
        threshold=0.05,
        description=(
            f"Approximately {duplicate_count} of {full_row_count} rows "
            f"({rate:.1%}) are exact duplicates in the sampled frame."
        ),
        details={
            "duplicate_count": duplicate_count,
            "row_count": full_row_count,
            "distinct_count": distinct_count,
        },
    )
    return DetectorResult(kind=FindingKind.DUPLICATES, findings=(finding,))


def invalid_values_detector(
    columns: Iterable[ColumnProfileResult],
) -> DetectorResult:
    """Flag string columns whose top values include obvious sentinels."""

    sentinels = {"", "n/a", "na", "null", "none", "undefined", "-"}
    findings: list[Finding] = []
    for column in columns:
        if not column.top_values:
            continue
        sentinel_hits: list[dict[str, object]] = []
        for entry in column.top_values:
            if entry.value.lower() in sentinels:
                sentinel_hits.append(
                    {
                        "value": entry.value,
                        "count": entry.count,
                        "frequency": entry.frequency,
                    }
                )
        if not sentinel_hits:
            continue
        findings.append(
            Finding(
                kind=FindingKind.INVALID_VALUES,
                severity=FindingSeverity.MEDIUM,
                column_name=column.name,
                metric="placeholder_top_value_count",
                value=float(len(sentinel_hits)),
                threshold=0.0,
                description=(
                    f"Column '{column.name}' contains placeholder values "
                    f"(e.g. 'N/A', 'null') in its top entries."
                ),
                details={"sentinels": sentinel_hits},
            )
        )
    return DetectorResult(kind=FindingKind.INVALID_VALUES, findings=tuple(findings))


def outlier_detector(
    columns: Iterable[ColumnProfileResult],
) -> DetectorResult:
    """Flag numeric columns where the mean is far from the median."""

    findings: list[Finding] = []
    for column in columns:
        stats = column.numeric
        if stats.min_value is None or stats.max_value is None:
            continue
        if stats.mean_value is None or stats.median_value is None:
            continue
        if stats.std_deviation is None or stats.std_deviation == 0:
            continue
        if abs(stats.median_value) < 1e-9:
            continue
        relative_skew = abs(stats.mean_value - stats.median_value) / (
            abs(stats.median_value) + abs(stats.std_deviation)
        )
        if relative_skew < 0.1:
            continue
        severity = FindingSeverity.HIGH if relative_skew >= 0.5 else FindingSeverity.MEDIUM
        findings.append(
            Finding(
                kind=FindingKind.OUTLIER,
                severity=severity,
                column_name=column.name,
                metric="mean_median_skew",
                value=relative_skew,
                threshold=0.1,
                description=(
                    f"Numeric column '{column.name}' shows a large "
                    f"mean-vs-median skew ({relative_skew:.2f}), which often "
                    f"indicates outliers."
                ),
                details={
                    "mean": stats.mean_value,
                    "median": stats.median_value,
                    "std_deviation": stats.std_deviation,
                    "min_value": stats.min_value,
                    "max_value": stats.max_value,
                    "p01": stats.p01_value,
                    "p99": stats.p99_value,
                },
            )
        )
    return DetectorResult(kind=FindingKind.OUTLIER, findings=tuple(findings))


def _column_views(
    profile: DatasetProfileResult | DatasetVersionProfile,
) -> list[ColumnProfileResult]:
    """Normalise ``profile.columns`` to ``ColumnProfileResult`` views.

 The persisted ``DatasetVersionProfile`` carries a different
 dataclass, but the JSONB ``metrics`` dict on each column has the
 same shape that the in-memory ``_result_to_metrics`` produces, so we
 rebuild the lightweight ``ColumnProfileResult`` here without touching
 the database.
 """
    views: list[ColumnProfileResult] = []
    for column in profile.columns:
        # In-memory ``ColumnProfileResult`` already carries every typed
        # stat; only the persisted ``PersistedColumnProfile`` requires a
        # conversion from the JSONB ``metrics`` dict.
        if isinstance(column, ColumnProfileResult):
            views.append(column)
            continue
        metrics = column.metrics  # type: ignore[union-attr]
        numeric = metrics.get("numeric") if metrics else None
        temporal = metrics.get("temporal") if metrics else None
        string_length = metrics.get("string_length") if metrics else None
        from app.profiling.types import (
            NumericColumnStats,
            StringLengthStats,
            TemporalColumnStats,
            ValueFrequency,
        )

        if numeric is None:
            numeric_stats = NumericColumnStats()
        else:
            numeric_stats = NumericColumnStats(
                min_value=numeric.get("min"),
                max_value=numeric.get("max"),
                mean_value=numeric.get("mean"),
                median_value=numeric.get("median"),
                std_deviation=numeric.get("std"),
                sum_value=numeric.get("sum"),
                p01_value=numeric.get("p01"),
                p99_value=numeric.get("p99"),
            )
        if temporal is None:
            temporal_stats = TemporalColumnStats()
        else:
            temporal_stats = TemporalColumnStats(
                min_value=temporal.get("min"),
                max_value=temporal.get("max"),
            )
        if string_length is None:
            string_stats = StringLengthStats()
        else:
            string_stats = StringLengthStats(
                min_length=string_length.get("min"),
                max_length=string_length.get("max"),
                mean_length=string_length.get("mean"),
            )
        top_values = tuple(
            ValueFrequency(
                value=item["value"],
                count=int(item["count"]),
                frequency=float(item["frequency"]),
            )
            for item in (metrics.get("top_values") or [])
        )
        views.append(
            ColumnProfileResult(
                name=column.name,  # type: ignore[attr-defined]
                ordinal_position=column.ordinal_position,  # type: ignore[attr-defined]
                physical_type=metrics.get("physical_type", "") if metrics else "",
                non_null_count=int(metrics.get("non_null_count", 0)) if metrics else 0,
                null_count=int(metrics.get("null_count", 0)) if metrics else 0,
                null_rate=float(metrics.get("null_rate", 0.0)) if metrics else 0.0,
                distinct_count=int(metrics.get("distinct_count", 0)) if metrics else 0,
                distinct_rate=float(metrics.get("distinct_rate", 0.0)) if metrics else 0.0,
                sample_size=int(metrics.get("sample_size", 0)) if metrics else 0,
                top_values=top_values,
                numeric=numeric_stats,
                temporal=temporal_stats,
                string_length=string_stats,
            )
        )
    return views


def run_all_detectors(
    profile: DatasetProfileResult | DatasetVersionProfile,
    *,
    missingness_threshold: float,
) -> tuple[Finding, ...]:
    """Run every detector against a profile and merge the results."""

    columns = _column_views(profile)
    exact_dups = getattr(profile, "exact_duplicate_count", None)
    distinct_rows = (
        max(profile.sample_size - exact_dups, 0)
        if exact_dups is not None
        else _approx_distinct_row_count(columns)
    )
    detectors: list[DetectorResult] = [
        missingness_detector(columns, threshold=missingness_threshold),
        cardinality_detector(columns),
        duplicates_detector(
            columns,
            full_row_count=profile.sample_size,
            distinct_count=distinct_rows,
        ),
        invalid_values_detector(columns),
        outlier_detector(columns),
    ]
    merged: list[Finding] = []
    for detector in detectors:
        merged.extend(detector.findings)
    return tuple(merged)


def _approx_distinct_row_count(columns: list[ColumnProfileResult]) -> int:
    """Use the smallest non-null distinct count as a row-level proxy.

 This is an upper bound, not a true distinct-row count. With a single
 column we cannot recover exact row uniqueness, but reporting 0 is
 misleading and the downstream ``duplicates_detector`` clamps to
 ``max(row - distinct, 0)``.
 """

    if not columns:
        return 0
    distincts = [c.distinct_count for c in columns if c.sample_size > 0]
    return min(distincts) if distincts else 0

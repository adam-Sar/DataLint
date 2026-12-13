"""Read-only Polars inspection tools and gated recommendation tools for LangGraph."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal
from uuid import UUID

import polars as pl
from langchain_core.tools import BaseTool, StructuredTool
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.db.models.dataset import Dataset, DatasetVersion
from app.db.models.finding import Finding
from app.db.models.profile import ColumnProfile, DatasetProfile
from app.db.models.quality_score import QualityScore
from app.db.models.recommendation import Recommendation
from app.db.models.validation import Validation
from app.db.repositories.datasets import DatasetRepository
from app.db.repositories.findings import FindingRepository
from app.db.repositories.history_comparisons import HistoryComparisonRepository
from app.db.repositories.profiles import ProfileRepository
from app.db.repositories.quality_scores import QualityScoreRepository
from app.db.repositories.recommendations import RecommendationRepository
from app.db.repositories.validations import ValidationRepository
from app.detection.service import DetectionService
from app.history.service import HistoryService
from app.ingestion.readers import CsvMetadataReader, MetadataReaderRegistry, ParquetMetadataReader
from app.ingestion.readers.csv import scan_csv_resilient
from app.ingestion.types import DatasetFormat
from app.ingestion.validators import DatasetFileValidator
from app.profiling.metrics import DatasetProfiler
from app.profiling.service import ProfilingService
from app.recommendations.exceptions import InvalidRecommendationStateError
from app.recommendations.operations import (
    ColumnFilter,
    CrossColumnCheck,
    SqlValidationCheck,
    compile_cross_column_check,
    compile_polars_filter,
    execute_sql_transform,
    json_safe_value,
    validate_filter_columns,
    validate_operation_params,
    validate_safe_sql,
)
from app.recommendations.service import RecommendationService
from app.recommendations.types import (
    OperationKind,
    RecommendationKind,
    RecommendationSeverity,
)
from app.scoring.service import ScoringService
from app.services.dataset_service import DatasetService
from app.storage.files import LocalFileStorage
from app.validation.service import ValidationService, validation_to_dict


@dataclass
class AgentRunAccumulator:
    """Collects side-band metadata produced during one LangGraph turn."""

    tool_events: list[dict[str, str]] = field(default_factory=list)
    proposed_recommendation_ids: list[str] = field(default_factory=list)
    pending_action: dict[str, Any] | None = None

    def record(self, name: str, summary: str) -> None:
        self.tool_events.append({"name": name, "summary": summary})


# ----------------------------------------------------------------------
# Tool argument schemas
# ----------------------------------------------------------------------


class _EmptyArgs(BaseModel):
    pass


class _DatasetLookupArgs(BaseModel):
    dataset_id: str | None = Field(default=None, description="Optional dataset UUID override.")


class _SampleRowsArgs(BaseModel):
    dataset_id: str | None = None
    version_id: str | None = None
    columns: list[str] | None = None
    offset: int = Field(default=0, ge=0)
    limit: int = Field(default=15, ge=1, le=25)


class _ValueDistArgs(BaseModel):
    column: str = Field(min_length=1)
    rare_first: bool = Field(
        default=False,
        description="Set True to inspect the rarest values instead of top values.",
    )
    limit: int = Field(default=15, ge=1, le=30)
    dataset_id: str | None = None
    version_id: str | None = None


class _QuantilesArgs(BaseModel):
    column: str = Field(min_length=1)
    dataset_id: str | None = None
    version_id: str | None = None


class _QueryRowsArgs(BaseModel):
    filters: list[ColumnFilter] = Field(min_length=1)
    limit: int = Field(default=5, ge=1, le=15)
    dataset_id: str | None = None
    version_id: str | None = None


class _CrossColumnArgs(BaseModel):
    left_column: str = Field(min_length=1)
    op: Literal["eq", "neq", "gt", "gte", "lt", "lte"]
    right_column: str = Field(min_length=1)
    limit: int = Field(default=5, ge=1, le=15)
    dataset_id: str | None = None
    version_id: str | None = None


class _CompareVersionsArgs(BaseModel):
    base_version_id: str
    target_version_id: str
    dataset_id: str | None = None


class _RunSqlQueryArgs(BaseModel):
    sql: str = Field(
        min_length=6,
        max_length=4000,
        description="Read-only Polars SQL SELECT or WITH query reading from table `dataset`.",
    )
    limit: int = Field(default=25, ge=1, le=100)
    dataset_id: str | None = None
    version_id: str | None = None


class _ProposeRecommendationArgs(BaseModel):
    title: str = Field(min_length=3, max_length=255)
    rationale: str = Field(min_length=5, max_length=2000)
    severity: Literal["info", "low", "medium", "high", "critical"] = "medium"
    kind: str = Field(
        default="data_quality_fix",
        description=(
            "Category such as missingness_treatment, duplicate_removal, outlier_treatment, "
            "schema_normalization, cardinality_reduction, data_quality_fix, or pipeline_review."
        ),
    )
    operation_kind: Literal[
        "impute_missing",
        "drop_column",
        "drop_duplicates",
        "cap_outliers",
        "cast_type",
        "group_rare_categorical",
        "replace_values",
        "normalize_text",
        "filter_rows",
        "fill_conditional",
        "sql_transform",
        "review",
    ]
    operation_params: dict[str, Any] = Field(default_factory=dict)
    affected_columns: list[str] = Field(default_factory=list)
    validation_checks: list[SqlValidationCheck] | None = Field(
        default=None,
        description=(
            "For sql_transform: 1-3 read-only SELECT/WITH checks against the post-transform `dataset` table "
            "verifying the transform worked (e.g. `{name, sql, expect: 'zero_violations'|'zero_rows'|'non_empty'}`)."
        ),
    )
    expected_columns: list[str] | None = Field(
        default=None,
        description="For sql_transform: optional list of columns expected in the transformed output.",
    )
    expected_row_change: Literal["preserve", "reduce", "expand", "any"] | None = Field(
        default=None,
        description="For sql_transform: whether row count should 'preserve', 'reduce', 'expand', or 'any'.",
    )
    confidence: float | None = Field(
        default=None,
        ge=0.1,
        le=0.99,
        description="Optional calibrated confidence between 0.1 and 0.99 based on evidence.",
    )


class _RecommendationIdArgs(BaseModel):
    recommendation_id: str = Field(min_length=1)


class _ProposeCustomFindingArgs(BaseModel):
    column: str = Field(min_length=1)
    description: str = Field(min_length=5, max_length=1000)
    severity: Literal["info", "low", "medium", "high", "critical"] = "medium"
    kind: Literal["missingness", "duplicates", "invalid_values", "outlier", "cardinality"] = "invalid_values"
    metric: str = Field(default="agent_custom_check", min_length=1, max_length=64)
    filters: list[ColumnFilter] | None = None
    sql_query: str | None = Field(
        default=None,
        description="Optional SELECT/WITH query against `dataset` returning only the offending rows.",
    )


# ----------------------------------------------------------------------
# Helper builders
# ----------------------------------------------------------------------


def _dump(payload: Any) -> str:
    return json.dumps(payload, default=str)


def _load_frame(
    *,
    storage: LocalFileStorage,
    settings: Settings,
    version: DatasetVersion,
    sample_limit: int | None = None,
) -> pl.DataFrame:
    path: Path = storage.path_for(version.storage_key)
    fmt = DatasetFormat(version.format)
    if fmt is DatasetFormat.CSV:
        lazy = scan_csv_resilient(
            path,
            infer_schema_length=settings.csv_infer_schema_length,
        )
    else:
        lazy = pl.scan_parquet(path)
    if sample_limit is not None:
        lazy = lazy.head(sample_limit)
    return lazy.collect()


def build_raw_dataset_dossier(
    session: Session,
    *,
    settings: Settings,
    owner_id: UUID,
    dataset_id: UUID,
    version_id: UUID | None,
    sample_rows_count: int = 25,
) -> str:
    """Build a direct ChatGPT-style plain-text dataset brief (profile + sample rows) for free-form LLM reasoning."""
    dataset = session.scalar(
        select(Dataset).where(Dataset.id == dataset_id, Dataset.owner_id == owner_id)
    )
    if dataset is None:
        return "Dataset not found."
    version = session.get(DatasetVersion, version_id) if version_id else None
    if version is None:
        version = session.scalar(
            select(DatasetVersion)
            .where(DatasetVersion.dataset_id == dataset_id)
            .order_by(DatasetVersion.version_number.desc())
            .limit(1)
        )
    if version is None:
        return "No stored dataset version found."

    storage = LocalFileStorage(settings.storage_path)
    frame = _load_frame(
        storage=storage,
        settings=settings,
        version=version,
        sample_limit=settings.profile_default_sample_rows,
    )
    total_rows = frame.height
    exact_dupes = max(total_rows - frame.unique(maintain_order=False).height, 0) if total_rows else 0

    lines: list[str] = [
        f"Dataset: {dataset.name} (version v{version.version_number})",
        f"Shape: {version.row_count} total row(s), {version.column_count} column(s) (inspecting {total_rows} row(s))",
        f"Exact duplicate rows in inspected frame: {exact_dupes} ({(exact_dupes / max(total_rows, 1)):.1%})",
        "",
        "Columns & Real Statistics:",
    ]

    for col in frame.columns:
        s = frame[col]
        nulls = int(s.null_count())
        non_null = max(total_rows - nulls, 0)
        clean = s.drop_nulls()
        distinct = int(clean.n_unique()) if non_null else 0
        distinct_rate = distinct / max(non_null, 1)
        col_line = (
            f"- `{col}` (dtype={s.dtype}, nulls={nulls}/{total_rows} [{nulls / max(total_rows, 1):.1%}], "
            f"distinct={distinct}/{non_null} [{distinct_rate:.1%}])"
        )
        lines.append(col_line)

        if s.dtype.is_numeric() and clean.len() > 0:
            try:
                neg_count = int((clean < 0).sum())
                zero_count = int((clean == 0).sum())
                lines.append(
                    f"    numeric: min={clean.min()}, p25={clean.quantile(0.25)}, median={clean.median()}, "
                    f"p99={clean.quantile(0.99)}, max={clean.max()}, negatives={neg_count}, zeros={zero_count}"
                )
            except Exception:
                pass
        elif (s.dtype == pl.String or "str" in str(s.dtype).lower()) and clean.len() > 0:
            try:
                str_clean = clean.cast(pl.String, strict=False)
                lens = str_clean.str.len_chars()
                trimmed_diff = int((str_clean != str_clean.str.strip_chars()).sum())
                empty_cnt = int((str_clean.str.strip_chars() == "").sum())
                vc = (
                    str_clean.value_counts(sort=True)
                    .head(5)
                    .to_dicts()
                )
                top_preview = ", ".join(
                    f"{repr(str(item[col])[:60])}: {item['count']}" for item in vc
                )
                lines.append(
                    f"    text: len min={lens.min()}/avg={lens.mean():.1f}/max={lens.max()}, "
                    f"whitespace_padded={trimmed_diff}, empty_strings={empty_cnt}"
                )
                lines.append(f"    top_values: [{top_preview}]")
            except Exception:
                pass

    lines.append("")
    lines.append(f"First {min(sample_rows_count, total_rows)} Real Rows:")
    for idx, row in enumerate(frame.head(sample_rows_count).to_dicts(), start=1):
        compact_row: dict[str, Any] = {}
        for k, v in row.items():
            safe_v = json_safe_value(v)
            if isinstance(safe_v, str) and len(safe_v) > 140:
                safe_v = safe_v[:137] + "..."
            compact_row[k] = safe_v
        lines.append(f"Row {idx}: {json.dumps(compact_row, ensure_ascii=False, default=str)}")

    return "\n".join(lines)[:18000]


def build_agent_context_summary(
    session: Session,
    *,
    owner_id: UUID,
    dataset_id: UUID | None,
    version_id: UUID | None,
    focus_recommendation_id: UUID | None,
    include_existing_recs: bool = True,
) -> dict[str, Any]:
    """Assemble compact deterministic context for the active dataset/version/recommendation."""

    if dataset_id is None:
        datasets = session.scalars(
            select(Dataset)
            .where(Dataset.owner_id == owner_id)
            .order_by(Dataset.updated_at.desc())
            .limit(10)
        ).all()
        return {
            "mode": "workspace",
            "datasets": [
                {
                    "id": str(d.id),
                    "name": d.name,
                    "description": d.description,
                }
                for d in datasets
            ],
        }

    dataset = session.scalar(
        select(Dataset).where(Dataset.id == dataset_id, Dataset.owner_id == owner_id)
    )
    if dataset is None:
        return {"mode": "workspace", "error": "Dataset not found."}

    version: DatasetVersion | None = None
    if version_id is not None:
        version = session.get(DatasetVersion, version_id)
    if version is None:
        version = session.scalar(
            select(DatasetVersion)
            .where(DatasetVersion.dataset_id == dataset_id)
            .order_by(DatasetVersion.version_number.desc())
            .limit(1)
        )

    versions = session.scalars(
        select(DatasetVersion)
        .where(DatasetVersion.dataset_id == dataset_id)
        .order_by(DatasetVersion.version_number.desc())
        .limit(10)
    ).all()

    profile: DatasetProfile | None = None
    col_profiles: list[ColumnProfile] = []
    findings: list[Finding] = []
    score: QualityScore | None = None
    if version is not None:
        profile = session.scalar(
            select(DatasetProfile)
            .where(DatasetProfile.dataset_version_id == version.id)
            .order_by(DatasetProfile.created_at.desc())
            .limit(1)
        )
        if profile is not None:
            col_profiles = list(
                session.scalars(
                    select(ColumnProfile)
                    .where(ColumnProfile.dataset_profile_id == profile.id)
                    .order_by(ColumnProfile.ordinal_position.asc())
                ).all()
            )
            findings = list(
                session.scalars(
                    select(Finding)
                    .where(Finding.profile_id == profile.id)
                    .order_by(Finding.created_at.desc())
                    .limit(30)
                ).all()
            )
        score = session.scalar(
            select(QualityScore)
            .where(QualityScore.dataset_version_id == version.id)
            .order_by(QualityScore.created_at.desc())
            .limit(1)
        )

    recs: list[Recommendation] = []
    if include_existing_recs:
        recs = list(
            session.scalars(
                select(Recommendation)
                .where(Recommendation.dataset_id == dataset_id)
                .order_by(Recommendation.priority.desc(), Recommendation.created_at.desc())
                .limit(20)
            ).all()
        )

    focus_rec_payload: dict[str, Any] | None = None
    if focus_recommendation_id is not None:
        focus_rec = session.get(Recommendation, focus_recommendation_id)
        if focus_rec is not None and focus_rec.dataset_id == dataset_id:
            latest_val = session.scalar(
                select(Validation)
                .where(Validation.recommendation_id == focus_rec.id)
                .order_by(Validation.created_at.desc())
                .limit(1)
            )
            focus_rec_payload = {
                "recommendation_id": str(focus_rec.id),
                "title": focus_rec.title,
                "kind": focus_rec.kind,
                "severity": focus_rec.severity,
                "rationale": focus_rec.rationale,
                "affected_columns": list(focus_rec.affected_columns or []),
                "operation_kind": focus_rec.operation_kind,
                "operation_params": dict(focus_rec.operation_params or {}),
                "latest_validation": validation_to_dict(latest_val) if latest_val else None,
            }

    return {
        "mode": "dataset",
        "dataset": {
            "id": str(dataset.id),
            "name": dataset.name,
            "description": dataset.description,
        },
        "active_version": {
            "id": str(version.id),
            "version_number": version.version_number,
            "format": version.format,
            "row_count": version.row_count,
            "column_count": version.column_count,
            "columns": [
                {
                    "name": c.name,
                    "physical_type": c.physical_type,
                    "logical_type": c.logical_type,
                }
                for c in version.columns
            ],
        }
        if version is not None
        else None,
        "focus_recommendation": focus_rec_payload,
        "versions": [
            {
                "id": str(v.id),
                "version_number": v.version_number,
                "row_count": v.row_count,
                "column_count": v.column_count,
            }
            for v in versions
        ],
        "profile_summary": {
            "profile_id": str(profile.id),
            "sample_size": profile.sample_size,
            "columns": [
                {
                    "name": cp.name,
                    "physical_type": (cp.metrics or {}).get("physical_type"),
                    "null_rate": (cp.metrics or {}).get("null_rate"),
                    "distinct_count": (cp.metrics or {}).get("distinct_count"),
                    "distinct_rate": (cp.metrics or {}).get("distinct_rate"),
                    "string_length": (cp.metrics or {}).get("string_length"),
                    "numeric": (cp.metrics or {}).get("numeric"),
                    "top_values": ((cp.metrics or {}).get("top_values") or [])[:5],
                }
                for cp in col_profiles
            ],
        }
        if profile is not None
        else None,
        "quality_score": {
            "score": float(score.score),
            "grade": score.grade.value if hasattr(score.grade, "value") else score.grade,
        }
        if score is not None
        else None,
        "findings": [
            {
                "finding_id": str(f.id),
                "kind": f.kind,
                "severity": f.severity,
                "column": f.column_name,
                "value": f.value,
                "threshold": f.threshold,
                "description": f.description,
            }
            for f in findings
        ],
        "recommendations": [
            {
                "recommendation_id": str(r.id),
                "title": r.title,
                "severity": r.severity,
                "operation_kind": r.operation_kind,
                "operation_params": dict(r.operation_params or {}),
                "affected_columns": list(r.affected_columns or []),
            }
            for r in recs
        ],
    }


def build_agent_tools(
    *,
    session: Session,
    settings: Settings,
    owner_id: UUID,
    default_dataset_id: UUID | None,
    default_version_id: UUID | None,
    focus_recommendation_id: UUID | None,
    acc: AgentRunAccumulator,
) -> list[BaseTool]:
    """Construct bounded LangChain tools for inspection, dry-run validation, and gated apply."""

    storage = LocalFileStorage(settings.storage_path)
    readers = MetadataReaderRegistry(
        {
            DatasetFormat.CSV: CsvMetadataReader(settings.csv_infer_schema_length),
            DatasetFormat.PARQUET: ParquetMetadataReader(),
        }
    )
    dataset_svc = DatasetService(
        session=session,
        repository=DatasetRepository(session),
        storage=storage,
        validator=DatasetFileValidator(),
        readers=readers,
        settings=settings,
    )
    profile_repo = ProfileRepository(session)
    finding_repo = FindingRepository(session)
    score_repo = QualityScoreRepository(session)
    rec_repo = RecommendationRepository(session)
    rec_svc = RecommendationService(
        session=session,
        repository=rec_repo,
        finding_repository=finding_repo,
        score_repository=score_repo,
        interpretation_repository=__import__(
            "app.db.repositories.ai_interpretations", fromlist=["AIInterpretationRepository"]
        ).AIInterpretationRepository(session),
        settings=settings,
    )
    val_svc = ValidationService(
        session=session,
        repository=ValidationRepository(session),
        recommendation_repository=rec_repo,
        recommendation_service=rec_svc,
        storage=storage,
        settings=settings,
    )
    profiling_svc = ProfilingService(
        session=session,
        repository=profile_repo,
        storage=storage,
        profiler=DatasetProfiler(
            sample_size=settings.profile_default_sample_rows,
            csv_infer_length=settings.csv_infer_schema_length,
            top_values_limit=settings.profile_top_values_limit,
        ),
        settings=settings,
    )
    detection_svc = DetectionService(
        session=session,
        repository=finding_repo,
        profile_repository=profile_repo,
        settings=settings,
    )
    scoring_svc = ScoringService(
        session=session,
        repository=score_repo,
        finding_repository=finding_repo,
        settings=settings,
    )
    history_svc = HistoryService(
        session=session,
        repository=HistoryComparisonRepository(session),
        settings=settings,
    )

    _frame_cache: dict[UUID, pl.DataFrame] = {}

    def _cached_frame(version: DatasetVersion) -> pl.DataFrame:
        cached = _frame_cache.get(version.id)
        if cached is None:
            cached = _load_frame(
                storage=storage,
                settings=settings,
                version=version,
                sample_limit=settings.profile_default_sample_rows,
            )
            _frame_cache[version.id] = cached
        return cached

    def _require_owned_dataset(ds_id: UUID) -> None:
        owned = session.scalar(
            select(Dataset.id).where(Dataset.id == ds_id, Dataset.owner_id == owner_id)
        )
        if owned is None:
            raise ValueError("Dataset not found.")

    def _resolve_target(
        dataset_id_raw: str | None = None,
        version_id_raw: str | None = None,
    ) -> tuple[UUID, DatasetVersion]:
        ds_id = UUID(dataset_id_raw) if dataset_id_raw else default_dataset_id
        if ds_id is None:
            raise ValueError("No dataset selected. Ask the user or call list_datasets first.")
        _require_owned_dataset(ds_id)
        if version_id_raw:
            return ds_id, dataset_svc.get_version(ds_id, UUID(version_id_raw))
        if default_version_id is not None and ds_id == default_dataset_id:
            return ds_id, dataset_svc.get_version(ds_id, default_version_id)
        latest = session.scalar(
            select(DatasetVersion)
            .where(DatasetVersion.dataset_id == ds_id)
            .order_by(DatasetVersion.version_number.desc())
            .limit(1)
        )
        if latest is None:
            raise ValueError("Dataset has no versions.")
        return ds_id, latest

    def list_datasets() -> str:
        """List available datasets in the workspace with IDs, names, row counts, and latest versions."""
        page = dataset_svc.list_datasets(page=1, page_size=50, owner_id=owner_id)
        out = [
            {
                "dataset_id": str(d.id),
                "name": d.name,
                "description": d.description,
                "latest_version": (
                    {
                        "version_id": str(v.id),
                        "version_number": v.version_number,
                        "row_count": v.row_count,
                        "column_count": v.column_count,
                    }
                    if (v := max(d.versions, key=lambda item: item.version_number, default=None))
                    else None
                ),
            }
            for d in page.items
        ]
        acc.record("list_datasets", f"Listed {len(out)} dataset(s)")
        return _dump({"datasets": out})

    def inspect_dataset_context(dataset_id: str | None = None) -> str:
        """Load schema, column profile metrics, score, findings, and recommendations for a dataset."""
        ds_id = UUID(dataset_id) if dataset_id else default_dataset_id
        summary = build_agent_context_summary(
            session,
            owner_id=owner_id,
            dataset_id=ds_id,
            version_id=default_version_id if ds_id == default_dataset_id else None,
            focus_recommendation_id=focus_recommendation_id,
        )
        acc.record(
            "inspect_dataset_context", "Loaded dataset profile, findings, and recommendations"
        )
        return _dump(summary)

    def sample_dataset_rows(
        dataset_id: str | None = None,
        version_id: str | None = None,
        columns: list[str] | None = None,
        offset: int = 0,
        limit: int = 15,
    ) -> str:
        """Preview actual rows from a dataset version to inspect formatting and domain semantics."""
        ds_id, version = _resolve_target(dataset_id, version_id)
        page = (offset // limit) + 1
        _, cols, rows = dataset_svc.preview_rows(
            ds_id, version.id, page=page, page_size=min(limit, 25)
        )
        if columns:
            selected = [c for c in columns if c in cols]
            rows = [{c: r.get(c) for c in selected} for r in rows]
            cols = selected
        acc.record(
            "sample_dataset_rows", f"Sampled {len(rows)} rows from v{version.version_number}"
        )
        return _dump({"version_number": version.version_number, "columns": cols, "rows": rows})

    def inspect_value_distribution(
        column: str,
        rare_first: bool = False,
        limit: int = 15,
        dataset_id: str | None = None,
        version_id: str | None = None,
    ) -> str:
        """Count distinct value frequencies for a column, sorted either most common first or rarest first."""
        _, version = _resolve_target(dataset_id, version_id)
        frame = _cached_frame(version)
        if column not in frame.columns:
            return _dump({"error": f"Column '{column}' does not exist."})
        counts = (
            frame[column]
            .drop_nulls()
            .rename("__value")
            .value_counts()
            .sort("count", descending=not rare_first)
            .head(limit)
        )
        entries = [
            {"value": json_safe_value(r[0]), "count": int(r[1])}
            for r in counts.iter_rows()
        ]
        acc.record(
            "inspect_value_distribution",
            f"Inspected {'rare' if rare_first else 'top'} values in '{column}'",
        )
        return _dump(
            {
                "column": column,
                "total_rows": frame.height,
                "null_count": int(frame[column].null_count()),
                "distinct_count": int(frame[column].drop_nulls().n_unique()),
                "entries": entries,
            }
        )

    def column_quantiles(
        column: str,
        dataset_id: str | None = None,
        version_id: str | None = None,
    ) -> str:
        """Compute min, quantiles (p01..p99), and max for a numeric column to pick safe outlier caps."""
        _, version = _resolve_target(dataset_id, version_id)
        frame = _cached_frame(version)
        if column not in frame.columns:
            return _dump({"error": f"Column '{column}' does not exist."})
        s = frame[column]
        if not s.dtype.is_numeric():
            return _dump({"error": f"Column '{column}' is {s.dtype}, not numeric."})
        cleaned = s.drop_nulls()
        if cleaned.is_empty():
            return _dump({"column": column, "non_null_count": 0})
        stats = {
            "min": json_safe_value(cleaned.min()),
            "p01": json_safe_value(cleaned.quantile(0.01)),
            "p05": json_safe_value(cleaned.quantile(0.05)),
            "p25": json_safe_value(cleaned.quantile(0.25)),
            "median": json_safe_value(cleaned.median()),
            "p75": json_safe_value(cleaned.quantile(0.75)),
            "p95": json_safe_value(cleaned.quantile(0.95)),
            "p99": json_safe_value(cleaned.quantile(0.99)),
            "max": json_safe_value(cleaned.max()),
        }
        acc.record("column_quantiles", f"Computed numeric quantiles for '{column}'")
        return _dump({"column": column, "quantiles": stats})

    def query_matching_rows(
        filters: list[ColumnFilter],
        limit: int = 5,
        dataset_id: str | None = None,
        version_id: str | None = None,
    ) -> str:
        """Run a declarative filter query in Polars and return exact match count plus sample rows."""
        _, version = _resolve_target(dataset_id, version_id)
        frame = _cached_frame(version)
        missing = validate_filter_columns(filters, frame.columns)
        if missing is not None:
            return _dump({"error": f"Column '{missing}' does not exist."})
        matched = frame.filter(compile_polars_filter(filters))
        sample = [
            {k: json_safe_value(v) for k, v in row.items()}
            for row in matched.head(limit).to_dicts()
        ]
        acc.record("query_matching_rows", f"Matched {matched.height} row(s)")
        return _dump(
            {"matching_count": matched.height, "total_rows": frame.height, "sample_rows": sample}
        )

    def cross_column_check(
        left_column: str,
        op: Literal["eq", "neq", "gt", "gte", "lt", "lte"],
        right_column: str,
        limit: int = 5,
        dataset_id: str | None = None,
        version_id: str | None = None,
    ) -> str:
        """Check a two-column invariant (e.g. start_date > end_date or discount > price)."""
        _, version = _resolve_target(dataset_id, version_id)
        frame = _cached_frame(version)
        for col in (left_column, right_column):
            if col not in frame.columns:
                return _dump({"error": f"Column '{col}' does not exist."})
        expr = compile_cross_column_check(
            CrossColumnCheck(left_column=left_column, op=op, right_column=right_column)
        )
        matched = frame.filter(expr.fill_null(False))
        sample = [
            {k: json_safe_value(v) for k, v in row.items()}
            for row in matched.head(limit).to_dicts()
        ]
        acc.record(
            "cross_column_check",
            f"Checked {left_column} {op} {right_column}: {matched.height} match(es)",
        )
        return _dump(
            {
                "matching_count": matched.height,
                "total_rows": frame.height,
                "sample_rows": sample,
            }
        )

    def run_analysis_stage(dataset_id: str | None = None) -> str:
        """Run deterministic Polars profile, anomaly detection, and quality scoring on the latest version."""
        ds_id, version = _resolve_target(dataset_id, None)
        existing_profile = profile_repo.get_latest_for_version(version.id)
        if existing_profile is not None:
            existing_findings = list(
                session.scalars(
                    select(Finding).where(Finding.profile_id == existing_profile.id)
                ).all()
            )
            if not existing_findings:
                existing_findings = list(detection_svc.detect_profile(existing_profile.id))
            score = session.scalar(
                select(QualityScore)
                .where(QualityScore.dataset_version_id == version.id)
                .order_by(QualityScore.created_at.desc())
                .limit(1)
            )
            if score is None and existing_findings:
                score = scoring_svc.score_profile(existing_profile.id)
            score_payload = (
                {
                    "score": float(score.score),
                    "grade": score.grade.value if hasattr(score.grade, "value") else score.grade,
                }
                if score is not None
                else None
            )
            acc.record(
                "run_analysis_stage",
                f"Checked v{version.version_number}: {len(existing_findings)} finding(s)",
            )
            return _dump(
                {
                    "version_number": version.version_number,
                    "profile_id": str(existing_profile.id),
                    "finding_count": len(existing_findings),
                    "score": score_payload,
                    "reused_existing_profile": True,
                }
            )

        profile = profiling_svc.profile_latest_version(ds_id)
        findings = detection_svc.detect_profile(profile.id)
        score_payload: dict[str, Any] | None = None
        if findings:
            score = scoring_svc.score_profile(profile.id)
            score_payload = {
                "score": float(score.score),
                "grade": score.grade.value if hasattr(score.grade, "value") else score.grade,
            }
        acc.record(
            "run_analysis_stage",
            f"Analyzed v{version.version_number}: {len(findings)} finding(s)",
        )
        return _dump(
            {
                "version_number": version.version_number,
                "profile_id": str(profile.id),
                "finding_count": len(findings),
                "score": score_payload,
            }
        )

    def compare_versions(
        base_version_id: str,
        target_version_id: str,
        dataset_id: str | None = None,
    ) -> str:
        """Compare two dataset versions for schema changes, quality score delta, and distribution drift."""
        ds_id = UUID(dataset_id) if dataset_id else default_dataset_id
        if ds_id is None:
            return _dump({"error": "No dataset selected."})
        try:
            _require_owned_dataset(ds_id)
        except ValueError:
            return _dump({"error": "Dataset not found."})
        row = history_svc.compare_versions(ds_id, UUID(base_version_id), UUID(target_version_id))
        acc.record("compare_versions", "Compared dataset versions for schema and drift")
        return _dump(
            {
                "comparison_id": str(row.id),
                "schema_diff": row.schema_diff,
                "score_drift": row.score_drift,
                "numeric_drift_count": len((row.distribution_drift or {}).get("numeric") or []),
                "categorical_psi": (row.distribution_drift or {}).get("categorical") or [],
            }
        )

    def run_sql_query(
        sql: str,
        limit: int = 25,
        dataset_id: str | None = None,
        version_id: str | None = None,
    ) -> str:
        """Run a read-only Polars SQL SELECT/WITH query against the active dataset (`FROM dataset`)."""
        _, version = _resolve_target(dataset_id, version_id)
        try:
            clean_sql = validate_safe_sql(sql)
        except (ValueError, InvalidRecommendationStateError) as exc:
            return _dump({"error": str(exc)})
        frame = _load_frame(
            storage=storage,
            settings=settings,
            version=version,
            sample_limit=settings.profile_default_sample_rows,
        )
        try:
            result = execute_sql_transform(frame, clean_sql)
        except (ValueError, InvalidRecommendationStateError, pl.exceptions.PolarsError) as exc:
            return _dump({"error": f"SQL query failed: {exc}"})
        rows = [
            {k: json_safe_value(v) for k, v in row.items()}
            for row in result.head(limit).to_dicts()
        ]
        acc.record(
            "run_sql_query",
            f"SQL query returned {result.height} row(s)",
        )
        return _dump(
            {
                "columns": list(result.columns),
                "row_count": result.height,
                "source_total_rows": frame.height,
                "rows": rows,
            }
        )

    def propose_recommendation(
        title: str,
        rationale: str,
        operation_kind: str,
        operation_params: dict[str, Any],
        severity: Literal["info", "low", "medium", "high", "critical"] = "medium",
        kind: str = "data_quality_fix",
        affected_columns: list[str] | None = None,
        validation_checks: list[SqlValidationCheck] | None = None,
        expected_columns: list[str] | None = None,
        expected_row_change: Literal["preserve", "reduce", "expand", "any"] | None = None,
        confidence: float | None = None,
    ) -> str:
        """Create a validated draft recommendation (typed op or sql_transform) and run dry-run preview."""
        ds_id, version = _resolve_target()
        profile = profile_repo.get_latest_for_version(version.id)
        if profile is None:
            profile = profiling_svc.profile_dataset(ds_id, version)

        try:
            op_enum = OperationKind(operation_kind)
            raw_params = dict(operation_params or {})
            if op_enum is OperationKind.SQL_TRANSFORM:
                if validation_checks and "validation_checks" not in raw_params:
                    raw_params["validation_checks"] = [
                        c.model_dump() if isinstance(c, SqlValidationCheck) else c
                        for c in validation_checks
                    ]
                if expected_columns and "expected_columns" not in raw_params:
                    raw_params["expected_columns"] = list(expected_columns)
                if expected_row_change and "expected_row_change" not in raw_params:
                    raw_params["expected_row_change"] = expected_row_change
            normalized_params = validate_operation_params(op_enum, raw_params)
        except (ValueError, InvalidRecommendationStateError) as exc:
            return _dump({"error": f"Invalid recommendation operation: {exc}"})

        cols = list(affected_columns or [])
        if (
            not cols
            and "column" in normalized_params
            and isinstance(normalized_params["column"], str)
        ):
            cols = [normalized_params["column"]]

        sev_enum = RecommendationSeverity(severity)
        try:
            kind_enum = RecommendationKind(kind)
        except ValueError:
            kind_enum = RecommendationKind.DATA_QUALITY_FIX

        priority_map = {"critical": 95, "high": 75, "medium": 50, "low": 25, "info": 10}
        initial_conf = (
            round(float(confidence), 3)
            if confidence is not None
            else (0.64 if op_enum is OperationKind.REVIEW else 0.86)
        )
        rec = Recommendation(
            dataset_id=ds_id,
            profile_id=profile.id,
            kind=kind_enum.value,
            severity=sev_enum.value,
            title=title[:255],
            rationale=rationale[:2000],
            affected_columns=cols,
            supporting_finding_ids=[],
            confidence=initial_conf,
            priority=priority_map.get(severity, 50),
            operation_kind=op_enum.value,
            operation_params=normalized_params,
            preview_only=True,
            formula_version=settings.recommendation_formula_version,
            components={"source": "agent_tool"},
        )
        session.add(rec)
        session.commit()
        session.refresh(rec)

        val_row = val_svc.validate_recommendation(rec.id)
        val_dict = validation_to_dict(val_row)
        if confidence is None:
            if val_dict.get("status") == "invalid":
                rec.confidence = 0.45
            elif op_enum is OperationKind.REVIEW:
                rec.confidence = 0.68
            else:
                affected = (val_dict.get("impact") or {}).get("affected_rows") or 0
                rec.confidence = 0.92 if affected > 0 else 0.78
            session.commit()
            session.refresh(rec)

        acc.proposed_recommendation_ids.append(str(rec.id))
        acc.record("propose_recommendation", f"Proposed '{rec.title}' ({val_dict['status']})")
        return _dump(
            {
                "recommendation_id": str(rec.id),
                "title": rec.title,
                "confidence": rec.confidence,
                "operation_kind": rec.operation_kind,
                "operation_params": rec.operation_params,
                "validation": val_dict,
            }
        )

    def validate_recommendation(recommendation_id: str) -> str:
        """Run deterministic dry-run preview on an existing recommendation and return impact + sample diffs."""
        ds_id, _ = _resolve_target()
        rec = rec_repo.get(UUID(recommendation_id))
        if rec is None or rec.dataset_id != ds_id:
            return _dump({"error": "Recommendation not found for dataset."})
        val_row = val_svc.validate_recommendation(rec.id)
        val_dict = validation_to_dict(val_row)
        acc.record(
            "validate_recommendation",
            f"Validated preview: {val_dict['impact'].get('summary', val_dict['status'])}",
        )
        return _dump(val_dict)

    def discard_recommendation(recommendation_id: str) -> str:
        """Delete an unhelpful or obsolete recommendation from the active dataset."""
        ds_id, _ = _resolve_target()
        rec = rec_repo.get(UUID(recommendation_id))
        if rec is None or rec.dataset_id != ds_id:
            return _dump({"error": "Recommendation not found for dataset."})
        title = rec.title
        session.delete(rec)
        session.commit()
        acc.record("discard_recommendation", f"Removed recommendation '{title}'")
        return _dump({"discarded": True, "recommendation_id": recommendation_id, "title": title})

    def propose_custom_finding(
        column: str,
        description: str,
        severity: Literal["info", "low", "medium", "high", "critical"] = "medium",
        kind: Literal["missingness", "duplicates", "invalid_values", "outlier", "cardinality"] = "invalid_values",
        metric: str = "agent_custom_check",
        filters: list[ColumnFilter] | None = None,
        sql_query: str | None = None,
    ) -> str:
        """Persist any verified SQL or filter-based issue freely as a Finding against the active profile."""
        if not filters and not sql_query:
            return _dump({"error": "Provide either `filters` or a read-only `sql_query` selecting offending rows."})

        ds_id, version = _resolve_target()
        profile = profile_repo.get_latest_for_version(version.id)
        if profile is None:
            profile = profiling_svc.profile_dataset(ds_id, version)
        frame = _cached_frame(version)

        details_payload: dict[str, Any] = {"source": "agent_discovery"}
        if sql_query:
            try:
                clean_sql = validate_safe_sql(sql_query)
                matched = execute_sql_transform(frame, clean_sql)
            except (ValueError, InvalidRecommendationStateError, pl.exceptions.PolarsError) as exc:
                return _dump({"error": f"Custom finding SQL failed: {exc}"})
            matched_count = matched.height
            details_payload["sql_query"] = clean_sql
        else:
            assert filters is not None
            missing = validate_filter_columns(filters, frame.columns)
            if missing is not None:
                return _dump({"error": f"Column '{missing}' does not exist."})
            matched = frame.filter(compile_polars_filter(filters))
            matched_count = matched.height
            details_payload["filters"] = [f.model_dump() for f in filters]

        rate = matched_count / max(frame.height, 1)
        metric_name = (metric or "agent_custom_check").strip()[:64]
        details_payload.update(
            {
                "matched_rows": matched_count,
                "total_rows": frame.height,
                "affected_rate": round(rate, 4),
                "sample_rows": [
                    {k: json_safe_value(v) for k, v in row.items()}
                    for row in matched.head(5).to_dicts()
                ],
            }
        )
        existing_finding = session.scalar(
            select(Finding).where(
                Finding.profile_id == profile.id,
                Finding.column_name == column,
                Finding.metric == metric_name,
                Finding.description == description,
            )
        )
        if existing_finding is not None:
            existing_finding.kind = kind  # type: ignore[assignment]
            existing_finding.severity = severity  # type: ignore[assignment]
            existing_finding.value = rate
            existing_finding.details = details_payload
            finding_row = existing_finding
        else:
            finding_row = Finding(
                dataset_id=ds_id,
                dataset_version_id=version.id,
                profile_id=profile.id,
                kind=kind,
                severity=severity,
                column_name=column,
                metric=metric_name,
                value=rate,
                threshold=0.0,
                description=description,
                details=details_payload,
            )
            session.add(finding_row)
        session.commit()
        session.refresh(finding_row)
        acc.record(
            "propose_custom_finding",
            f"Recorded custom finding on '{column}' ({matched_count} rows)",
        )
        return _dump(
            {
                "finding_id": str(finding_row.id),
                "kind": finding_row.kind,
                "matched_rows": matched_count,
                "rate": rate,
            }
        )

    def request_apply_action(recommendation_id: str) -> str:
        """Validate a recommendation on the latest version and stage an explicit confirmation card for the user."""
        ds_id, latest = _resolve_target()
        rec = rec_repo.get(UUID(recommendation_id))
        if rec is None or rec.dataset_id != ds_id:
            return _dump({"error": "Recommendation not found."})
        if rec.operation_kind == OperationKind.REVIEW.value:
            return _dump({"error": "Review-only recommendations cannot modify data."})
        val_row = val_svc.validate_recommendation(rec.id)
        val_dict = validation_to_dict(val_row)
        if val_dict["status"] == "invalid":
            return _dump(
                {"error": "Validation failed; cannot prepare apply action.", "validation": val_dict}
            )
        acc.pending_action = {
            "recommendation_id": str(rec.id),
            "validation_id": str(val_row.id),
            "expected_version_id": str(latest.id),
            "title": rec.title,
            "operation_kind": rec.operation_kind or "review",
            "summary": val_dict["impact"].get("summary", ""),
            "affected_rows": val_dict["impact"].get("affected_rows"),
        }
        acc.record("request_apply_action", f"Prepared confirmation card for '{rec.title}'")
        return _dump({"status": "confirmation_ready", "pending_action": acc.pending_action})

    return [
        StructuredTool.from_function(
            func=list_datasets,
            name="list_datasets",
            description="List available datasets in the workspace with IDs, names, row counts, and versions.",
            args_schema=_EmptyArgs,
        ),
        StructuredTool.from_function(
            func=inspect_dataset_context,
            name="inspect_dataset_context",
            description="Inspect schema, column metrics, findings, score, and recommendations for a dataset.",
            args_schema=_DatasetLookupArgs,
        ),
        StructuredTool.from_function(
            func=sample_dataset_rows,
            name="sample_dataset_rows",
            description="Sample up to 25 actual rows from a dataset version to inspect formatting and meaning.",
            args_schema=_SampleRowsArgs,
        ),
        StructuredTool.from_function(
            func=inspect_value_distribution,
            name="inspect_value_distribution",
            description="Inspect most common or rarest distinct values in a column before grouping or cleaning.",
            args_schema=_ValueDistArgs,
        ),
        StructuredTool.from_function(
            func=column_quantiles,
            name="column_quantiles",
            description="Compute min, quantiles (p01, p05, p25, median, p75, p95, p99), and max for a numeric column.",
            args_schema=_QuantilesArgs,
        ),
        StructuredTool.from_function(
            func=query_matching_rows,
            name="query_matching_rows",
            description="Run a declarative ColumnFilter Polars query to count and sample matching rows.",
            args_schema=_QueryRowsArgs,
        ),
        StructuredTool.from_function(
            func=cross_column_check,
            name="cross_column_check",
            description="Check two-column invariants (e.g. start_date > end_date or discount > price).",
            args_schema=_CrossColumnArgs,
        ),
        StructuredTool.from_function(
            func=run_sql_query,
            name="run_sql_query",
            description=(
                "Run any read-only Polars SQL SELECT/WITH query against `FROM dataset` to freely discover "
                "correlations, anomalies, null clusters, invalid patterns, or duplicate subsets."
            ),
            args_schema=_RunSqlQueryArgs,
        ),
        StructuredTool.from_function(
            func=run_analysis_stage,
            name="run_analysis_stage",
            description="Run deterministic profiling, detection, and scoring on the latest dataset version.",
            args_schema=_DatasetLookupArgs,
        ),
        StructuredTool.from_function(
            func=compare_versions,
            name="compare_versions",
            description="Compare two versions for schema changes, score delta, and distribution drift.",
            args_schema=_CompareVersionsArgs,
        ),
        StructuredTool.from_function(
            func=propose_recommendation,
            name="propose_recommendation",
            description=(
                "Propose an actionable fix from the typed operations catalog OR custom `sql_transform` "
                "(returning the transformed table via SELECT ... FROM dataset) and run dry-run preview."
            ),
            args_schema=_ProposeRecommendationArgs,
        ),
        StructuredTool.from_function(
            func=validate_recommendation,
            name="validate_recommendation",
            description="Run dry-run preview on an existing recommendation to check affected rows and side effects.",
            args_schema=_RecommendationIdArgs,
        ),
        StructuredTool.from_function(
            func=discard_recommendation,
            name="discard_recommendation",
            description="Remove an unhelpful or unwanted recommendation from the dataset.",
            args_schema=_RecommendationIdArgs,
        ),
        StructuredTool.from_function(
            func=propose_custom_finding,
            name="propose_custom_finding",
            description=(
                "Freely record any newly discovered issue as a Finding using either declarative `filters` "
                "or a `sql_query` selecting the offending rows (no artificial threshold limits)."
            ),
            args_schema=_ProposeCustomFindingArgs,
        ),
        StructuredTool.from_function(
            func=request_apply_action,
            name="request_apply_action",
            description=(
                "Prepare a validated Apply confirmation card in chat when the user explicitly asks to apply a fix."
            ),
            args_schema=_RecommendationIdArgs,
        ),
    ]

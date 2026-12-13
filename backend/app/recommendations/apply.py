"""Deterministic recommendation apply engine and version materialization."""

from __future__ import annotations

import logging
import tempfile
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import polars as pl
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.db.models.dataset import Dataset, DatasetColumn, DatasetVersion
from app.db.models.profile import DatasetProfile
from app.db.models.recommendation import Recommendation
from app.db.models.validation import Validation
from app.db.repositories.findings import FindingRepository
from app.db.repositories.profiles import ProfileRepository
from app.db.repositories.recommendations import RecommendationRepository
from app.detection.service import DetectionService
from app.ingestion.readers.csv import read_csv_resilient
from app.ingestion.readers.registry import MetadataReaderRegistry
from app.ingestion.types import DatasetFormat, DatasetVersionStatus, StagedUpload
from app.profiling.metrics import DatasetProfiler
from app.profiling.service import ProfilingService
from app.recommendations.exceptions import (
    InvalidRecommendationStateError,
    RecommendationNotFoundError,
    RecommendationNotValidatedError,
)
from app.recommendations.operations import (
    ColumnFilter,
    compile_polars_filter,
    execute_sql_transform,
    validate_filter_columns,
)
from app.recommendations.types import OperationKind
from app.services.exceptions import DatasetNotFoundError
from app.storage.files import FileStorage

logger = logging.getLogger(__name__)

_SENTINEL_STRINGS: tuple[str, ...] = ("", "n/a", "na", "null", "none", "undefined", "-")


@dataclass(frozen=True, slots=True)
class ApplyOutcome:
    """Result of applying a validated recommendation to create a new version."""

    recommendation_id: UUID
    validation_id: UUID
    dataset_id: UUID
    previous_version_id: UUID
    operation_kind: str
    version: DatasetVersion


def apply_operation_to_frame(
    frame: pl.DataFrame,
    *,
    operation_kind: OperationKind,
    params: dict[str, Any],
    affected_columns: tuple[str, ...],
) -> pl.DataFrame:
    """Apply one constrained recommendation operation deterministically to a DataFrame."""

    col = str(params.get("column") or (affected_columns[0] if affected_columns else ""))

    if operation_kind is OperationKind.REVIEW:
        raise InvalidRecommendationStateError("review_not_applicable")

    if operation_kind is OperationKind.DROP_DUPLICATES:
        subset = params.get("subset_columns") or None
        keep_raw = str(params.get("keep", "first")).lower()
        keep_val = "last" if keep_raw == "last" else "first"
        if subset:
            missing = [c for c in subset if c not in frame.columns]
            if missing:
                raise InvalidRecommendationStateError("column_not_found")
        return frame.unique(subset=subset, keep=keep_val, maintain_order=True)

    if operation_kind is OperationKind.SQL_TRANSFORM:
        sql = str(params.get("sql") or "")
        return execute_sql_transform(frame, sql)

    if operation_kind is OperationKind.FILTER_ROWS:
        raw_filters = params.get("filters") or []
        filters = [ColumnFilter.model_validate(item) for item in raw_filters]
        missing_col = validate_filter_columns(filters, frame.columns)
        if missing_col is not None:
            raise InvalidRecommendationStateError("column_not_found")
        expr = compile_polars_filter(filters)
        action = str(params.get("action", "remove")).lower()
        return frame.filter(expr) if action == "keep" else frame.filter(~expr.fill_null(False))

    if not col or col not in frame.columns:
        raise InvalidRecommendationStateError("column_not_found")

    if operation_kind is OperationKind.DROP_COLUMN:
        if len(frame.columns) <= 1:
            raise InvalidRecommendationStateError("cannot_drop_last_column")
        return frame.drop(col)

    if operation_kind is OperationKind.IMPUTE_MISSING:
        series = frame[col]
        strategy = str(params.get("strategy", "mode")).lower()
        fill_value: Any = None
        if strategy == "constant":
            fill_value = params.get("fill_value")
        elif strategy == "mean" and series.dtype.is_numeric():
            fill_value = series.mean()
        elif strategy == "median" and series.dtype.is_numeric():
            fill_value = series.median()
        else:
            non_null = series.drop_nulls()
            if not non_null.is_empty():
                fill_value = non_null.mode().sort().item(0)
        if fill_value is None:
            return frame
        return frame.with_columns(pl.col(col).fill_null(pl.lit(fill_value)).alias(col))

    if operation_kind is OperationKind.CAP_OUTLIERS:
        if not frame[col].dtype.is_numeric():
            raise InvalidRecommendationStateError("column_not_numeric")
        lower_raw = params.get("lower")
        upper_raw = params.get("upper") if params.get("upper") is not None else params.get("threshold")
        expr = pl.col(col)
        if upper_raw is not None:
            upper = float(upper_raw)
            expr = pl.when(expr > upper).then(pl.lit(upper)).otherwise(expr)
        if lower_raw is not None:
            lower = float(lower_raw)
            expr = pl.when(expr < lower).then(pl.lit(lower)).otherwise(expr)
        return frame.with_columns(expr.alias(col))

    if operation_kind is OperationKind.CAST_TYPE:
        as_str = pl.col(col).cast(pl.String, strict=False)
        cleaned_expr = (
            pl.when(as_str.str.strip_chars().str.to_lowercase().is_in(_SENTINEL_STRINGS))
            .then(pl.lit(None))
            .otherwise(pl.col(col))
        )
        target_type = str(params.get("target_type") or "").lower()
        strict = bool(params.get("strict", False))
        type_map: dict[str, pl.DataType] = {
            "integer": pl.Int64(),
            "float": pl.Float64(),
            "boolean": pl.Boolean(),
            "date": pl.Date(),
            "datetime": pl.Datetime(),
            "string": pl.String(),
        }
        if target_type in type_map:
            cleaned_expr = cleaned_expr.cast(type_map[target_type], strict=strict)
        return frame.with_columns(cleaned_expr.alias(col))

    if operation_kind is OperationKind.GROUP_RARE_CATEGORICAL:
        min_count = max(1, int(params.get("min_count", 5)))
        keep_values = {str(v) for v in (params.get("keep_values") or ())}
        bucket_label = str(params.get("bucket_label") or "Other")
        counts = frame[col].drop_nulls().rename("__value").value_counts()
        rare_values = [
            v
            for v in counts.filter(pl.col("count") < min_count)["__value"].cast(pl.String).to_list()
            if v not in keep_values
        ]
        if not rare_values:
            return frame
        as_str = pl.col(col).cast(pl.String, strict=False)
        return frame.with_columns(
            pl.when(as_str.is_in(rare_values))
            .then(pl.lit(bucket_label))
            .otherwise(as_str)
            .alias(col)
        )

    if operation_kind is OperationKind.REPLACE_VALUES:
        mapping = dict(params.get("mapping") or {})
        if not mapping:
            return frame
        case_sensitive = bool(params.get("case_sensitive", True))
        as_str = pl.col(col).cast(pl.String, strict=False)
        expr = pl.col(col)
        for old_val, new_val in mapping.items():
            cond = (
                as_str == str(old_val)
                if case_sensitive
                else as_str.str.to_lowercase() == str(old_val).lower()
            )
            replacement = pl.lit(None) if new_val is None else pl.lit(new_val)
            expr = pl.when(cond).then(replacement).otherwise(expr)
        return frame.with_columns(expr.alias(col))

    if operation_kind is OperationKind.NORMALIZE_TEXT:
        as_str = pl.col(col).cast(pl.String, strict=False)
        expr = as_str
        if params.get("trim", True):
            expr = expr.str.strip_chars()
        if params.get("collapse_whitespace", True):
            expr = expr.str.replace_all(r"\s+", " ")
        case_mode = str(params.get("case", "none")).lower()
        if case_mode == "lower":
            expr = expr.str.to_lowercase()
        elif case_mode == "upper":
            expr = expr.str.to_uppercase()
        elif case_mode == "title":
            expr = expr.str.to_titlecase()
        return frame.with_columns(expr.alias(col))

    if operation_kind is OperationKind.FILL_CONDITIONAL:
        raw_filters = params.get("filters") or []
        filters = [ColumnFilter.model_validate(item) for item in raw_filters]
        missing_col = validate_filter_columns(filters, frame.columns)
        if missing_col is not None:
            raise InvalidRecommendationStateError("column_not_found")
        expr = compile_polars_filter(filters)
        new_val = params.get("new_value")
        replacement = pl.lit(None) if new_val is None else pl.lit(new_val)
        return frame.with_columns(
            pl.when(expr.fill_null(False)).then(replacement).otherwise(pl.col(col)).alias(col)
        )

    raise InvalidRecommendationStateError("unsupported_operation")


class RecommendationApplyService:
    """Validate approval preconditions, materialize a new immutable DatasetVersion."""

    def __init__(
        self,
        *,
        session: Session,
        recommendation_repository: RecommendationRepository,
        storage: FileStorage,
        readers: MetadataReaderRegistry,
        settings: Settings,
    ) -> None:
        self.session = session
        self.recommendation_repository = recommendation_repository
        self.storage = storage
        self.readers = readers
        self.settings = settings

    def apply(
        self,
        *,
        dataset_id: UUID,
        recommendation_id: UUID,
        expected_version_id: UUID | None = None,
    ) -> ApplyOutcome:
        dataset = self.session.get(Dataset, dataset_id)
        if dataset is None:
            raise DatasetNotFoundError(dataset_id)

        recommendation = self.recommendation_repository.get(recommendation_id)
        if recommendation is None or recommendation.dataset_id != dataset_id:
            raise RecommendationNotFoundError(recommendation_id)

        if recommendation.operation_kind is None:
            raise InvalidRecommendationStateError("missing_operation")
        try:
            op_kind = OperationKind(
                recommendation.operation_kind.value
                if hasattr(recommendation.operation_kind, "value")
                else str(recommendation.operation_kind)
            )
        except ValueError as exc:
            raise InvalidRecommendationStateError("unknown_operation_kind") from exc
        if op_kind is OperationKind.REVIEW:
            raise InvalidRecommendationStateError("review_not_applicable")

        latest_version = self._latest_version(dataset_id)
        if latest_version is None:
            raise InvalidRecommendationStateError("missing_dataset_version")
        if expected_version_id is not None and latest_version.id != expected_version_id:
            raise RecommendationNotValidatedError("version_conflict")

        validation = self._latest_passing_validation(
            recommendation_id=recommendation.id,
            version_id=latest_version.id,
        )
        if validation is None:
            raise RecommendationNotValidatedError("validation_required_for_latest_version")

        source_path = self._resolve_source_path(latest_version.storage_key)
        fmt = DatasetFormat(latest_version.format)
        frame = self._read_full_frame(source_path, fmt)
        transformed = apply_operation_to_frame(
            frame,
            operation_kind=op_kind,
            params=dict(recommendation.operation_params or {}),
            affected_columns=tuple(recommendation.affected_columns or ()),
        )

        new_version_id = uuid4()
        new_version_number = latest_version.version_number + 1
        storage_key = (
            f"datasets/{dataset_id}/versions/{new_version_id}/original.{fmt.value}"
        )

        staged: StagedUpload | None = None
        promoted = False
        try:
            staged = self._stage_transformed_frame(
                transformed,
                fmt=fmt,
                original_filename=latest_version.original_filename,
                media_type=latest_version.media_type,
            )
            metadata = self.readers.read(fmt, staged.path)
            self.storage.promote(staged, storage_key)
            promoted = True

            new_version = DatasetVersion(
                id=new_version_id,
                dataset_id=dataset_id,
                version_number=new_version_number,
                format=fmt,
                status=DatasetVersionStatus.STORED,
                original_filename=latest_version.original_filename,
                media_type=latest_version.media_type,
                storage_key=storage_key,
                content_sha256=staged.content_sha256,
                size_bytes=staged.size_bytes,
                row_count=metadata.row_count,
                column_count=metadata.column_count,
            )
            new_version.columns.extend(
                DatasetColumn(
                    dataset_version_id=new_version_id,
                    name=col.name,
                    ordinal_position=col.ordinal_position,
                    physical_type=col.physical_type,
                    logical_type=col.logical_type,
                    nullable=col.nullable,
                )
                for col in metadata.columns
            )
            dataset.updated_at = datetime.now(UTC)
            self.session.add(new_version)
            self.session.commit()
            self.session.refresh(new_version)
        except Exception:
            self.session.rollback()
            if promoted:
                self._delete_after_failure(storage_key)
            elif staged is not None:
                self.storage.discard_stage(staged)
            raise

        self._refresh_version_state(
            dataset_id=dataset_id,
            previous_version_id=latest_version.id,
            new_version=new_version,
            applied_recommendation_id=recommendation.id,
        )

        logger.info(
            "recommendation_applied",
            extra={
                "dataset_id": str(dataset_id),
                "recommendation_id": str(recommendation.id),
                "validation_id": str(validation.id),
                "previous_version_id": str(latest_version.id),
                "new_version_id": str(new_version.id),
                "version_number": new_version.version_number,
                "operation_kind": op_kind.value,
            },
        )
        return ApplyOutcome(
            recommendation_id=recommendation.id,
            validation_id=validation.id,
            dataset_id=dataset_id,
            previous_version_id=latest_version.id,
            operation_kind=op_kind.value,
            version=new_version,
        )

    def _refresh_version_state(
        self,
        *,
        dataset_id: UUID,
        previous_version_id: UUID,
        new_version: DatasetVersion,
        applied_recommendation_id: UUID,
    ) -> None:
        """Profile/detect the new version and carry unapplied recommendations forward."""

        profile_repo = ProfileRepository(self.session)
        profiler = DatasetProfiler(
            sample_size=self.settings.profile_default_sample_rows,
            csv_infer_length=self.settings.csv_infer_schema_length,
            top_values_limit=self.settings.profile_top_values_limit,
        )
        new_profile = ProfilingService(
            session=self.session,
            repository=profile_repo,
            storage=self.storage,
            profiler=profiler,
            settings=self.settings,
        ).profile_dataset(dataset_id, new_version)

        new_findings = DetectionService(
            session=self.session,
            repository=FindingRepository(self.session),
            profile_repository=profile_repo,
            settings=self.settings,
        ).detect_profile(new_profile.id)

        prev_profile_ids = select(DatasetProfile.id).where(
            DatasetProfile.dataset_version_id == previous_version_id
        )
        siblings = list(
            self.session.scalars(
                select(Recommendation).where(
                    Recommendation.profile_id.in_(prev_profile_ids),
                    Recommendation.id != applied_recommendation_id,
                )
            ).all()
        )
        if not siblings:
            return

        surviving_cols = {c.name for c in new_version.columns}
        finding_ids_by_col: dict[str | None, list[str]] = {}
        for f in new_findings:
            finding_ids_by_col.setdefault(f.column_name, []).append(str(f.id))

        for src in siblings:
            params = dict(src.operation_params or {})
            targets = [c for c in (src.affected_columns or []) if c != "<dataset>"]
            if isinstance(params.get("column"), str):
                targets.append(params["column"])
            if any(col not in surviving_cols for col in targets):
                continue

            mapped_findings: list[str] = []
            for col in targets:
                mapped_findings.extend(finding_ids_by_col.get(col, []))
            if not targets:
                mapped_findings.extend(finding_ids_by_col.get(None, []))

            carried = Recommendation(
                dataset_id=dataset_id,
                profile_id=new_profile.id,
                kind=src.kind,
                severity=src.severity,
                title=src.title,
                rationale=src.rationale,
                affected_columns=list(src.affected_columns or []),
                supporting_finding_ids=list(dict.fromkeys(mapped_findings)),
                confidence=src.confidence,
                priority=src.priority,
                operation_kind=src.operation_kind,
                operation_params=params,
                preview_only=bool(src.preview_only),
                formula_version=src.formula_version,
                components=dict(src.components or {}),
            )
            self.session.add(carried)
        self.session.commit()

    def _latest_version(self, dataset_id: UUID) -> DatasetVersion | None:
        return self.session.scalar(
            select(DatasetVersion)
            .where(DatasetVersion.dataset_id == dataset_id)
            .order_by(DatasetVersion.version_number.desc())
            .limit(1)
        )

    def _latest_passing_validation(
        self,
        *,
        recommendation_id: UUID,
        version_id: UUID,
    ) -> Validation | None:
        row = self.session.scalar(
            select(Validation)
            .where(
                Validation.recommendation_id == recommendation_id,
                Validation.dataset_version_id == version_id,
            )
            .order_by(Validation.created_at.desc(), Validation.id.desc())
            .limit(1)
        )
        if row is None:
            return None
        status_val = row.status if isinstance(row.status, str) else row.status.value
        if status_val not in {"valid", "warning"}:
            return None
        return row

    def _resolve_source_path(self, storage_key: str) -> Path:
        try:
            path = self.storage.path_for(storage_key)
        except ValueError as exc:
            raise InvalidRecommendationStateError("invalid_storage_key") from exc
        if not path.is_file():
            raise InvalidRecommendationStateError("source_file_missing")
        return path

    def _read_full_frame(self, path: Path, fmt: DatasetFormat) -> pl.DataFrame:
        try:
            if fmt is DatasetFormat.CSV:
                return read_csv_resilient(
                    path,
                    infer_schema_length=self.settings.csv_infer_schema_length,
                )
            if fmt is DatasetFormat.PARQUET:
                return pl.read_parquet(path)
        except (OSError, UnicodeError, pl.exceptions.PolarsError, ValueError) as exc:
            raise InvalidRecommendationStateError("source_unreadable") from exc
        raise InvalidRecommendationStateError("unsupported_format")

    def _stage_transformed_frame(
        self,
        frame: pl.DataFrame,
        *,
        fmt: DatasetFormat,
        original_filename: str,
        media_type: str | None,
    ) -> StagedUpload:
        suffix = f".{fmt.value}"
        with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
            tmp_path = Path(tmp.name)
        try:
            if fmt is DatasetFormat.CSV:
                frame.write_csv(tmp_path)
            else:
                frame.write_parquet(tmp_path)
            with tmp_path.open("rb") as stream:
                return self.storage.stage(
                    stream,
                    original_filename=original_filename,
                    media_type=media_type,
                    max_size_bytes=self.settings.max_upload_size_bytes,
                    chunk_size_bytes=self.settings.upload_chunk_size_bytes,
                )
        finally:
            tmp_path.unlink(missing_ok=True)

    def _delete_after_failure(self, storage_key: str) -> None:
        try:
            self.storage.delete(storage_key)
        except OSError:
            logger.exception(
                "apply_compensation_failed",
                extra={"error_code": "storage_cleanup_failed"},
            )


__all__ = [
    "ApplyOutcome",
    "RecommendationApplyService",
    "apply_operation_to_frame",
]

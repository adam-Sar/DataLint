"""History API schemas."""

from __future__ import annotations

from typing import Any, Literal
from uuid import UUID

from pydantic import Field

from app.schemas.common import ApiModel
from app.schemas.datasets import Pagination

SchemaChangeType = Literal["added", "removed", "type_changed"]


class ColumnDiffResponse(ApiModel):
    name: str
    change: SchemaChangeType
    base_physical_type: str | None
    target_physical_type: str | None
    base_logical_type: str | None
    target_logical_type: str | None


class SchemaDiffResponse(ApiModel):
    added: list[str] = Field(default_factory=list)
    removed: list[str] = Field(default_factory=list)
    type_changes: list[ColumnDiffResponse] = Field(default_factory=list)


class NumericDriftResponse(ApiModel):
    column: str
    metric: Literal["mean", "median", "std", "min", "max"]
    base_value: float | None
    target_value: float | None
    absolute_change: float | None
    relative_change: float | None


class CategoricalDriftResponse(ApiModel):
    column: str
    metric: Literal["psi"]
    psi: float = Field(ge=0.0)
    base_top_values: list[dict[str, Any]] = Field(default_factory=list)
    target_top_values: list[dict[str, Any]] = Field(default_factory=list)


class DistributionDriftResponse(ApiModel):
    numeric: list[NumericDriftResponse] = Field(default_factory=list)
    categorical: list[CategoricalDriftResponse] = Field(default_factory=list)


class ScoreDriftResponse(ApiModel):
    base_score: float | None
    target_score: float | None
    delta: float | None
    absolute_delta: float | None
    base_grade: str | None
    target_grade: str | None
    grade_changed: bool


class HistoryComparisonRequest(ApiModel):
    base_version_id: UUID
    target_version_id: UUID


class HistoryComparisonResponse(ApiModel):
    comparison_id: UUID
    dataset_id: UUID
    base_version_id: UUID
    target_version_id: UUID
    formula_version: str
    schema_diff: SchemaDiffResponse
    distribution_drift: DistributionDriftResponse
    score_drift: ScoreDriftResponse
    created_at: str


class HistoryComparisonListResponse(ApiModel):
    items: list[HistoryComparisonResponse]
    pagination: Pagination


class LineageEdgeResponse(ApiModel):
    dataset_id: UUID
    from_version_id: UUID
    from_version_number: int = Field(ge=1)
    from_created_at: str
    to_version_id: UUID
    to_version_number: int = Field(ge=2)
    to_created_at: str


class LineageResponse(ApiModel):
    dataset_id: UUID
    edges: list[LineageEdgeResponse] = Field(default_factory=list)


class ValueTransitionResponse(ApiModel):
    from_value: Any
    to_value: Any
    count: int = Field(ge=1)


class ColumnChangeResponse(ApiModel):
    column: str
    change_type: Literal["shared", "added", "removed"]
    base_dtype: str | None
    target_dtype: str | None
    nulls_base: int = Field(ge=0)
    nulls_target: int = Field(ge=0)
    nulls_delta: int
    distinct_base: int = Field(ge=0)
    distinct_target: int = Field(ge=0)
    modified_cells_count: int = Field(ge=0)
    top_transitions: list[ValueTransitionResponse] = Field(default_factory=list)


class RowDiffItemResponse(ApiModel):
    status: Literal["added", "removed", "modified", "unchanged"]
    key: dict[str, Any] | None = None
    base_row_index: int | None = None
    target_row_index: int | None = None
    changed_columns: list[str] = Field(default_factory=list)
    cell_diffs: dict[str, dict[str, Any]] = Field(default_factory=dict)
    base_row: dict[str, Any] | None = None
    target_row: dict[str, Any] | None = None


class DiffSummaryResponse(ApiModel):
    base_rows: int = Field(ge=0)
    target_rows: int = Field(ge=0)
    row_delta: int
    added_rows: int = Field(ge=0)
    removed_rows: int = Field(ge=0)
    modified_rows: int = Field(ge=0)
    unchanged_rows: int = Field(ge=0)
    changed_cells: int = Field(ge=0)
    sampled: bool = False
    sample_limit: int = Field(ge=1)


class FindingDeltaItemResponse(ApiModel):
    status: Literal["resolved", "introduced", "persisting"]
    kind: str
    severity: str
    column_name: str | None
    metric: str
    base_value: float | None = None
    target_value: float | None = None
    description: str


class FindingsDeltaResponse(ApiModel):
    resolved_count: int = Field(ge=0)
    introduced_count: int = Field(ge=0)
    persisting_count: int = Field(ge=0)
    items: list[FindingDeltaItemResponse] = Field(default_factory=list)


class VersionDiffResponse(ApiModel):
    dataset_id: UUID
    base_version_id: UUID
    target_version_id: UUID
    mode: Literal["keyed", "sequence"]
    key_columns: list[str] = Field(default_factory=list)
    suggested_key_columns: list[str] = Field(default_factory=list)
    base_columns: list[str] = Field(default_factory=list)
    target_columns: list[str] = Field(default_factory=list)
    shared_columns: list[str] = Field(default_factory=list)
    summary: DiffSummaryResponse
    column_changes: list[ColumnChangeResponse] = Field(default_factory=list)
    findings_delta: FindingsDeltaResponse
    rows: list[RowDiffItemResponse] = Field(default_factory=list)
    pagination: Pagination


__all__ = [
    "CategoricalDriftResponse",
    "ColumnChangeResponse",
    "ColumnDiffResponse",
    "DiffSummaryResponse",
    "DistributionDriftResponse",
    "FindingDeltaItemResponse",
    "FindingsDeltaResponse",
    "HistoryComparisonListResponse",
    "HistoryComparisonRequest",
    "HistoryComparisonResponse",
    "LineageEdgeResponse",
    "LineageResponse",
    "NumericDriftResponse",
    "RowDiffItemResponse",
    "SchemaDiffResponse",
    "ScoreDriftResponse",
    "ValueTransitionResponse",
    "VersionDiffResponse",
]

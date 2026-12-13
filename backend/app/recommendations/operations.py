"""Typed 10-operation constrained Polars catalog and declarative filter AST."""

from __future__ import annotations

import math
import re
from collections.abc import Sequence
from datetime import date, datetime, time, timedelta
from typing import Any, Literal

import polars as pl
from pydantic import BaseModel, Field, ValidationError, field_validator

from app.recommendations.exceptions import InvalidRecommendationStateError
from app.recommendations.types import OperationKind

FilterOp = Literal[
    "eq",
    "neq",
    "gt",
    "gte",
    "lt",
    "lte",
    "in",
    "is_null",
    "is_not_null",
    "contains",
    "regex_match",
    "regex_not_match",
]


class ColumnFilter(BaseModel):
    """Declarative single-column predicate compiled safely to a Polars expression."""

    column: str = Field(min_length=1, max_length=255)
    op: FilterOp
    value: Any = None


class CrossColumnCheck(BaseModel):
    """Declarative two-column comparison compiled safely to a Polars expression."""

    left_column: str = Field(min_length=1, max_length=255)
    op: Literal["eq", "neq", "gt", "gte", "lt", "lte"]
    right_column: str = Field(min_length=1, max_length=255)


class DropDuplicatesParams(BaseModel):
    subset_columns: list[str] | None = None
    keep: Literal["first", "last"] = "first"
    scope: str = "exact_rows"


class DropColumnParams(BaseModel):
    column: str = Field(min_length=1)
    strategy: str = "drop"


class ImputeMissingParams(BaseModel):
    column: str = Field(min_length=1)
    strategy: Literal["mean", "median", "mode", "constant"] = "mode"
    fill_value: Any = None


class CapOutliersParams(BaseModel):
    column: str = Field(min_length=1)
    lower: float | None = None
    upper: float | None = None
    threshold: float | None = None


class CastTypeParams(BaseModel):
    column: str = Field(min_length=1)
    target_type: Literal["integer", "float", "boolean", "date", "datetime", "string"] | None = None
    strict: bool = False
    reason: str | None = None


class GroupRareParams(BaseModel):
    column: str = Field(min_length=1)
    min_count: int = Field(default=5, ge=1, le=100_000)
    keep_values: list[str] | None = None
    bucket_label: str = Field(default="Other", min_length=1, max_length=64)


class ReplaceValuesParams(BaseModel):
    column: str = Field(min_length=1)
    mapping: dict[str, Any] = Field(min_length=1)
    case_sensitive: bool = True


class NormalizeTextParams(BaseModel):
    column: str = Field(min_length=1)
    trim: bool = True
    case: Literal["none", "lower", "upper", "title"] = "none"
    collapse_whitespace: bool = True


class FilterRowsParams(BaseModel):
    filters: list[ColumnFilter] = Field(min_length=1)
    action: Literal["keep", "remove"] = "remove"


class FillConditionalParams(BaseModel):
    column: str = Field(min_length=1)
    filters: list[ColumnFilter] = Field(min_length=1)
    new_value: Any = None


class SqlValidationCheck(BaseModel):
    """AI-prepared post-transform verification query evaluated against the transformed frame."""

    name: str = Field(min_length=2, max_length=120)
    sql: str = Field(min_length=6, max_length=2000)
    expect: Literal["zero_violations", "zero_rows", "non_empty"] = "zero_violations"

    @field_validator("sql")
    @classmethod
    def _validate_check_sql(cls, value: str) -> str:
        return validate_safe_sql(value)


class SqlTransformParams(BaseModel):
    sql: str = Field(min_length=10, max_length=10_000)
    validation_checks: list[SqlValidationCheck] | None = None
    expected_columns: list[str] | None = None
    expected_row_change: Literal["preserve", "reduce", "expand", "any"] | None = None


class ReviewParams(BaseModel):
    column: str | None = None
    reason: str = "manual_review"


_PARAM_SCHEMAS: dict[OperationKind, type[BaseModel]] = {
    OperationKind.DROP_DUPLICATES: DropDuplicatesParams,
    OperationKind.DROP_COLUMN: DropColumnParams,
    OperationKind.IMPUTE_MISSING: ImputeMissingParams,
    OperationKind.CAP_OUTLIERS: CapOutliersParams,
    OperationKind.CAST_TYPE: CastTypeParams,
    OperationKind.GROUP_RARE_CATEGORICAL: GroupRareParams,
    OperationKind.REPLACE_VALUES: ReplaceValuesParams,
    OperationKind.NORMALIZE_TEXT: NormalizeTextParams,
    OperationKind.FILTER_ROWS: FilterRowsParams,
    OperationKind.FILL_CONDITIONAL: FillConditionalParams,
    OperationKind.SQL_TRANSFORM: SqlTransformParams,
    OperationKind.REVIEW: ReviewParams,
}


def validate_operation_params(kind: OperationKind, params: dict[str, Any]) -> dict[str, Any]:
    """Validate and normalize operation parameters against the operation's Pydantic schema."""

    schema = _PARAM_SCHEMAS.get(kind)
    if schema is None:
        raise InvalidRecommendationStateError("unsupported_operation")
    try:
        model = schema.model_validate(params)
    except ValidationError as exc:
        raise InvalidRecommendationStateError(
            f"invalid_operation_params: {exc.errors()[0]['msg']}"
        ) from exc
    return model.model_dump(exclude_none=True)


def validate_filter_columns(
    filters: Sequence[ColumnFilter], available: Sequence[str]
) -> str | None:
    """Return the first missing column referenced by ``filters``, or ``None``."""

    available_set = set(available)
    for f in filters:
        if f.column not in available_set:
            return f.column
    return None


def compile_polars_filter(filters: Sequence[ColumnFilter]) -> pl.Expr:
    """Compile a sequence of declarative ``ColumnFilter`` items into a logical AND ``pl.Expr``."""

    if not filters:
        raise InvalidRecommendationStateError("empty_filters")
    expr: pl.Expr | None = None
    for item in filters:
        col = pl.col(item.column)
        op = item.op
        if op == "is_null":
            clause = col.is_null()
        elif op == "is_not_null":
            clause = col.is_not_null()
        elif op == "eq":
            clause = col.eq(item.value)
        elif op == "neq":
            clause = col.ne(item.value)
        elif op == "gt":
            clause = col.gt(item.value)
        elif op == "gte":
            clause = col.ge(item.value)
        elif op == "lt":
            clause = col.lt(item.value)
        elif op == "lte":
            clause = col.le(item.value)
        elif op == "in":
            values = (
                list(item.value) if isinstance(item.value, (list, tuple, set)) else [item.value]
            )
            clause = col.is_in(values)
        elif op == "contains":
            clause = (
                col.cast(pl.String, strict=False)
                .str.contains(str(item.value or ""), literal=True)
                .fill_null(False)
            )
        elif op == "regex_match":
            clause = (
                col.cast(pl.String, strict=False)
                .str.contains(str(item.value or ""))
                .fill_null(False)
            )
        elif op == "regex_not_match":
            clause = (
                ~col.cast(pl.String, strict=False).str.contains(str(item.value or ""))
            ).fill_null(False)
        else:  # pragma: no cover - guarded by FilterOp Literal
            raise InvalidRecommendationStateError(f"unsupported_filter_op:{op}")
        expr = clause if expr is None else (expr & clause)
    assert expr is not None
    return expr


def compile_cross_column_check(check: CrossColumnCheck) -> pl.Expr:
    """Compile a two-column invariant comparison into a Polars expression."""

    left = pl.col(check.left_column)
    right = pl.col(check.right_column)
    if check.op == "eq":
        return left.eq(right)
    if check.op == "neq":
        return left.ne(right)
    if check.op == "gt":
        return left.gt(right)
    if check.op == "gte":
        return left.ge(right)
    if check.op == "lt":
        return left.lt(right)
    return left.le(right)


def json_safe_value(value: Any) -> Any:
    """Normalize Polars Python values for JSONB storage."""

    if value is None:
        return None
    if isinstance(value, float) and (math.isnan(value) or math.isinf(value)):
        return None
    if isinstance(value, (datetime, date, time)):
        return value.isoformat()
    if isinstance(value, timedelta):
        return str(value)
    if isinstance(value, bytes):
        return f"<{len(value)} bytes>"
    if isinstance(value, list):
        return [json_safe_value(v) for v in value]
    if isinstance(value, dict):
        return {str(k): json_safe_value(v) for k, v in value.items()}
    return value


_FORBIDDEN_SQL_RE = re.compile(
    r"\b(DROP|DELETE|INSERT|UPDATE|ALTER|CREATE|ATTACH|DETACH|COPY|PRAGMA|TRUNCATE|GRANT|REVOKE|EXEC|CALL)\b",
    re.IGNORECASE,
)


def _strip_sql_literals(sql: str) -> str:
    """Remove single-quoted string literals so keyword checks only inspect SQL syntax."""

    return re.sub(r"'(?:''|[^'])*'", "''", sql)


def validate_safe_sql(sql: str) -> str:
    """Ensure SQL is a single read-only SELECT / WITH query against the ``dataset`` table."""

    cleaned = sql.strip().rstrip(";").strip()
    if not cleaned:
        raise InvalidRecommendationStateError("empty_sql")
    stripped = _strip_sql_literals(cleaned)
    if ";" in stripped:
        raise InvalidRecommendationStateError("multi_statement_sql_forbidden")
    if _FORBIDDEN_SQL_RE.search(stripped):
        raise InvalidRecommendationStateError("mutating_sql_forbidden")
    leading = stripped.lstrip("(").strip().upper()
    if not (leading.startswith("SELECT") or leading.startswith("WITH")):
        raise InvalidRecommendationStateError("sql_must_be_select")
    return cleaned


def execute_sql_transform(frame: pl.DataFrame, sql: str) -> pl.DataFrame:
    """Execute a safe Polars SQL SELECT query against ``dataset`` and return the new frame."""

    cleaned = validate_safe_sql(sql)
    try:
        ctx = pl.SQLContext(dataset=frame, eager=True)
        result = ctx.execute(cleaned)
    except Exception as exc:
        raise InvalidRecommendationStateError(f"sql_execution_failed: {exc}") from exc
    if not isinstance(result, pl.DataFrame) or result.width == 0:
        raise InvalidRecommendationStateError("sql_returned_no_columns")
    return result


def compute_sample_diffs(
    before: pl.DataFrame,
    after: pl.DataFrame,
    *,
    focus_columns: Sequence[str] = (),
    max_diffs: int = 5,
) -> list[dict[str, Any]]:
    """Build up to ``max_diffs`` before/after row examples for preview inspection."""

    diffs: list[dict[str, Any]] = []
    if before.height == 0:
        return diffs

    before_cols = list(before.columns)
    after_cols = list(after.columns)

    # Column drop diff: show sample rows with the dropped column highlighted.
    if len(after_cols) < len(before_cols):
        dropped = [c for c in before_cols if c not in after_cols]
        cols_to_show = (list(focus_columns) or dropped)[:4]
        for idx, row in enumerate(before.head(max_diffs).to_dicts()):
            diffs.append(
                {
                    "row_index": idx + 1,
                    "before": {c: json_safe_value(row.get(c)) for c in cols_to_show},
                    "after": {c: "<column removed>" for c in dropped},
                }
            )
        return diffs

    # Row removal diff (drop_duplicates / filter_rows): find dropped rows via anti-join.
    if after.height < before.height:
        preview_cols = (list(focus_columns) or before_cols)[:5]
        try:
            removed = before.join(after, on=before_cols, how="anti")
            for idx, row in enumerate(removed.head(max_diffs).to_dicts()):
                diffs.append(
                    {
                        "row_index": idx + 1,
                        "before": {c: json_safe_value(row.get(c)) for c in preview_cols},
                        "after": None,
                    }
                )
            return diffs
        except pl.exceptions.PolarsError:
            return diffs

    # Cell-level / schema / order modification diff across aligned row count.
    if after.height == before.height:
        common_cols = [c for c in before_cols if c in after_cols]
        removed_cols = [c for c in before_cols if c not in after_cols]
        added_cols = [c for c in after_cols if c not in before_cols]
        dtype_changed = [c for c in common_cols if str(before.schema[c]) != str(after.schema[c])]
        compare_cols = [c for c in (list(focus_columns) or before_cols) if c in after_cols]
        if compare_cols:
            b_rows = before.select(compare_cols).to_dicts()
            a_rows = after.select(compare_cols).to_dicts()
            for idx, (b_row, a_row) in enumerate(zip(b_rows, a_rows, strict=False)):
                changed_cols = [c for c in compare_cols if b_row.get(c) != a_row.get(c)]
                if not changed_cols:
                    continue
                b_full = before.slice(idx, 1).to_dicts()[0]
                a_full = after.slice(idx, 1).to_dicts()[0]
                b_pick = list(dict.fromkeys([*changed_cols[:4], *removed_cols[:2]]))[:5]
                a_pick = list(dict.fromkeys([*changed_cols[:4], *added_cols[:2]]))[:5]
                diffs.append(
                    {
                        "row_index": idx + 1,
                        "before": {c: json_safe_value(b_full.get(c)) for c in b_pick},
                        "after": {c: json_safe_value(a_full.get(c)) for c in a_pick},
                    }
                )
                if len(diffs) >= max_diffs:
                    break
        if not diffs and (removed_cols or added_cols or dtype_changed or not before.equals(after)):
            b_pick = list(dict.fromkeys([*removed_cols, *before_cols]))[:4]
            a_pick = list(dict.fromkeys([*added_cols, *after_cols]))[:4]
            b_rows = before.select(b_pick).head(max_diffs).to_dicts()
            a_rows = after.select(a_pick).head(max_diffs).to_dicts()
            for idx, (b_row, a_row) in enumerate(zip(b_rows, a_rows, strict=False)):
                diffs.append(
                    {
                        "row_index": idx + 1,
                        "before": {c: json_safe_value(b_row.get(c)) for c in b_pick},
                        "after": {c: json_safe_value(a_row.get(c)) for c in a_pick},
                    }
                )
        return diffs

    # Row-expanding transforms (e.g., UNNEST / JOIN / SQL expansion).
    if after.height > before.height:
        b_pick = before_cols[:4]
        a_pick = after_cols[:4]
        b_rows = before.select(b_pick).head(max_diffs).to_dicts()
        a_rows = after.select(a_pick).head(max_diffs).to_dicts()
        for idx, a_row in enumerate(a_rows):
            b_row = b_rows[idx] if idx < len(b_rows) else {}
            diffs.append(
                {
                    "row_index": idx + 1,
                    "before": {c: json_safe_value(b_row.get(c)) for c in b_pick} if b_row else {},
                    "after": {c: json_safe_value(a_row.get(c)) for c in a_pick},
                }
            )
    return diffs

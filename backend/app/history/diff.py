"""Bounded row-, cell-, and column-level diff between two immutable dataset versions."""

from __future__ import annotations

import json
import math
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any, Literal

import polars as pl

from app.ingestion.readers.csv import scan_csv_resilient
from app.ingestion.types import DatasetFormat
from app.recommendations.operations import json_safe_value

DiffRowStatus = Literal["added", "removed", "modified", "unchanged"]
DiffStatusFilter = Literal["all", "changed", "added", "removed", "modified", "unchanged"]

MAX_DIFF_ROWS = 25_000


@dataclass(frozen=True)
class DiffSummary:
    base_rows: int
    target_rows: int
    row_delta: int
    added_rows: int
    removed_rows: int
    modified_rows: int
    unchanged_rows: int
    changed_cells: int
    sampled: bool
    sample_limit: int


@dataclass(frozen=True)
class ValueTransition:
    from_value: Any
    to_value: Any
    count: int


@dataclass(frozen=True)
class ColumnChangeItem:
    column: str
    change_type: Literal["shared", "added", "removed"]
    base_dtype: str | None
    target_dtype: str | None
    nulls_base: int
    nulls_target: int
    nulls_delta: int
    distinct_base: int
    distinct_target: int
    modified_cells_count: int
    top_transitions: tuple[ValueTransition, ...] = field(default_factory=tuple)


@dataclass(frozen=True)
class RowDiffItem:
    status: DiffRowStatus
    key: dict[str, Any] | None
    base_row_index: int | None
    target_row_index: int | None
    changed_columns: tuple[str, ...]
    cell_diffs: dict[str, dict[str, Any]]
    base_row: dict[str, Any] | None
    target_row: dict[str, Any] | None


@dataclass(frozen=True)
class VersionDiffResult:
    mode: Literal["keyed", "sequence"]
    key_columns: tuple[str, ...]
    suggested_key_columns: tuple[str, ...]
    base_columns: tuple[str, ...]
    target_columns: tuple[str, ...]
    shared_columns: tuple[str, ...]
    summary: DiffSummary
    column_changes: tuple[ColumnChangeItem, ...]
    rows: tuple[RowDiffItem, ...]
    total_filtered_rows: int


def load_version_frame_for_diff(
    path: Path,
    fmt: DatasetFormat,
    *,
    infer_schema_length: int,
    max_rows: int = MAX_DIFF_ROWS,
) -> tuple[pl.DataFrame, bool]:
    """Load up to ``max_rows + 1`` rows so callers know if truncation occurred."""
    if fmt is DatasetFormat.CSV:
        lazy = scan_csv_resilient(path, infer_schema_length=infer_schema_length)
    elif fmt is DatasetFormat.PARQUET:
        lazy = pl.scan_parquet(path)
    else:
        raise ValueError(f"Unsupported dataset format: {fmt}")

    frame = lazy.head(max_rows + 1).collect()
    if frame.height > max_rows:
        return frame.head(max_rows), True
    return frame, False


def _cells_equal(left: Any, right: Any) -> bool:
    if left is None and right is None:
        return True
    if left is None or right is None:
        return False
    if isinstance(left, bool) or isinstance(right, bool):
        return bool(left) is bool(right) and type(left) is type(right)
    if isinstance(left, (int, float)) and isinstance(right, (int, float)):
        lf = float(left)
        rf = float(right)
        if math.isnan(lf) and math.isnan(rf):
            return True
        if math.isnan(lf) or math.isnan(rf):
            return False
        return math.isclose(lf, rf, rel_tol=1e-9, abs_tol=1e-12)
    return left == right


def _normalize_row(raw: dict[str, Any]) -> dict[str, Any]:
    return {col: json_safe_value(val) for col, val in raw.items()}


def _suggest_key_columns(
    base_df: pl.DataFrame,
    target_df: pl.DataFrame,
    shared_cols: list[str],
) -> list[str]:
    if not shared_cols:
        return []
    candidates: list[tuple[int, float, str]] = []
    id_hints = ("id", "_id", "uuid", "code", "key", "email", "sku")
    for col in shared_cols:
        b_series = base_df[col]
        t_series = target_df[col]
        b_non_null = max(base_df.height - int(b_series.null_count()), 1)
        t_non_null = max(target_df.height - int(t_series.null_count()), 1)
        b_ratio = b_series.drop_nulls().n_unique() / b_non_null if base_df.height else 0.0
        t_ratio = t_series.drop_nulls().n_unique() / t_non_null if target_df.height else 0.0
        min_ratio = min(b_ratio, t_ratio)
        lowered = col.lower()
        has_name_hint = any(
            lowered == hint or lowered.endswith(f"_{hint}") for hint in id_hints
        )
        if min_ratio >= 0.999 and (b_series.null_count() == 0 and t_series.null_count() == 0):
            candidates.append((2 if has_name_hint else 1, min_ratio, col))
        elif has_name_hint and min_ratio >= 0.85:
            candidates.append((1, min_ratio, col))

    candidates.sort(key=lambda item: (-item[0], -item[1], shared_cols.index(item[2])))
    return [col for _, _, col in candidates[:3]]


def _key_token(value: Any) -> str:
    if value is None:
        return "\x00NULL"
    return f"{type(value).__name__}:{value}"


def _transition_token(value: Any) -> str:
    return json.dumps(value, sort_keys=True, default=str)


def compute_version_diff(
    base_df: pl.DataFrame,
    target_df: pl.DataFrame,
    *,
    key_columns: list[str] | None = None,
    status_filter: DiffStatusFilter = "changed",
    page: int = 1,
    page_size: int = 50,
    sampled: bool = False,
    sample_limit: int = MAX_DIFF_ROWS,
) -> VersionDiffResult:
    """Compute bounded row, cell, and column-impact diffs between two frames."""
    base_cols = list(base_df.columns)
    target_cols = list(target_df.columns)
    target_set = set(target_cols)
    base_set = set(base_cols)
    shared_cols = [col for col in base_cols if col in target_set]
    suggested_keys = _suggest_key_columns(base_df, target_df, shared_cols)

    active_keys = [col for col in (key_columns or []) if col in base_set and col in target_set]
    mode: Literal["keyed", "sequence"] = "keyed" if active_keys else "sequence"

    base_rows = [_normalize_row(row) for row in base_df.to_dicts()]
    target_rows = [_normalize_row(row) for row in target_df.to_dicts()]

    diff_items: list[RowDiffItem] = []
    transition_counts: dict[str, Counter[tuple[str, str]]] = defaultdict(Counter)
    transition_values: dict[tuple[str, str, str], tuple[Any, Any]] = {}
    modified_cell_counts: Counter[str] = Counter()

    def _compare_pair(
        b_idx: int,
        t_idx: int,
        key_payload: dict[str, Any] | None = None,
    ) -> RowDiffItem:
        b_row = base_rows[b_idx]
        t_row = target_rows[t_idx]
        changed_cols: list[str] = []
        cell_diffs: dict[str, dict[str, Any]] = {}
        for col in shared_cols:
            b_val = b_row.get(col)
            t_val = t_row.get(col)
            if not _cells_equal(b_val, t_val):
                changed_cols.append(col)
                cell_diffs[col] = {"before": b_val, "after": t_val}
                modified_cell_counts[col] += 1
                if len(transition_counts[col]) < 200:
                    btok = _transition_token(b_val)
                    ttok = _transition_token(t_val)
                    transition_counts[col][(btok, ttok)] += 1
                    transition_values[(col, btok, ttok)] = (b_val, t_val)
        status: DiffRowStatus = "modified" if changed_cols else "unchanged"
        return RowDiffItem(
            status=status,
            key=key_payload,
            base_row_index=b_idx,
            target_row_index=t_idx,
            changed_columns=tuple(changed_cols),
            cell_diffs=cell_diffs,
            base_row=b_row,
            target_row=t_row,
        )

    if mode == "keyed":
        occ_base: Counter[tuple[str, ...]] = Counter()
        base_by_key: dict[tuple[tuple[str, ...], int], int] = {}
        for idx, row in enumerate(base_rows):
            kt = tuple(_key_token(row.get(col)) for col in active_keys)
            occ = occ_base[kt]
            occ_base[kt] = occ + 1
            base_by_key[(kt, occ)] = idx

        occ_target: Counter[tuple[str, ...]] = Counter()
        matched_base_indices: set[int] = set()
        for t_idx, row in enumerate(target_rows):
            kt = tuple(_key_token(row.get(col)) for col in active_keys)
            occ = occ_target[kt]
            occ_target[kt] = occ + 1
            key_dict = {col: row.get(col) for col in active_keys}
            b_idx = base_by_key.get((kt, occ))
            if b_idx is None:
                diff_items.append(
                    RowDiffItem(
                        status="added",
                        key=key_dict,
                        base_row_index=None,
                        target_row_index=t_idx,
                        changed_columns=(),
                        cell_diffs={},
                        base_row=None,
                        target_row=row,
                    )
                )
            else:
                matched_base_indices.add(b_idx)
                diff_items.append(_compare_pair(b_idx, t_idx, key_payload=key_dict))

        for b_idx, row in enumerate(base_rows):
            if b_idx not in matched_base_indices:
                key_dict = {col: row.get(col) for col in active_keys}
                diff_items.append(
                    RowDiffItem(
                        status="removed",
                        key=key_dict,
                        base_row_index=b_idx,
                        target_row_index=None,
                        changed_columns=(),
                        cell_diffs={},
                        base_row=row,
                        target_row=None,
                    )
                )
    else:
        base_sigs = [
            json.dumps([row.get(c) for c in shared_cols], sort_keys=True, default=str)
            for row in base_rows
        ]
        target_sigs = [
            json.dumps([row.get(c) for c in shared_cols], sort_keys=True, default=str)
            for row in target_rows
        ]
        matcher = SequenceMatcher(None, base_sigs, target_sigs, autojunk=False)
        for tag, i1, i2, j1, j2 in matcher.get_opcodes():
            if tag == "equal":
                for offset in range(i2 - i1):
                    diff_items.append(_compare_pair(i1 + offset, j1 + offset))
            elif tag == "replace":
                paired = min(i2 - i1, j2 - j1)
                for offset in range(paired):
                    diff_items.append(_compare_pair(i1 + offset, j1 + offset))
                for b_idx in range(i1 + paired, i2):
                    diff_items.append(
                        RowDiffItem(
                            status="removed",
                            key=None,
                            base_row_index=b_idx,
                            target_row_index=None,
                            changed_columns=(),
                            cell_diffs={},
                            base_row=base_rows[b_idx],
                            target_row=None,
                        )
                    )
                for t_idx in range(j1 + paired, j2):
                    diff_items.append(
                        RowDiffItem(
                            status="added",
                            key=None,
                            base_row_index=None,
                            target_row_index=t_idx,
                            changed_columns=(),
                            cell_diffs={},
                            base_row=None,
                            target_row=target_rows[t_idx],
                        )
                    )
            elif tag == "delete":
                for b_idx in range(i1, i2):
                    diff_items.append(
                        RowDiffItem(
                            status="removed",
                            key=None,
                            base_row_index=b_idx,
                            target_row_index=None,
                            changed_columns=(),
                            cell_diffs={},
                            base_row=base_rows[b_idx],
                            target_row=None,
                        )
                    )
            elif tag == "insert":
                for t_idx in range(j1, j2):
                    diff_items.append(
                        RowDiffItem(
                            status="added",
                            key=None,
                            base_row_index=None,
                            target_row_index=t_idx,
                            changed_columns=(),
                            cell_diffs={},
                            base_row=None,
                            target_row=target_rows[t_idx],
                        )
                    )

    added_count = sum(1 for item in diff_items if item.status == "added")
    removed_count = sum(1 for item in diff_items if item.status == "removed")
    modified_count = sum(1 for item in diff_items if item.status == "modified")
    unchanged_count = sum(1 for item in diff_items if item.status == "unchanged")
    changed_cells = sum(len(item.changed_columns) for item in diff_items)

    all_col_names = list(dict.fromkeys([*base_cols, *target_cols]))
    column_changes: list[ColumnChangeItem] = []
    for col in all_col_names:
        in_base = col in base_set
        in_target = col in target_set
        change_type: Literal["shared", "added", "removed"]
        if in_base and in_target:
            change_type = "shared"
        elif in_target:
            change_type = "added"
        else:
            change_type = "removed"
        b_nulls = int(base_df[col].null_count()) if in_base else 0
        t_nulls = int(target_df[col].null_count()) if in_target else 0
        b_distinct = int(base_df[col].drop_nulls().n_unique()) if in_base else 0
        t_distinct = int(target_df[col].drop_nulls().n_unique()) if in_target else 0
        top_trans = tuple(
            ValueTransition(
                from_value=transition_values[(col, btok, ttok)][0],
                to_value=transition_values[(col, btok, ttok)][1],
                count=cnt,
            )
            for (btok, ttok), cnt in transition_counts[col].most_common(5)
        )
        column_changes.append(
            ColumnChangeItem(
                column=col,
                change_type=change_type,
                base_dtype=str(base_df.schema[col]) if in_base else None,
                target_dtype=str(target_df.schema[col]) if in_target else None,
                nulls_base=b_nulls,
                nulls_target=t_nulls,
                nulls_delta=t_nulls - b_nulls,
                distinct_base=b_distinct,
                distinct_target=t_distinct,
                modified_cells_count=int(modified_cell_counts[col]),
                top_transitions=top_trans,
            )
        )

    if status_filter == "changed":
        filtered = [item for item in diff_items if item.status != "unchanged"]
    elif status_filter == "all":
        filtered = diff_items
    else:
        filtered = [item for item in diff_items if item.status == status_filter]

    status_rank = {"modified": 0, "added": 1, "removed": 2, "unchanged": 3}
    filtered.sort(
        key=lambda item: (
            status_rank.get(item.status, 9),
            item.target_row_index if item.target_row_index is not None else 10**9,
            item.base_row_index if item.base_row_index is not None else 10**9,
        )
    )

    offset = max(page - 1, 0) * page_size
    paged_rows = tuple(filtered[offset : offset + page_size])

    summary = DiffSummary(
        base_rows=base_df.height,
        target_rows=target_df.height,
        row_delta=target_df.height - base_df.height,
        added_rows=added_count,
        removed_rows=removed_count,
        modified_rows=modified_count,
        unchanged_rows=unchanged_count,
        changed_cells=changed_cells,
        sampled=sampled,
        sample_limit=sample_limit,
    )

    return VersionDiffResult(
        mode=mode,
        key_columns=tuple(active_keys),
        suggested_key_columns=tuple(suggested_keys),
        base_columns=tuple(base_cols),
        target_columns=tuple(target_cols),
        shared_columns=tuple(shared_cols),
        summary=summary,
        column_changes=tuple(column_changes),
        rows=paged_rows,
        total_filtered_rows=len(filtered),
    )


__all__ = [
    "ColumnChangeItem",
    "DiffRowStatus",
    "DiffStatusFilter",
    "DiffSummary",
    "MAX_DIFF_ROWS",
    "RowDiffItem",
    "ValueTransition",
    "VersionDiffResult",
    "compute_version_diff",
    "load_version_frame_for_diff",
]

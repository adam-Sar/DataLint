"""Streaming structural metadata extraction and resilient CSV reading."""

from __future__ import annotations

import csv
import re
from pathlib import Path
from typing import Any

import polars as pl

from app.ingestion.exceptions import InvalidDatasetFileError
from app.ingestion.types import ColumnMetadata, DatasetMetadata, LogicalDataType

_CANDIDATE_DELIMITERS: tuple[str, ...] = (",", ";", "\t", "|")


def detect_csv_delimiter(path: Path) -> str:
    """Pick comma by default; switch to ; / tab / | if comma leaves <=1 column."""

    try:
        with path.open("r", encoding="utf-8-sig", errors="replace", newline="") as source:
            lines: list[str] = []
            for _ in range(5):
                line = source.readline()
                if not line:
                    break
                if line.strip():
                    lines.append(line)
    except OSError:
        return ","

    if not lines:
        return ","

    def _col_count(delim: str, raw_line: str) -> int:
        try:
            row = next(csv.reader([raw_line], delimiter=delim, strict=False), [])
            return len(row)
        except csv.Error:
            return 1

    comma_cols = _col_count(",", lines[0])
    if comma_cols > 1:
        return ","

    for delim in _CANDIDATE_DELIMITERS[1:]:
        header_cols = _col_count(delim, lines[0])
        if header_cols > 1 and (len(lines) == 1 or _col_count(delim, lines[1]) >= 2):
            return delim
    return ","


def _csv_scan_attempts(
    *,
    separator: str,
    infer_schema_length: int,
) -> tuple[dict[str, Any], ...]:
    """Ordered Polars CSV options from strict typed parse to quote/ragged-tolerant."""

    return (
        {
            "separator": separator,
            "has_header": True,
            "infer_schema_length": infer_schema_length,
            "try_parse_dates": True,
            "encoding": "utf8",
            "ignore_errors": False,
            "truncate_ragged_lines": False,
            "raise_if_empty": True,
        },
        {
            "separator": separator,
            "has_header": True,
            "infer_schema_length": infer_schema_length,
            "try_parse_dates": True,
            "encoding": "utf8-lossy",
            "ignore_errors": True,
            "truncate_ragged_lines": True,
            "raise_if_empty": True,
        },
        {
            "separator": separator,
            "has_header": True,
            "infer_schema_length": infer_schema_length,
            "try_parse_dates": True,
            "encoding": "utf8-lossy",
            "ignore_errors": True,
            "truncate_ragged_lines": True,
            "quote_char": None,
            "raise_if_empty": True,
        },
        {
            "separator": separator,
            "has_header": True,
            "infer_schema_length": 0,
            "try_parse_dates": False,
            "encoding": "utf8-lossy",
            "ignore_errors": True,
            "truncate_ragged_lines": True,
            "quote_char": None,
            "raise_if_empty": True,
        },
    )


def _resolve_csv_options(
    path: Path,
    *,
    infer_schema_length: int,
    probe_rows: int = 2000,
) -> dict[str, Any]:
    """Select the strictest Polars CSV option set that cleanly parses a bounded probe."""

    sep = detect_csv_delimiter(path)
    last_exc: Exception | None = None
    for opts in _csv_scan_attempts(separator=sep, infer_schema_length=infer_schema_length):
        try:
            pl.scan_csv(path, **opts).head(probe_rows).collect()
            return opts
        except (OSError, UnicodeError, pl.exceptions.PolarsError, ValueError) as exc:
            last_exc = exc
            continue
    if last_exc is not None:
        raise last_exc
    return _csv_scan_attempts(separator=sep, infer_schema_length=infer_schema_length)[0]


_BLANK_DUP_RE = re.compile(r"^_duplicated_\d+$")


def _blank_header_rename_map(columns: list[str]) -> dict[str, str]:
    """Generate deterministic non-empty column names for missing CSV header fields."""
    used = {
        c
        for c in columns
        if c.strip() and not _BLANK_DUP_RE.match(c)
    }
    rename_map: dict[str, str] = {}
    for idx, col in enumerate(columns, start=1):
        if col.strip() and not _BLANK_DUP_RE.match(col):
            continue
        candidate = f"unnamed_col_{idx}"
        suffix = 1
        while candidate in used:
            candidate = f"unnamed_col_{idx}_{suffix}"
            suffix += 1
        used.add(candidate)
        rename_map[col] = candidate
    return rename_map


def scan_csv_resilient(
    path: Path,
    *,
    infer_schema_length: int = 10_000,
) -> pl.LazyFrame:
    """Return a lazy CSV scan configured to survive ragged rows, quotes, and mixed types."""

    opts = _resolve_csv_options(path, infer_schema_length=infer_schema_length)
    lazy = pl.scan_csv(path, **opts)
    rename_map = _blank_header_rename_map(lazy.collect_schema().names())
    if rename_map:
        lazy = lazy.rename(rename_map)
    return lazy


def read_csv_resilient(
    path: Path,
    *,
    infer_schema_length: int = 10_000,
    n_rows: int | None = None,
) -> pl.DataFrame:
    """Read a CSV DataFrame with progressive fallback for ragged rows and broken quotes."""

    sep = detect_csv_delimiter(path)
    last_exc: Exception | None = None
    for opts in _csv_scan_attempts(separator=sep, infer_schema_length=infer_schema_length):
        read_opts = {k: v for k, v in opts.items() if k != "raise_if_empty"}
        if n_rows is not None:
            read_opts["n_rows"] = n_rows
        try:
            frame = pl.read_csv(path, **read_opts)
            if frame.width == 0:
                continue
            rename_map = _blank_header_rename_map(list(frame.columns))
            if rename_map:
                frame = frame.rename(rename_map)
            return frame
        except (OSError, UnicodeError, pl.exceptions.PolarsError, ValueError) as exc:
            last_exc = exc
            continue
    assert last_exc is not None
    raise last_exc


def _logical_type(dtype: pl.DataType) -> LogicalDataType:
    if dtype == pl.Boolean:
        return LogicalDataType.BOOLEAN
    if dtype.is_integer():
        return LogicalDataType.INTEGER
    if dtype.is_float():
        return LogicalDataType.FLOAT
    if dtype.is_decimal():
        return LogicalDataType.DECIMAL
    if dtype in {pl.String, pl.Categorical, pl.Enum}:
        return LogicalDataType.STRING
    if dtype == pl.Date:
        return LogicalDataType.DATE
    if isinstance(dtype, pl.Datetime):
        return LogicalDataType.DATETIME
    if dtype == pl.Time:
        return LogicalDataType.TIME
    if isinstance(dtype, pl.Duration):
        return LogicalDataType.DURATION
    if dtype == pl.Binary:
        return LogicalDataType.BINARY
    if isinstance(dtype, (pl.List, pl.Array)):
        return LogicalDataType.LIST
    if isinstance(dtype, pl.Struct):
        return LogicalDataType.STRUCT
    return LogicalDataType.UNKNOWN


def _physical_type(dtype: pl.DataType) -> str:
    if isinstance(dtype, pl.Struct):
        return "struct"
    if isinstance(dtype, (pl.List, pl.Array)):
        return "list"
    return str(dtype)


def columns_from_polars_schema(schema: pl.Schema) -> tuple[ColumnMetadata, ...]:
    """Convert a Polars schema into ordered column metadata records."""

    return tuple(
        ColumnMetadata(
            name=name,
            ordinal_position=position,
            physical_type=_physical_type(dtype),
            logical_type=_logical_type(dtype),
            nullable=None,
        )
        for position, (name, dtype) in enumerate(schema.items(), start=1)
    )


class CsvMetadataReader:
    """Infer a bounded schema sample, then count rows through Polars streaming execution."""

    def __init__(self, infer_schema_length: int) -> None:
        self.infer_schema_length = infer_schema_length

    def read_metadata(self, path: Path) -> DatasetMetadata:
        try:
            lazy_frame = scan_csv_resilient(path, infer_schema_length=self.infer_schema_length)
            schema = lazy_frame.collect_schema()
            row_count_frame = lazy_frame.select(pl.len().alias("row_count")).collect(
                engine="streaming"
            )
            row_count = int(row_count_frame.item(0, "row_count"))
        except (OSError, UnicodeError, pl.exceptions.PolarsError, ValueError) as exc:
            raise InvalidDatasetFileError("csv_parse_failed") from exc

        columns = columns_from_polars_schema(schema)
        if not columns:
            raise InvalidDatasetFileError("missing_columns")
        return DatasetMetadata(row_count=row_count, columns=columns)

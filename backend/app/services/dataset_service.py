"""Orchestrate safe uploads across storage, metadata readers, and PostgreSQL."""

import logging
import math
import re
import shutil
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path
from typing import Any, Literal, TypeVar
from uuid import UUID, uuid4

import polars as pl
from fastapi import UploadFile
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.db.models.dataset import Dataset, DatasetColumn, DatasetVersion
from app.db.repositories.datasets import DatasetRepository
from app.ingestion.exceptions import InvalidDatasetFileError
from app.ingestion.readers.csv import scan_csv_resilient
from app.ingestion.readers.registry import MetadataReaderRegistry
from app.ingestion.types import DatasetFormat, DatasetVersionStatus, StagedUpload
from app.ingestion.validators.files import DatasetFileValidator, normalize_original_filename
from app.services.exceptions import (
    DatasetLimitExceededError,
    DatasetNotFoundError,
    DatasetVersionNotFoundError,
)
from app.storage.files import FileStorage, LocalFileStorage

logger = logging.getLogger(__name__)
T = TypeVar("T")


@dataclass(frozen=True, slots=True)
class Page[T]:
    items: tuple[T, ...]
    total_items: int


class DatasetService:
    """Maintain the DB/file compensation boundary for immutable original uploads."""

    def __init__(
        self,
        *,
        session: Session,
        repository: DatasetRepository,
        storage: FileStorage,
        validator: DatasetFileValidator,
        readers: MetadataReaderRegistry,
        settings: Settings,
    ) -> None:
        self.session = session
        self.repository = repository
        self.storage = storage
        self.validator = validator
        self.readers = readers
        self.settings = settings

    def ingest(
        self,
        *,
        upload: UploadFile,
        name: str,
        description: str | None,
        owner_id: UUID,
    ) -> Dataset:
        if self.repository.count_for_owner(owner_id) >= self.settings.max_datasets_per_user:
            raise DatasetLimitExceededError(self.settings.max_datasets_per_user)
        original_filename = normalize_original_filename(upload.filename)
        staged: StagedUpload | None = None
        storage_key: str | None = None
        promoted = False
        try:
            staged = self.storage.stage(
                upload.file,
                original_filename=original_filename,
                media_type=upload.content_type,
                max_size_bytes=self.settings.max_upload_size_bytes,
                chunk_size_bytes=self.settings.upload_chunk_size_bytes,
            )
            dataset_format = self.validator.validate(staged)
            metadata = self.readers.read(dataset_format, staged.path)

            dataset_id = uuid4()
            version_id = uuid4()
            storage_key = (
                f"datasets/{dataset_id}/versions/{version_id}/original.{dataset_format.value}"
            )
            self.storage.promote(staged, storage_key)
            promoted = True

            description_value = description.strip() if description is not None else ""
            normalized_description = description_value or None
            dataset = Dataset(
                id=dataset_id,
                owner_id=owner_id,
                name=name.strip(),
                description=normalized_description,
            )
            version = DatasetVersion(
                id=version_id,
                dataset_id=dataset_id,
                version_number=1,
                format=dataset_format,
                status=DatasetVersionStatus.STORED,
                original_filename=original_filename,
                media_type=upload.content_type,
                storage_key=storage_key,
                content_sha256=staged.content_sha256,
                size_bytes=staged.size_bytes,
                row_count=metadata.row_count,
                column_count=metadata.column_count,
            )
            version.columns.extend(
                DatasetColumn(
                    dataset_version_id=version_id,
                    name=column.name,
                    ordinal_position=column.ordinal_position,
                    physical_type=column.physical_type,
                    logical_type=column.logical_type,
                    nullable=column.nullable,
                )
                for column in metadata.columns
            )
            dataset.versions.append(version)
            self.repository.add(dataset)
            self.session.commit()
            return dataset
        except Exception:
            self.session.rollback()
            if promoted and storage_key is not None:
                self._delete_after_failure(storage_key)
            elif staged is not None:
                self.storage.discard_stage(staged)
            raise

    def get(self, dataset_id: UUID) -> Dataset:
        dataset = self.repository.get(dataset_id)
        if dataset is None:
            raise DatasetNotFoundError(dataset_id)
        return dataset

    def list_datasets(
        self,
        *,
        page: int,
        page_size: int,
        owner_id: UUID,
    ) -> Page[Dataset]:
        datasets, total = self.repository.list_datasets(
            offset=(page - 1) * page_size,
            limit=page_size,
            owner_id=owner_id,
        )
        return Page(items=tuple(datasets), total_items=total)

    def list_versions(
        self,
        dataset_id: UUID,
        *,
        page: int,
        page_size: int,
    ) -> Page[DatasetVersion]:
        if not self.repository.exists(dataset_id):
            raise DatasetNotFoundError(dataset_id)
        versions, total = self.repository.list_dataset_versions(
            dataset_id,
            offset=(page - 1) * page_size,
            limit=page_size,
        )
        return Page(items=tuple(versions), total_items=total)

    def get_version(self, dataset_id: UUID, version_id: UUID) -> DatasetVersion:
        if not self.repository.exists(dataset_id):
            raise DatasetNotFoundError(dataset_id)
        version = self.repository.get_version(dataset_id, version_id)
        if version is None:
            raise DatasetVersionNotFoundError(dataset_id, version_id)
        return version

    def version_file_path(self, dataset_id: UUID, version_id: UUID) -> tuple[DatasetVersion, Path]:
        version = self.get_version(dataset_id, version_id)
        try:
            path = self.storage.path_for(version.storage_key)
        except ValueError as exc:
            raise InvalidDatasetFileError("invalid_storage_key") from exc
        if not path.is_file():
            raise InvalidDatasetFileError("dataset_file_missing")
        return version, path

    def preview_rows(
        self,
        dataset_id: UUID,
        version_id: UUID,
        *,
        page: int,
        page_size: int,
        sort_by: str | None = None,
        sort_dir: Literal["asc", "desc"] = "asc",
    ) -> tuple[DatasetVersion, list[str], list[dict[str, Any]]]:
        version, path = self.version_file_path(dataset_id, version_id)
        offset = (page - 1) * page_size
        fmt = DatasetFormat(version.format)
        try:
            if fmt is DatasetFormat.CSV:
                lazy = scan_csv_resilient(
                    path,
                    infer_schema_length=self.settings.csv_infer_schema_length,
                )
            elif fmt is DatasetFormat.PARQUET:
                lazy = pl.scan_parquet(path)
            else:  # pragma: no cover - guarded by DatasetFormat enum
                raise InvalidDatasetFileError("unsupported_format")
            schema_names = lazy.collect_schema().names()
            if sort_by and sort_by in schema_names:
                tie_breakers = [c for c in schema_names if c != sort_by][:3]
                sort_cols = [sort_by, *tie_breakers]
                desc_flags = [sort_dir == "desc", *[False] * len(tie_breakers)]
                lazy = lazy.sort(by=sort_cols, descending=desc_flags, nulls_last=True)
            frame = lazy.slice(offset, page_size).collect()
        except (OSError, UnicodeError, pl.exceptions.PolarsError, ValueError) as exc:
            raise InvalidDatasetFileError("dataset_preview_failed") from exc

        rows = [
            {col: _json_cell(val) for col, val in row.items()}
            for row in frame.to_dicts()
        ]
        return version, list(frame.columns), rows

    def update_dataset(
        self,
        dataset_id: UUID,
        *,
        owner_id: UUID,
        name: str,
        description: str | None = None,
        update_description: bool = False,
    ) -> Dataset:
        dataset = self.session.scalar(
            select(Dataset).where(Dataset.id == dataset_id, Dataset.owner_id == owner_id)
        )
        if dataset is None:
            raise DatasetNotFoundError(dataset_id)

        clean_name = name.strip()
        clean_base = re.sub(r"\.(csv|parquet)$", "", clean_name, flags=re.IGNORECASE)
        safe_base = re.sub(r'[\\/:*?"<>|]+', "_", clean_base).strip() or "dataset"

        dataset.name = clean_name
        if update_description:
            dataset.description = description
        dataset.updated_at = datetime.now(UTC)

        versions = list(
            self.session.scalars(
                select(DatasetVersion)
                .where(DatasetVersion.dataset_id == dataset_id)
                .execution_options(populate_existing=True)
            ).all()
        )
        for version in versions:
            ext = (
                version.format.value
                if hasattr(version.format, "value")
                else str(version.format)
            ).lower()
            version.original_filename = f"{safe_base}.{ext}"[:512]

        self.session.commit()
        self.session.expire_all()
        refreshed = self.repository.get(dataset_id)
        if refreshed is None:  # pragma: no cover - row existed in transaction
            raise DatasetNotFoundError(dataset_id)
        return refreshed

    def delete_dataset(self, dataset_id: UUID, *, owner_id: UUID) -> None:
        dataset = self.session.scalar(
            select(Dataset).where(Dataset.id == dataset_id, Dataset.owner_id == owner_id)
        )
        if dataset is None:
            raise DatasetNotFoundError(dataset_id)
        storage_keys = [version.storage_key for version in dataset.versions]
        self.session.delete(dataset)
        self.session.commit()
        _remove_dataset_files(self.storage, storage_keys, [str(dataset_id)])

    def _delete_after_failure(self, storage_key: str) -> None:
        try:
            self.storage.delete(storage_key)
        except OSError:
            logger.exception(
                "ingestion_compensation_failed",
                extra={"error_code": "storage_cleanup_failed"},
            )


def _json_cell(value: Any) -> Any:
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
        return [_json_cell(item) for item in value]
    if isinstance(value, dict):
        return {str(k): _json_cell(v) for k, v in value.items()}
    return value


def _remove_dataset_files(
    storage: FileStorage,
    storage_keys: list[str],
    dataset_ids: list[str],
) -> None:
    for key in storage_keys:
        try:
            storage.delete(key)
        except OSError:
            logger.warning("dataset_storage_delete_failed", extra={"storage_key": key})
    storage_root = getattr(storage, "root", None)
    if isinstance(storage_root, Path):
        for ds_id in dataset_ids:
            shutil.rmtree(storage_root / "datasets" / ds_id, ignore_errors=True)


def purge_expired_datasets(
    session: Session,
    storage: LocalFileStorage,
    *,
    retention_hours: int,
    now: datetime | None = None,
) -> int:
    """Delete datasets older than ``retention_hours`` and remove stored files."""

    if retention_hours <= 0:
        return 0
    cutoff = (now or datetime.now(UTC)) - timedelta(hours=retention_hours)
    bind = session.get_bind()
    if bind is not None and bind.dialect.name == "sqlite":
        cutoff = cutoff.replace(tzinfo=None)

    expired = list(
        session.scalars(select(Dataset).where(Dataset.created_at < cutoff)).unique()
    )
    if not expired:
        return 0

    storage_keys = [
        version.storage_key for dataset in expired for version in dataset.versions
    ]
    dataset_ids = [str(dataset.id) for dataset in expired]
    for dataset in expired:
        session.delete(dataset)
    session.commit()

    _remove_dataset_files(storage, storage_keys, dataset_ids)
    return len(expired)

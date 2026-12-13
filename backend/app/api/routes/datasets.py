"""HTTP routes for dataset ingestion and inspection."""

from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, File, Form, Query, Response, UploadFile, status
from fastapi.responses import FileResponse

from app.api.dependencies import (
    get_current_user,
    get_dataset_service,
    verify_dataset_access,
)
from app.db.models.dataset import Dataset, DatasetVersion
from app.db.models.user import User
from app.schemas.common import ErrorResponse
from app.schemas.datasets import (
    DatasetColumnResponse,
    DatasetCreateForm,
    DatasetListResponse,
    DatasetResponse,
    DatasetRowsPreviewResponse,
    DatasetUpdateRequest,
    DatasetVersionListResponse,
    DatasetVersionResponse,
    Pagination,
)
from app.services.dataset_service import DatasetService, Page

router = APIRouter(prefix="/datasets", tags=["datasets"])

_DEFAULT_PAGE_SIZE = 50
_MAX_PAGE_SIZE = 200


def _to_version_response(version: DatasetVersion) -> DatasetVersionResponse:
    return DatasetVersionResponse(
        id=version.id,
        version_number=version.version_number,
        format=version.format,
        status=version.status,
        original_filename=version.original_filename,
        media_type=version.media_type,
        size_bytes=version.size_bytes,
        row_count=version.row_count,
        column_count=version.column_count,
        content_sha256=version.content_sha256,
        created_at=version.created_at,
        columns=[
            DatasetColumnResponse(
                name=column.name,
                ordinal_position=column.ordinal_position,
                physical_type=column.physical_type,
                logical_type=column.logical_type,
                nullable=column.nullable,
            )
            for column in version.columns
        ],
    )


def _to_dataset_response(dataset: Dataset) -> DatasetResponse:
    current = max(dataset.versions, key=lambda v: v.version_number, default=None)
    return DatasetResponse(
        id=dataset.id,
        name=dataset.name,
        description=dataset.description,
        created_at=dataset.created_at,
        updated_at=dataset.updated_at,
        current_version=_to_version_response(current) if current is not None else None,
    )


def _pagination(page: int, page_size: int, total_items: int) -> Pagination:
    total_pages = (total_items + page_size - 1) // page_size if total_items else 0
    return Pagination(
        page=page,
        page_size=page_size,
        total_items=total_items,
        total_pages=total_pages,
    )


@router.post(
    "",
    response_model=DatasetResponse,
    status_code=status.HTTP_201_CREATED,
    responses={
        400: {"model": ErrorResponse},
        413: {"model": ErrorResponse},
        415: {"model": ErrorResponse},
        422: {"model": ErrorResponse},
    },
    summary="Upload a new dataset",
    operation_id="create_dataset",
)
def create_dataset(
    file: Annotated[UploadFile, File(description="CSV or Parquet file to ingest")],
    name: Annotated[str, Form(min_length=1, max_length=255)],
    service: Annotated[DatasetService, Depends(get_dataset_service)],
    current_user: Annotated[User, Depends(get_current_user)],
    description: Annotated[str | None, Form(max_length=2000)] = None,
) -> DatasetResponse:
    """Stream the upload, validate it, and persist the first immutable version."""

    form = DatasetCreateForm(name=name, description=description)
    file.file.seek(0)
    dataset = service.ingest(
        upload=file,
        name=form.name,
        description=form.description,
        owner_id=current_user.id,
    )
    return _to_dataset_response(dataset)


@router.get(
    "",
    response_model=DatasetListResponse,
    summary="List datasets",
    operation_id="list_datasets",
)
def list_datasets(
    service: Annotated[DatasetService, Depends(get_dataset_service)],
    current_user: Annotated[User, Depends(get_current_user)],
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=_DEFAULT_PAGE_SIZE, ge=1, le=_MAX_PAGE_SIZE),
) -> DatasetListResponse:
    """List datasets with paginated versions eager-loaded for response rendering."""

    result: Page[Dataset] = service.list_datasets(
        page=page,
        page_size=page_size,
        owner_id=current_user.id,
    )
    return DatasetListResponse(
        items=[_to_dataset_response(dataset) for dataset in result.items],
        pagination=_pagination(page, page_size, result.total_items),
    )


@router.get(
    "/{dataset_id}",
    response_model=DatasetResponse,
    dependencies=[Depends(verify_dataset_access)],
    responses={404: {"model": ErrorResponse}},
    summary="Get a dataset",
    operation_id="get_dataset",
)
def get_dataset(
    dataset_id: UUID,
    service: Annotated[DatasetService, Depends(get_dataset_service)],
) -> DatasetResponse:
    return _to_dataset_response(service.get(dataset_id))


@router.patch(
    "/{dataset_id}",
    response_model=DatasetResponse,
    dependencies=[Depends(verify_dataset_access)],
    responses={404: {"model": ErrorResponse}, 422: {"model": ErrorResponse}},
    summary="Rename a dataset and update metadata across versions",
    operation_id="update_dataset",
)
def update_dataset(
    dataset_id: UUID,
    payload: DatasetUpdateRequest,
    service: Annotated[DatasetService, Depends(get_dataset_service)],
    current_user: Annotated[User, Depends(get_current_user)],
) -> DatasetResponse:
    updated = service.update_dataset(
        dataset_id,
        owner_id=current_user.id,
        name=payload.name,
        description=payload.description,
        update_description="description" in payload.model_fields_set,
    )
    return _to_dataset_response(updated)


@router.delete(
    "/{dataset_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(verify_dataset_access)],
    responses={404: {"model": ErrorResponse}},
    summary="Delete a dataset and its stored files",
    operation_id="delete_dataset",
)
def delete_dataset(
    dataset_id: UUID,
    service: Annotated[DatasetService, Depends(get_dataset_service)],
    current_user: Annotated[User, Depends(get_current_user)],
) -> Response:
    service.delete_dataset(dataset_id, owner_id=current_user.id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get(
    "/{dataset_id}/versions",
    response_model=DatasetVersionListResponse,
    dependencies=[Depends(verify_dataset_access)],
    responses={404: {"model": ErrorResponse}},
    summary="List versions of a dataset",
    operation_id="list_dataset_versions",
)
def list_dataset_versions(
    dataset_id: UUID,
    service: Annotated[DatasetService, Depends(get_dataset_service)],
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=_DEFAULT_PAGE_SIZE, ge=1, le=_MAX_PAGE_SIZE),
) -> DatasetVersionListResponse:
    result: Page[DatasetVersion] = service.list_versions(dataset_id, page=page, page_size=page_size)
    return DatasetVersionListResponse(
        items=[_to_version_response(version) for version in result.items],
        pagination=_pagination(page, page_size, result.total_items),
    )


@router.get(
    "/{dataset_id}/versions/{version_id}/rows",
    response_model=DatasetRowsPreviewResponse,
    dependencies=[Depends(verify_dataset_access)],
    responses={400: {"model": ErrorResponse}, 404: {"model": ErrorResponse}},
    summary="Preview paginated rows of a dataset version",
    operation_id="preview_dataset_version_rows",
)
def preview_dataset_version_rows(
    dataset_id: UUID,
    version_id: UUID,
    service: Annotated[DatasetService, Depends(get_dataset_service)],
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=100),
    sort_by: str | None = Query(default=None),
    sort_dir: Literal["asc", "desc"] = Query(default="asc"),
) -> DatasetRowsPreviewResponse:
    version, columns, rows = service.preview_rows(
        dataset_id,
        version_id,
        page=page,
        page_size=page_size,
        sort_by=sort_by,
        sort_dir=sort_dir,
    )
    return DatasetRowsPreviewResponse(
        dataset_id=dataset_id,
        version_id=version.id,
        version_number=version.version_number,
        columns=columns,
        rows=rows,
        pagination=_pagination(page, page_size, version.row_count),
    )


@router.get(
    "/{dataset_id}/versions/{version_id}/download",
    dependencies=[Depends(verify_dataset_access)],
    responses={400: {"model": ErrorResponse}, 404: {"model": ErrorResponse}},
    summary="Download stored file for a dataset version",
    operation_id="download_dataset_version",
)
def download_dataset_version(
    dataset_id: UUID,
    version_id: UUID,
    service: Annotated[DatasetService, Depends(get_dataset_service)],
) -> FileResponse:
    version, file_path = service.version_file_path(dataset_id, version_id)
    stem = Path(version.original_filename).stem or "dataset"
    ext = version.format.lower()
    download_name = f"{stem}_v{version.version_number}.{ext}"
    media_type = version.media_type or (
        "text/csv" if ext == "csv" else "application/vnd.apache.parquet"
    )
    return FileResponse(
        path=file_path,
        media_type=media_type,
        filename=download_name,
    )

"""Safe public failures produced by the ingestion boundary."""

from http import HTTPStatus

from app.core.exceptions import ApplicationError


class EmptyUploadError(ApplicationError):
    def __init__(self) -> None:
        super().__init__(
            code="empty_upload",
            message="The uploaded file is empty.",
            status_code=HTTPStatus.BAD_REQUEST,
        )


class UploadTooLargeError(ApplicationError):
    def __init__(self, max_size_bytes: int) -> None:
        super().__init__(
            code="upload_too_large",
            message="The uploaded file exceeds the configured size limit.",
            status_code=HTTPStatus.REQUEST_ENTITY_TOO_LARGE,
            details={"max_size_bytes": max_size_bytes},
        )


class UnsupportedFileFormatError(ApplicationError):
    def __init__(self) -> None:
        super().__init__(
            code="unsupported_file_format",
            message="Only CSV and Parquet files are supported.",
            status_code=HTTPStatus.UNSUPPORTED_MEDIA_TYPE,
            details={"supported_extensions": [".csv", ".parquet"]},
        )


_INVALID_DATASET_MESSAGES: dict[str, str] = {
    "missing_csv_header": "The uploaded CSV has no header row.",
    "invalid_csv_header": "Could not decode the CSV header as valid UTF-8 text.",
    "missing_columns": "The uploaded file contains no columns.",
    "blank_column_name": "The CSV header contains a blank column name.",
    "column_name_too_long": "A column name exceeds the 255-character limit.",
    "duplicate_column_names": "The CSV header contains duplicate column names.",
    "csv_parse_failed": "Could not parse the CSV rows or schema.",
    "profile_read_failed": "Could not read dataset rows for profiling.",
    "invalid_parquet_signature": "The file does not have a valid Parquet header/footer.",
    "parquet_parse_failed": "Could not parse the Parquet file.",
    "dataset_preview_failed": "Could not read preview rows from this dataset version.",
    "invalid_sort_column": "The requested sort column does not exist in this dataset version.",
}


class InvalidDatasetFileError(ApplicationError):
    def __init__(self, reason: str, message: str | None = None) -> None:
        super().__init__(
            code="invalid_dataset_file",
            message=message
            or _INVALID_DATASET_MESSAGES.get(
                reason,
                f"The uploaded file is not a valid supported dataset ({reason}).",
            ),
            status_code=HTTPStatus.UNPROCESSABLE_ENTITY,
            details={"reason": reason},
        )


class InvalidFilenameError(ApplicationError):
    def __init__(self) -> None:
        super().__init__(
            code="invalid_filename",
            message="The upload must include a valid filename.",
            status_code=HTTPStatus.BAD_REQUEST,
        )

"""Unit and API tests for version diff, synchronized row ordering, and SQL transforms."""

from __future__ import annotations

import io
import json
from collections.abc import Iterator
from pathlib import Path
from uuid import UUID

import polars as pl
import pytest
from fastapi import UploadFile
from fastapi.testclient import TestClient
from sqlalchemy import Engine, create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.agent.tools import AgentRunAccumulator, build_agent_tools
from app.api.dependencies import (
    get_current_user,
    get_dataset_service,
    get_history_service,
)
from app.core.config import Settings
from app.db.base import Base
from app.db.models.ai_interpretation import AIInterpretation  # noqa: F401
from app.db.models.history_comparison import HistoryComparison  # noqa: F401
from app.db.models.user import User
from app.db.repositories.datasets import DatasetRepository
from app.db.repositories.history_comparisons import HistoryComparisonRepository
from app.db.session import get_db
from app.history.diff import compute_version_diff
from app.history.service import HistoryService
from app.ingestion.readers import (
    CsvMetadataReader,
    MetadataReaderRegistry,
    ParquetMetadataReader,
)
from app.ingestion.types import DatasetFormat
from app.ingestion.validators import DatasetFileValidator
from app.main import create_app
from app.recommendations.apply import apply_operation_to_frame
from app.recommendations.operations import validate_operation_params, validate_safe_sql
from app.recommendations.types import (
    OperationKind,
    Recommendation,
    RecommendationOperation,
    RecommendationSeverity,
)
from app.services.dataset_service import DatasetService
from app.storage.files import LocalFileStorage
from app.validation.formula import preview_recommendation


def _create_sqlite_engine() -> tuple[Engine, sessionmaker[Session]]:
    engine = create_engine(
        "sqlite+pysqlite:///:memory:",
        future=True,
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    return engine, sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


@pytest.fixture
def session_factory() -> Iterator[sessionmaker[Session]]:
    engine, factory = _create_sqlite_engine()
    yield factory
    engine.dispose()


@pytest.fixture
def session(session_factory: sessionmaker[Session]) -> Iterator[Session]:
    sess = session_factory()
    try:
        yield sess
    finally:
        sess.close()


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    return Settings(
        _env_file=None,
        app_name="Version Diff Tests",
        environment="test",
        log_format="console",
        database_url="postgresql+psycopg://test:test@localhost:5432/datalint_test",
        storage_path=tmp_path / "storage",
    )


def _ingest(
    session: Session,
    settings: Settings,
    owner: User,
    *,
    name: str,
    csv_bytes: bytes,
    parent_dataset_id: UUID | None = None,
) -> tuple[UUID, UUID]:
    storage = LocalFileStorage(settings.storage_path)
    svc = DatasetService(
        session=session,
        repository=DatasetRepository(session),
        storage=storage,
        validator=DatasetFileValidator(),
        readers=MetadataReaderRegistry(
            {
                DatasetFormat.CSV: CsvMetadataReader(settings.csv_infer_schema_length),
                DatasetFormat.PARQUET: ParquetMetadataReader(),
            }
        ),
        settings=settings,
    )
    if parent_dataset_id is None:
        upload = UploadFile(file=io.BytesIO(csv_bytes), filename=f"{name}.csv")  # type: ignore[arg-type]
        ds = svc.ingest(upload=upload, name=name, description=None, owner_id=owner.id)
        return ds.id, ds.versions[0].id

    from uuid import uuid4
    from app.db.models.dataset import DatasetColumn, DatasetVersion
    from app.ingestion.types import DatasetVersionStatus

    ver_id = uuid4()
    key = f"datasets/{parent_dataset_id}/versions/{ver_id}/original.csv"
    target_path = storage.path_for(key)
    target_path.parent.mkdir(parents=True, exist_ok=True)
    target_path.write_bytes(csv_bytes)
    meta = CsvMetadataReader(settings.csv_infer_schema_length).read_metadata(target_path)
    ver = DatasetVersion(
        id=ver_id,
        dataset_id=parent_dataset_id,
        version_number=2,
        format=DatasetFormat.CSV,
        status=DatasetVersionStatus.STORED,
        original_filename=f"{name}_v2.csv",
        media_type="text/csv",
        storage_key=key,
        content_sha256="b" * 64,
        size_bytes=len(csv_bytes),
        row_count=meta.row_count,
        column_count=meta.column_count,
    )
    ver.columns.extend(
        DatasetColumn(
            dataset_version_id=ver_id,
            name=col.name,
            ordinal_position=col.ordinal_position,
            physical_type=col.physical_type,
            logical_type=col.logical_type,
            nullable=col.nullable,
        )
        for col in meta.columns
    )
    session.add(ver)
    session.commit()
    return parent_dataset_id, ver_id


def test_compute_version_diff_keyed_and_sequence() -> None:
    base_df = pl.DataFrame(
        {
            "id": [1, 2, 3, 4],
            "city": ["Paris", "N/A", "London", "Rome"],
            "score": [10, 20, 30, 40],
        }
    )
    target_df = pl.DataFrame(
        {
            "id": [4, 1, 2, 5],
            "city": ["Rome", "Paris", None, "Berlin"],
            "score": [40, 10, 25, 50],
        }
    )

    keyed = compute_version_diff(base_df, target_df, key_columns=["id"], status_filter="all")
    assert keyed.mode == "keyed"
    assert keyed.suggested_key_columns[0] == "id"
    assert keyed.summary.added_rows == 1
    assert keyed.summary.removed_rows == 1
    assert keyed.summary.modified_rows == 1
    assert keyed.summary.unchanged_rows == 2
    assert keyed.summary.changed_cells == 2

    city_col = next(c for c in keyed.column_changes if c.column == "city")
    assert city_col.modified_cells_count == 1
    assert city_col.nulls_delta == 1
    assert city_col.top_transitions[0].from_value == "N/A"
    assert city_col.top_transitions[0].to_value is None

    seq = compute_version_diff(base_df, target_df, status_filter="changed")
    assert seq.mode == "sequence"
    assert seq.summary.base_rows == 4
    assert seq.summary.target_rows == 4


def test_sorted_row_preview_and_version_diff_api_routes(
    session: Session,
    settings: Settings,
) -> None:
    owner = User(email="diff@example.com", name="Diff", password_hash="scrypt$00$00")
    session.add(owner)
    session.flush()

    ds_id, v1_id = _ingest(
        session,
        settings,
        owner,
        name="cities",
        csv_bytes=b"id,city,amount\n2,Lyon,20\n1,Paris,10\n3,Nice,30\n",
    )
    _, v2_id = _ingest(
        session,
        settings,
        owner,
        name="cities",
        csv_bytes=b"id,city,amount\n3,Nice,30\n1,PARIS,10\n4,Bordeaux,40\n",
        parent_dataset_id=ds_id,
    )

    app = create_app()
    app.dependency_overrides[get_db] = lambda: session
    app.dependency_overrides[get_current_user] = lambda: owner
    app.dependency_overrides[get_dataset_service] = lambda: DatasetService(
        session=session,
        repository=DatasetRepository(session),
        storage=LocalFileStorage(settings.storage_path),
        validator=DatasetFileValidator(),
        readers=MetadataReaderRegistry(
            {
                DatasetFormat.CSV: CsvMetadataReader(settings.csv_infer_schema_length),
                DatasetFormat.PARQUET: ParquetMetadataReader(),
            }
        ),
        settings=settings,
    )
    app.dependency_overrides[get_history_service] = lambda: HistoryService(
        session=session,
        repository=HistoryComparisonRepository(session),
        settings=settings,
    )
    client = TestClient(app)

    r1 = client.get(f"/datasets/{ds_id}/versions/{v1_id}/rows?sort_by=id&sort_dir=asc")
    r2 = client.get(f"/datasets/{ds_id}/versions/{v2_id}/rows?sort_by=id&sort_dir=asc")
    assert r1.status_code == 200
    assert r2.status_code == 200
    assert [row["id"] for row in r1.json()["rows"]] == [1, 2, 3]
    assert [row["id"] for row in r2.json()["rows"]] == [1, 3, 4]

    r_desc = client.get(f"/datasets/{ds_id}/versions/{v1_id}/rows?sort_by=id&sort_dir=desc")
    assert [row["id"] for row in r_desc.json()["rows"]] == [3, 2, 1]

    diff_resp = client.get(
        f"/datasets/{ds_id}/versions/diff",
        params={
            "base_version_id": str(v1_id),
            "target_version_id": str(v2_id),
            "key_columns": ["id"],
            "status_filter": "changed",
        },
    )
    assert diff_resp.status_code == 200
    payload = diff_resp.json()
    assert payload["mode"] == "keyed"
    assert payload["summary"]["added_rows"] == 1
    assert payload["summary"]["removed_rows"] == 1
    assert payload["summary"]["modified_rows"] == 1
    assert any(item["status"] == "modified" and item["changed_columns"] == ["city"] for item in payload["rows"])


def test_sql_transform_and_agent_sql_tools(
    session: Session,
    settings: Settings,
    tmp_path: Path,
) -> None:
    from app.recommendations.exceptions import InvalidRecommendationStateError

    with pytest.raises(InvalidRecommendationStateError):
        validate_safe_sql("DROP TABLE dataset")
    with pytest.raises(InvalidRecommendationStateError):
        validate_safe_sql("SELECT * FROM dataset; DELETE FROM dataset")

    clean_sql = validate_safe_sql("SELECT id, UPPER(TRIM(city)) AS city FROM dataset WHERE amount >= 0")
    assert clean_sql.startswith("SELECT")

    params = validate_operation_params(OperationKind.SQL_TRANSFORM, {"sql": clean_sql})
    assert params["sql"] == clean_sql

    df = pl.DataFrame({"id": [1, 2, 3], "city": [" paris ", "lyon", "nice"], "amount": [10, -5, 20]})
    transformed = apply_operation_to_frame(
        df,
        operation_kind=OperationKind.SQL_TRANSFORM,
        params=params,
        affected_columns=("city", "amount"),
    )
    assert transformed.height == 2
    assert transformed["city"].to_list() == ["PARIS", "NICE"]

    rec = Recommendation(
        kind="data_quality_fix",
        severity=RecommendationSeverity.MEDIUM,
        title="Clean with SQL",
        rationale="Normalize city and drop negative amount rows.",
        affected_columns=("city", "amount"),
        supporting_finding_ids=(),
        confidence=0.9,
        priority=60,
        operation=RecommendationOperation(
            kind=OperationKind.SQL_TRANSFORM,
            params=params,
            preview_only=True,
        ),
    )
    sql_csv = tmp_path / "sql_preview.csv"
    df.write_csv(sql_csv)
    val = preview_recommendation(rec, path=sql_csv, fmt=DatasetFormat.CSV, sample_size=100)
    assert val.status.value in {"valid", "warning"}
    assert val.impact.affected_rows >= 1
    assert "2 row(s)" in val.impact.summary

    owner = User(email="sqlagent@example.com", name="SQL", password_hash="scrypt$00$00")
    session.add(owner)
    session.flush()
    ds_id, ver_id = _ingest(
        session,
        settings,
        owner,
        name="orders",
        csv_bytes=b"id,city,amount\n1, paris ,10\n2,lyon,-5\n3,nice,20\n",
    )

    acc = AgentRunAccumulator()
    tools = {
        t.name: t
        for t in build_agent_tools(
            session=session,
            settings=settings,
            owner_id=owner.id,
            default_dataset_id=ds_id,
            default_version_id=ver_id,
            focus_recommendation_id=None,
            acc=acc,
        )
    }
    sql_res = json.loads(tools["run_sql_query"].invoke({"sql": "SELECT id, amount FROM dataset WHERE amount < 0"}))
    assert sql_res["row_count"] == 1
    assert sql_res["rows"][0]["id"] == 2

    finding_res = json.loads(
        tools["propose_custom_finding"].invoke(
            {
                "column": "amount",
                "severity": "high",
                "kind": "invalid_values",
                "metric": "negative_amount_rate",
                "description": "Negative transaction amount detected via SQL.",
                "sql_query": "SELECT * FROM dataset WHERE amount < 0",
            }
        )
    )
    assert finding_res["matched_rows"] == 1

    rec_res = json.loads(
        tools["propose_recommendation"].invoke(
            {
                "title": "Normalize city and filter negative amounts via SQL",
                "rationale": "Fixes whitespace and invalid negative totals in one safe SQL step.",
                "operation_kind": "sql_transform",
                "operation_params": {"sql": clean_sql},
                "severity": "high",
                "confidence": 0.94,
            }
        )
    )
    assert rec_res["operation_kind"] == "sql_transform"
    assert rec_res["validation"]["status"] in {"valid", "warning"}


def test_prose_columns_never_grouped_into_other_and_dossier_contains_samples(
    session: Session,
    settings: Settings,
) -> None:
    from app.agent.tools import build_raw_dataset_dossier
    from app.detection.detectors import cardinality_detector
    from app.detection.types import FindingSeverity as DetSev
    from app.profiling.types import ColumnProfileResult, StringLengthStats
    from app.recommendations.formula import build_recommendations

    col = ColumnProfileResult(
        name="description",
        ordinal_position=1,
        physical_type="String",
        non_null_count=100,
        null_count=0,
        null_rate=0.0,
        distinct_count=94,
        distinct_rate=0.94,
        sample_size=100,
        top_values=(),
        string_length=StringLengthStats(min_length=20, max_length=180, mean_length=72.5),
    )
    det = cardinality_detector([col])
    assert len(det.findings) == 1
    assert det.findings[0].severity is DetSev.INFO
    assert det.findings[0].details.get("is_free_text") is True

    recs = build_recommendations(det.findings[0])
    assert all(r.operation is not None and r.operation.kind != OperationKind.GROUP_RARE_CATEGORICAL for r in recs)

    owner = User(email="dossier@example.com", name="Dossier", password_hash="scrypt$00$00")
    session.add(owner)
    session.flush()
    ds_id, ver_id = _ingest(
        session,
        settings,
        owner,
        name="news",
        csv_bytes=b'title,description\n"Headline One","Long article description number one about markets"\n"Headline Two","Another detailed description"\n',
    )
    dossier = build_raw_dataset_dossier(
        session,
        settings=settings,
        owner_id=owner.id,
        dataset_id=ds_id,
        version_id=ver_id,
    )
    assert "First 2 Real Rows:" in dossier
    assert "Long article description" in dossier
    assert "Headline One" in dossier


def test_city_and_column_duplicates_rules_avoid_other_and_noops() -> None:
    from app.detection.types import Finding as DetFinding
    from app.detection.types import FindingKind, FindingSeverity
    from app.recommendations.formula import build_recommendations

    city_finding = DetFinding(
        kind=FindingKind.CARDINALITY,
        severity=FindingSeverity.LOW,
        column_name="City",
        metric="distinct_rate",
        value=0.4928,
        threshold=0.35,
        description="High distinct cities",
        details={"distinct_count": 49276, "non_null_count": 100000},
    )
    city_recs = build_recommendations(city_finding)
    assert all(
        r.operation is not None and r.operation.kind != OperationKind.GROUP_RARE_CATEGORICAL
        for r in city_recs
    )

    email_dup = DetFinding(
        kind=FindingKind.DUPLICATES,
        severity=FindingSeverity.MEDIUM,
        column_name="Email",
        metric="duplicate_rate",
        value=0.0001,
        threshold=0.0,
        description="7 duplicate emails",
        details={},
    )
    dup_recs = build_recommendations(email_dup)
    assert len(dup_recs) == 1
    assert dup_recs[0].operation is not None
    assert dup_recs[0].operation.params.get("subset_columns") == ["Email"]

    zero_dup = DetFinding(
        kind=FindingKind.DUPLICATES,
        severity=FindingSeverity.LOW,
        column_name=None,
        metric="duplicate_rate",
        value=0.0,
        threshold=0.0,
        description="No duplicates",
        details={},
    )
    assert build_recommendations(zero_dup) == ()


def test_recommendations_mode_rules_vs_ai_route(
    session: Session,
    settings: Settings,
    tmp_path: Path,
) -> None:
    from app.api.dependencies import get_recommendation_service
    from app.db.repositories.ai_interpretations import AIInterpretationRepository
    from app.db.repositories.findings import FindingRepository
    from app.db.repositories.profiles import ProfileRepository
    from app.db.repositories.quality_scores import QualityScoreRepository
    from app.db.repositories.recommendations import RecommendationRepository
    from app.detection.service import DetectionService
    from app.profiling.metrics import DatasetProfiler
    from app.profiling.service import ProfilingService
    from app.recommendations.service import RecommendationService

    owner = User(email="modes@example.com", name="Modes", password_hash="scrypt$00$00")
    session.add(owner)
    session.flush()

    ds_id, _ = _ingest(
        session,
        settings,
        owner,
        name="nulls_mode",
        csv_bytes=b"id,val\n1,a\n2,\n3,\n4,b\n",
    )
    storage = LocalFileStorage(settings.storage_path)
    prof_svc = ProfilingService(
        session=session,
        repository=ProfileRepository(session),
        storage=storage,
        profiler=DatasetProfiler(sample_size=100, csv_infer_length=100, top_values_limit=10),
        settings=settings,
    )
    prof_svc.profile_latest_version(ds_id)
    det_svc = DetectionService(
        session=session,
        repository=FindingRepository(session),
        profile_repository=ProfileRepository(session),
        settings=settings,
    )
    det_svc.detect_latest(ds_id)

    app = create_app()
    app.dependency_overrides[get_db] = lambda: session
    app.dependency_overrides[get_current_user] = lambda: owner
    app.dependency_overrides[get_recommendation_service] = lambda: RecommendationService(
        session=session,
        repository=RecommendationRepository(session),
        finding_repository=FindingRepository(session),
        score_repository=QualityScoreRepository(session),
        interpretation_repository=AIInterpretationRepository(session),
        settings=settings,
    )
    client = TestClient(app)

    rules_resp = client.post(f"/datasets/{ds_id}/recommendations?mode=rules")
    assert rules_resp.status_code == 201
    assert len(rules_resp.json()) >= 1

    ai_resp = client.post(f"/datasets/{ds_id}/recommendations?mode=ai")
    assert ai_resp.status_code == 502
    assert ai_resp.json()["error"]["code"] == "ai_provider_error"

    rename_sql = validate_safe_sql('SELECT id, val AS clean_value FROM dataset')
    rename_rec = Recommendation(
        kind="schema_normalization",
        severity=RecommendationSeverity.LOW,
        title="Rename val to clean_value",
        rationale="Improve column header clarity.",
        affected_columns=("val",),
        supporting_finding_ids=(),
        confidence=0.9,
        priority=40,
        operation=RecommendationOperation(
            kind=OperationKind.SQL_TRANSFORM,
            params={"sql": rename_sql},
            preview_only=True,
        ),
    )
    rename_csv = tmp_path / "rename.csv"
    pl.DataFrame({"id": [1, 2], "val": ["a", "b"]}).write_csv(rename_csv)
    rename_val = preview_recommendation(rename_rec, path=rename_csv, fmt=DatasetFormat.CSV, sample_size=50)
    assert rename_val.status.value == "valid"
    assert rename_val.impact.affected_rows == 2
    assert len(rename_val.impact.sample_diffs) == 2
    assert "val" in rename_val.impact.sample_diffs[0]["before"]
    assert "clean_value" in rename_val.impact.sample_diffs[0]["after"]
    assert rename_val.schema_changes["added_columns"] == ["clean_value"]
    assert rename_val.schema_changes["removed_columns"] == ["val"]
    renamed_df = apply_operation_to_frame(
        pl.DataFrame({"id": [1, 2], "val": ["a", "b"]}),
        operation_kind=OperationKind.SQL_TRANSFORM,
        params={"sql": rename_sql},
        affected_columns=("val",),
    )
    assert renamed_df.columns == ["id", "clean_value"]


def test_sql_transform_prepared_validation_checks_and_prevalidation(
    session: Session,
    settings: Settings,
) -> None:
    owner = User(email="sqlchecks@example.com", name="SQL Checks", password_hash="scrypt$00$00")
    session.add(owner)
    session.flush()

    ds_id, ver = _ingest(
        session,
        settings,
        owner,
        name="sql_checks_ds",
        csv_bytes=b"id,raw_status\n1, active \n2,Other\n3, pending \n",
    )
    acc = AgentRunAccumulator()
    tools = {
        t.name: t
        for t in build_agent_tools(
            session=session,
            settings=settings,
            owner_id=owner.id,
            default_dataset_id=ds_id,
            default_version_id=ver,
            focus_recommendation_id=None,
            acc=acc,
        )
    }
    res_json = tools["propose_recommendation"].invoke(
        {
            "title": "Trim raw_status and normalize 'Other' to NULL",
            "rationale": "Cleans whitespace and placeholder sentinel values.",
            "operation_kind": "sql_transform",
            "operation_params": {
                "sql": (
                    "SELECT id, CASE WHEN TRIM(raw_status) = 'Other' THEN NULL "
                    "ELSE TRIM(raw_status) END AS clean_status FROM dataset"
                )
            },
            "affected_columns": ["raw_status"],
            "expected_columns": ["id", "clean_status"],
            "expected_row_change": "preserve",
            "validation_checks": [
                {
                    "name": "No sentinel 'Other' values remain",
                    "sql": "SELECT COUNT(*) AS cnt FROM dataset WHERE clean_status = 'Other'",
                    "expect": "zero_violations",
                },
                {
                    "name": "Output has non-null cleaned statuses",
                    "sql": "SELECT COUNT(*) AS cnt FROM dataset WHERE clean_status IS NOT NULL",
                    "expect": "non_empty",
                },
            ],
        }
    )
    payload = json.loads(res_json)
    assert payload["validation"]["status"] == "valid"
    checks = payload["validation"]["components"]["checks"]
    assert all(c["passed"] for c in checks)
    assert any(c["name"] == "No sentinel 'Other' values remain" and c["observed"] == 0 for c in checks)
    assert len(payload["validation"]["impact"]["sample_diffs"]) >= 1

    fail_json = tools["propose_recommendation"].invoke(
        {
            "title": "Select dataset unchanged while expecting zero 'Other'",
            "rationale": "Verifies failed SQL check downgrades validation status to warning.",
            "operation_kind": "sql_transform",
            "operation_params": {
                "sql": "SELECT id, raw_status FROM dataset",
                "validation_checks": [
                    {
                        "name": "No 'Other' values remain",
                        "sql": "SELECT COUNT(*) AS cnt FROM dataset WHERE raw_status = 'Other'",
                        "expect": "zero_violations",
                    }
                ],
            },
            "affected_columns": ["raw_status"],
        }
    )
    fail_payload = json.loads(fail_json)
    assert fail_payload["validation"]["status"] == "warning"
    assert "check_failed:No 'Other' values remain" in fail_payload["validation"]["impact"]["unexpected_side_effects"]


def test_rename_dataset_updates_name_and_all_versions(
    session: Session,
    settings: Settings,
) -> None:
    from app.db.models.dataset import DatasetVersion
    from app.ingestion.types import DatasetFormat, DatasetVersionStatus

    owner = User(email="rename@example.com", name="Rename", password_hash="scrypt$00$00")
    session.add(owner)
    session.flush()

    ds_id, ver_id = _ingest(
        session,
        settings,
        owner,
        name="initial_orders",
        csv_bytes=b"id,amount\n1,10\n2,20\n",
    )
    v2 = DatasetVersion(
        dataset_id=ds_id,
        version_number=2,
        format=DatasetFormat.CSV,
        status=DatasetVersionStatus.STORED,
        original_filename="initial_orders.csv",
        media_type="text/csv",
        storage_key=f"datasets/{ds_id}/v2.csv",
        content_sha256="b" * 64,
        size_bytes=20,
        row_count=2,
        column_count=2,
    )
    session.add(v2)
    session.commit()

    app = create_app()
    app.dependency_overrides[get_db] = lambda: session
    app.dependency_overrides[get_current_user] = lambda: owner
    app.dependency_overrides[get_dataset_service] = lambda: DatasetService(
        session=session,
        repository=DatasetRepository(session),
        storage=LocalFileStorage(settings.storage_path),
        validator=DatasetFileValidator(),
        readers=MetadataReaderRegistry(
            {
                DatasetFormat.CSV: CsvMetadataReader(settings.csv_infer_schema_length),
                DatasetFormat.PARQUET: ParquetMetadataReader(),
            }
        ),
        settings=settings,
    )
    client = TestClient(app)

    patch_resp = client.patch(f"/datasets/{ds_id}", json={"name": "Cleaned Orders"})
    assert patch_resp.status_code == 200
    body = patch_resp.json()
    assert body["name"] == "Cleaned Orders"
    assert body["current_version"]["original_filename"] == "Cleaned Orders.csv"

    versions_resp = client.get(f"/datasets/{ds_id}/versions")
    assert versions_resp.status_code == 200
    filenames = [v["original_filename"] for v in versions_resp.json()["items"]]
    assert filenames == ["Cleaned Orders.csv", "Cleaned Orders.csv"]

    bad_resp = client.patch(f"/datasets/{ds_id}", json={"name": "   "})
    assert bad_resp.status_code == 422
    _ = ver_id


def test_agent_focus_recommendation_context_and_reuse_profile(
    session: Session,
    settings: Settings,
) -> None:
    from app.agent.tools import build_agent_context_summary
    from app.db.models.profile import DatasetProfile
    from app.db.models.recommendation import Recommendation as DbRecommendation
    from app.db.repositories.profiles import ProfileRepository
    from app.db.repositories.recommendations import RecommendationRepository
    from app.profiling.metrics import DatasetProfiler
    from app.profiling.service import ProfilingService

    owner = User(email="focusctx@example.com", name="Focus", password_hash="scrypt$00$00")
    session.add(owner)
    session.flush()

    cols = [f"col_{i:02d}" for i in range(18)]
    csv_bytes = (",".join(cols) + "\n" + ",".join(str(i) for i in range(18)) + "\n").encode()
    ds_id, ver_id = _ingest(session, settings, owner, name="wide_telemetry", csv_bytes=csv_bytes)

    storage = LocalFileStorage(settings.storage_path)
    prof_svc = ProfilingService(
        session=session,
        repository=ProfileRepository(session),
        storage=storage,
        profiler=DatasetProfiler(sample_size=50, csv_infer_length=50, top_values_limit=5),
        settings=settings,
    )
    prof = prof_svc.profile_latest_version(ds_id)
    rec = DbRecommendation(
        dataset_id=ds_id,
        profile_id=prof.id,
        kind="schema_normalization",
        severity="low",
        title="Standardize Float64 precision",
        rationale="Normalize numeric scale.",
        affected_columns=["col_01"],
        supporting_finding_ids=[],
        confidence=0.85,
        priority=30,
        operation_kind="review",
        operation_params={"reason": "check precision"},
        preview_only=True,
        formula_version="test-1.0",
        components={},
    )
    session.add(rec)
    session.commit()

    ctx = build_agent_context_summary(
        session,
        owner_id=owner.id,
        dataset_id=ds_id,
        version_id=ver_id,
        focus_recommendation_id=rec.id,
    )
    # focus_recommendation must appear near the top before large profile/findings payloads
    dumped = json.dumps(ctx, default=str)
    assert dumped.index('"focus_recommendation"') < dumped.index('"profile_summary"')
    assert ctx["focus_recommendation"]["recommendation_id"] == str(rec.id)

    acc = AgentRunAccumulator()
    tools = {
        t.name: t
        for t in build_agent_tools(
            session=session,
            settings=settings,
            owner_id=owner.id,
            default_dataset_id=ds_id,
            default_version_id=ver_id,
            focus_recommendation_id=rec.id,
            acc=acc,
        )
    }
    stage_payload = json.loads(tools["run_analysis_stage"].invoke({}))
    assert stage_payload["profile_id"] == str(prof.id)
    assert stage_payload.get("reused_existing_profile") is True

    # Even if a separate profile row existed for the same version, listing by version keeps recs visible
    second_prof = DatasetProfile(
        dataset_id=ds_id,
        dataset_version_id=ver_id,
        sample_size=1,
        sampled="full",
        started_at=prof.started_at,
        completed_at=prof.completed_at,
        duration_ms=1,
    )
    session.add(second_prof)
    session.commit()
    rows, total = RecommendationRepository(session).list_for_dataset(
        ds_id, offset=0, limit=20, version_id=ver_id, profile_id=second_prof.id
    )
    assert total == 1
    assert rows[0].id == rec.id

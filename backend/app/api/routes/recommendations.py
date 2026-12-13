"""HTTP routes for the recommendations layer."""

from __future__ import annotations

import logging
from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Body, Depends, Query, status
from sqlalchemy import select

from app.agent.service import AgentService
from app.ai.exceptions import ProviderError
from app.recommendations.exceptions import RecommendationsNotAvailableError
from app.api.dependencies import (
    get_recommendation_apply_service,
    get_recommendation_service,
    verify_dataset_access,
)
from app.api.routes.datasets import _to_version_response
from app.db.models.dataset import Dataset, DatasetVersion
from app.db.models.profile import DatasetProfile
from app.db.models.recommendation import Recommendation
from app.recommendations.apply import RecommendationApplyService
from app.recommendations.service import RecommendationService
from app.schemas.common import ErrorResponse
from app.schemas.datasets import Pagination
from app.schemas.recommendations import (
    ApplyRecommendationRequest,
    ApplyRecommendationResponse,
    RecommendationListResponse,
    RecommendationOperationResponse,
    RecommendationResponse,
)

router = APIRouter(
    prefix="/datasets",
    tags=["recommendations"],
    dependencies=[Depends(verify_dataset_access)],
)
logger = logging.getLogger(__name__)

_DEFAULT_PAGE_SIZE = 50
_MAX_PAGE_SIZE = 200


def _isoformat(value: datetime | object) -> str:
    if isinstance(value, datetime):
        return value.isoformat()
    return str(value)


def _operation_payload(row: Recommendation) -> RecommendationOperationResponse | None:
    if row.operation_kind is None:
        return None
    return RecommendationOperationResponse(
        kind=row.operation_kind,  # type: ignore[arg-type]
        params=dict(row.operation_params or {}),
        preview_only=bool(row.preview_only),
    )


def _to_response(row: Recommendation) -> RecommendationResponse:
    return RecommendationResponse(
        recommendation_id=row.id,
        dataset_id=row.dataset_id,
        profile_id=row.profile_id,
        kind=row.kind,  # type: ignore[arg-type]
        severity=row.severity,  # type: ignore[arg-type]
        title=row.title,
        rationale=row.rationale,
        affected_columns=list(row.affected_columns or []),
        supporting_finding_ids=[
            UUID(value) for value in (row.supporting_finding_ids or [])
        ],
        confidence=float(row.confidence),
        priority=int(row.priority),
        operation=_operation_payload(row),
        formula_version=row.formula_version,
        components=dict(row.components or {}),
        created_at=_isoformat(row.created_at),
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
    "/{dataset_id}/recommendations",
    response_model=list[RecommendationResponse],
    status_code=status.HTTP_201_CREATED,
    responses={
        404: {"model": ErrorResponse},
        409: {"model": ErrorResponse},
        422: {"model": ErrorResponse},
    },
    summary="Run the recommendation rule engine on the latest detection batch",
    operation_id="create_dataset_recommendations",
)
def create_dataset_recommendations(
    dataset_id: UUID,
    dataset: Annotated[Dataset, Depends(verify_dataset_access)],
    service: Annotated[RecommendationService, Depends(get_recommendation_service)],
    mode: Literal["auto", "ai", "rules"] = Query(default="auto"),
) -> list[RecommendationResponse]:
    """Run AI recommendation auditing or fast deterministic rule-based recommendations."""

    if mode == "rules":
        rows = list(service.recommend(dataset_id))
        return [_to_response(row) for row in rows]

    gemini_ready = (
        service.settings.resolved_llm_provider == "gemini"
        and bool(service.settings.resolved_gemini_api_key)
    )
    if mode == "ai" and not gemini_ready:
        raise ProviderError(
            reason="gemini_not_configured",
            message=(
                "AI recommendation mode requires Gemini credentials. "
                "Configure GEMINI_API_KEY or switch to Rule-based recommendations."
            ),
        )

    if gemini_ready:
        latest_version = service.session.scalar(
            select(DatasetVersion)
            .where(DatasetVersion.dataset_id == dataset_id)
            .order_by(DatasetVersion.version_number.desc())
            .limit(1)
        )
        has_profile = (
            service.session.scalar(
                select(DatasetProfile.id)
                .where(DatasetProfile.dataset_id == dataset_id)
                .limit(1)
            )
            is not None
        )
        if latest_version is None or not has_profile:
            if mode == "ai":
                raise RecommendationsNotAvailableError()
        else:
            try:
                agent_svc = AgentService(session=service.session, settings=service.settings)
                agent_rows = agent_svc.generate_recommendations_with_agent(
                    owner_id=dataset.owner_id,
                    dataset_id=dataset_id,
                    version_id=latest_version.id,
                )
                if agent_rows:
                    return [_to_response(row) for row in agent_rows]
                if mode == "ai":
                    raise ProviderError(
                        reason="empty_agent_recommendations",
                        message=(
                            "AI audit completed without persisting recommendations. "
                            "Retry or switch to Rule-based recommendations."
                        ),
                    )
            except ProviderError:
                if mode == "ai":
                    raise
            except Exception as exc:
                logger.warning(
                    "agent_recommendation_fallback_to_rules",
                    extra={
                        "dataset_id": str(dataset_id),
                        "mode": mode,
                        "error_type": type(exc).__name__,
                        "error": str(exc)[:300],
                    },
                    exc_info=True,
                )
                if mode == "ai":
                    raise ProviderError(
                        reason=str(exc)[:300] or type(exc).__name__,
                        message=(
                            "AI recommendation run failed or timed out after waiting. "
                            "Retry or switch to Rule-based recommendations for instant results."
                        ),
                    ) from exc

    rows = list(service.recommend(dataset_id))
    return [_to_response(row) for row in rows]


@router.get(
    "/{dataset_id}/recommendations/{recommendation_id}",
    response_model=RecommendationResponse,
    responses={404: {"model": ErrorResponse}},
    summary="Return a specific recommendation",
    operation_id="get_dataset_recommendation",
)
def get_dataset_recommendation(
    dataset_id: UUID,
    recommendation_id: UUID,
    service: Annotated[RecommendationService, Depends(get_recommendation_service)],
) -> RecommendationResponse:
    """Return a single persisted recommendation row."""

    row = service.get_recommendation(recommendation_id)
    return _to_response(row)


@router.get(
    "/{dataset_id}/recommendations",
    response_model=RecommendationListResponse,
    responses={404: {"model": ErrorResponse}},
    summary="List recommendation rows for a dataset",
    operation_id="list_dataset_recommendations",
)
def list_dataset_recommendations(
    dataset_id: UUID,
    service: Annotated[RecommendationService, Depends(get_recommendation_service)],
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=_DEFAULT_PAGE_SIZE, ge=1, le=_MAX_PAGE_SIZE),
    version_id: Annotated[UUID | None, Query()] = None,
    profile_id: Annotated[UUID | None, Query()] = None,
) -> RecommendationListResponse:
    """Return a paginated list of recommendation rows for a dataset."""

    items, total_items = service.list_for_dataset(
        dataset_id,
        offset=(page - 1) * page_size,
        limit=page_size,
        version_id=version_id,
        profile_id=profile_id,
    )
    return RecommendationListResponse(
        items=[_to_response(row) for row in items],
        pagination=_pagination(page, page_size, total_items),
    )


@router.post(
    "/{dataset_id}/recommendations/{recommendation_id}/apply",
    response_model=ApplyRecommendationResponse,
    status_code=status.HTTP_201_CREATED,
    responses={
        404: {"model": ErrorResponse},
        409: {"model": ErrorResponse},
        422: {"model": ErrorResponse},
    },
    summary="Apply a validated recommendation to create a new immutable dataset version",
    operation_id="apply_dataset_recommendation",
)
def apply_dataset_recommendation(
    dataset_id: UUID,
    recommendation_id: UUID,
    service: Annotated[
        RecommendationApplyService,
        Depends(get_recommendation_apply_service),
    ],
    payload: Annotated[ApplyRecommendationRequest | None, Body()] = None,
) -> ApplyRecommendationResponse:
    """Execute a validated recommendation and persist a new dataset version."""

    outcome = service.apply(
        dataset_id=dataset_id,
        recommendation_id=recommendation_id,
        expected_version_id=payload.expected_version_id if payload is not None else None,
    )
    return ApplyRecommendationResponse(
        recommendation_id=outcome.recommendation_id,
        validation_id=outcome.validation_id,
        dataset_id=outcome.dataset_id,
        previous_version_id=outcome.previous_version_id,
        operation_kind=outcome.operation_kind,  # type: ignore[arg-type]
        version=_to_version_response(outcome.version),
    )


__all__ = ["_to_response", "router"]

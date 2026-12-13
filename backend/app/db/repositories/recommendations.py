"""Persistence queries for recommendation artifacts."""

from __future__ import annotations

from collections.abc import Sequence
from uuid import UUID

from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session

from app.db.models.agent_thread import AgentThread
from app.db.models.profile import DatasetProfile
from app.db.models.recommendation import Recommendation
from app.db.models.validation import Validation


class RecommendationRepository:
    """Wrap SQLAlchemy details so the service layer can stay framework-light."""

    def __init__(self, session: Session) -> None:
        self.session = session

    def add(self, recommendation: Recommendation) -> None:
        self.session.add(recommendation)

    def get(self, recommendation_id: UUID) -> Recommendation | None:
        return self.session.get(Recommendation, recommendation_id)

    def delete_for_profile_version(
        self,
        profile_id: UUID,
        *,
        keep_ids: Sequence[UUID] = (),
    ) -> int:
        """Remove prior recommendations (and dependent rows) for the profile's dataset version."""

        version_id = self.session.scalar(
            select(DatasetProfile.dataset_version_id).where(DatasetProfile.id == profile_id)
        )
        if version_id is not None:
            profile_ids_stmt = select(DatasetProfile.id).where(
                DatasetProfile.dataset_version_id == version_id
            )
            stmt = select(Recommendation.id).where(Recommendation.profile_id.in_(profile_ids_stmt))
        else:
            stmt = select(Recommendation.id).where(Recommendation.profile_id == profile_id)

        if keep_ids:
            stmt = stmt.where(Recommendation.id.notin_(list(keep_ids)))
        old_ids = list(self.session.scalars(stmt).all())
        if not old_ids:
            return 0

        self.session.execute(delete(Validation).where(Validation.recommendation_id.in_(old_ids)))
        self.session.execute(
            update(AgentThread)
            .where(AgentThread.focus_recommendation_id.in_(old_ids))
            .values(focus_recommendation_id=None)
        )
        self.session.execute(delete(Recommendation).where(Recommendation.id.in_(old_ids)))
        return len(old_ids)

    def list_for_dataset(
        self,
        dataset_id: UUID,
        *,
        offset: int,
        limit: int,
        version_id: UUID | None = None,
        profile_id: UUID | None = None,
    ) -> tuple[Sequence[Recommendation], int]:
        base_filter = Recommendation.dataset_id == dataset_id
        if version_id is not None:
            profile_ids_stmt = select(DatasetProfile.id).where(
                DatasetProfile.dataset_version_id == version_id
            )
            base_filter = base_filter & Recommendation.profile_id.in_(profile_ids_stmt)
        elif profile_id is not None:
            base_filter = base_filter & (Recommendation.profile_id == profile_id)
        total = (
            self.session.scalar(
                select(func.count()).select_from(Recommendation).where(base_filter)
            )
            or 0
        )
        statement = (
            select(Recommendation)
            .where(base_filter)
            .order_by(
                Recommendation.priority.desc(),
                Recommendation.created_at.desc(),
                Recommendation.id.desc(),
            )
            .offset(offset)
            .limit(limit)
        )
        return list(self.session.scalars(statement).unique()), total


__all__ = ["Recommendation", "RecommendationRepository"]
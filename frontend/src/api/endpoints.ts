import { API_BASE_URL, requestJson } from "./client";
import type {
  AIInterpretationListResponse,
  AIInterpretationResponse,
  AgentThreadResponse,
  AgentThreadSummaryResponse,
  AgentTurnResponse,
  ApplyRecommendationResponse,
  AuthUserResponse,
  DatasetListResponse,
  DatasetProfileListResponse,
  DatasetProfileResponse,
  DatasetResponse,
  DatasetRowsPreviewResponse,
  DatasetUpdateRequest,
  DatasetVersionListResponse,
  DetectionRunResponse,
  FindingListResponse,
  HistoryComparisonListResponse,
  HistoryComparisonRequest,
  HistoryComparisonResponse,
  JobCreateRequest,
  JobListResponse,
  JobResponse,
  LimitsPayload,
  LineageResponse,
  LoginRequest,
  LogoutResponse,
  QualityScoreListResponse,
  QualityScoreResponse,
  RecommendationListResponse,
  RecommendationResponse,
  RecommendationRunMode,
  RegisterRequest,
  ValidationListResponse,
  ValidationResponse,
  VersionDiffResponse,
} from "./types";

function withPage(
  path: string,
  page = 1,
  pageSize = 50,
  extra?: Record<string, string | undefined>,
): string {
  const params = new URLSearchParams({
    page: String(page),
    page_size: String(pageSize),
  });
  if (extra) {
    for (const [key, value] of Object.entries(extra)) {
      if (value) params.set(key, value);
    }
  }
  return `${path}?${params.toString()}`;
}

export const opsApi = {
  getLimits: () => requestJson<LimitsPayload>("/limits"),
};

export const datasetsApi = {
  list: (page = 1, pageSize = 50) =>
    requestJson<DatasetListResponse>(withPage("/datasets", page, pageSize)),
  get: (datasetId: string) =>
    requestJson<DatasetResponse>(`/datasets/${datasetId}`),
  update: (datasetId: string, payload: DatasetUpdateRequest) =>
    requestJson<DatasetResponse>(`/datasets/${datasetId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  remove: (datasetId: string) =>
    requestJson<void>(`/datasets/${datasetId}`, { method: "DELETE" }),
  listVersions: (datasetId: string, page = 1, pageSize = 50) =>
    requestJson<DatasetVersionListResponse>(
      withPage(`/datasets/${datasetId}/versions`, page, pageSize),
    ),
  previewRows: (
    datasetId: string,
    versionId: string,
    page = 1,
    pageSize = 50,
    sortBy?: string,
    sortDir?: "asc" | "desc",
  ) =>
    requestJson<DatasetRowsPreviewResponse>(
      withPage(`/datasets/${datasetId}/versions/${versionId}/rows`, page, pageSize, {
        sort_by: sortBy,
        sort_dir: sortBy ? sortDir ?? "asc" : undefined,
      }),
    ),
  downloadUrl: (datasetId: string, versionId: string) =>
    `${API_BASE_URL}/datasets/${datasetId}/versions/${versionId}/download`,
};

export const profilesApi = {
  run: (datasetId: string) =>
    requestJson<DatasetProfileResponse>(`/datasets/${datasetId}/profile`, {
      method: "POST",
    }),
  getLatest: (datasetId: string) =>
    requestJson<DatasetProfileResponse>(`/datasets/${datasetId}/profile`),
  getForVersion: (datasetId: string, versionId: string) =>
    requestJson<DatasetProfileResponse>(
      `/datasets/${datasetId}/versions/${versionId}/profile`,
    ),
  listRuns: (datasetId: string, page = 1, pageSize = 50) =>
    requestJson<DatasetProfileListResponse>(
      withPage(`/datasets/${datasetId}/profiles`, page, pageSize),
    ),
};

export const findingsApi = {
  run: (datasetId: string) =>
    requestJson<DetectionRunResponse>(`/datasets/${datasetId}/detections`, {
      method: "POST",
    }),
  list: (
    datasetId: string,
    page = 1,
    pageSize = 200,
    versionId?: string,
    profileId?: string,
  ) =>
    requestJson<FindingListResponse>(
      withPage(`/datasets/${datasetId}/detections`, page, pageSize, {
        version_id: versionId,
        profile_id: profileId,
      }),
    ),
};

export const scoresApi = {
  run: (datasetId: string) =>
    requestJson<QualityScoreResponse>(`/datasets/${datasetId}/scores`, {
      method: "POST",
    }),
  getLatest: (datasetId: string) =>
    requestJson<QualityScoreResponse>(`/datasets/${datasetId}/score`),
  getForVersion: (datasetId: string, versionId: string) =>
    requestJson<QualityScoreResponse>(
      `/datasets/${datasetId}/versions/${versionId}/score`,
    ),
  listRuns: (datasetId: string, page = 1, pageSize = 50) =>
    requestJson<QualityScoreListResponse>(
      withPage(`/datasets/${datasetId}/scores`, page, pageSize),
    ),
};

export const historyApi = {
  compare: (datasetId: string, payload: HistoryComparisonRequest) =>
    requestJson<HistoryComparisonResponse>(
      `/datasets/${datasetId}/comparisons`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),
  getComparison: (datasetId: string, comparisonId: string) =>
    requestJson<HistoryComparisonResponse>(
      `/datasets/${datasetId}/comparisons/${comparisonId}`,
    ),
  listComparisons: (datasetId: string, page = 1, pageSize = 50) =>
    requestJson<HistoryComparisonListResponse>(
      withPage(`/datasets/${datasetId}/comparisons`, page, pageSize),
    ),
  getLineage: (datasetId: string) =>
    requestJson<LineageResponse>(`/datasets/${datasetId}/lineage`),
  diff: (
    datasetId: string,
    opts: {
      baseVersionId: string;
      targetVersionId: string;
      keyColumns?: string[];
      statusFilter?: "all" | "changed" | "added" | "removed" | "modified" | "unchanged";
      page?: number;
      pageSize?: number;
    },
  ) => {
    const params = new URLSearchParams({
      base_version_id: opts.baseVersionId,
      target_version_id: opts.targetVersionId,
      status_filter: opts.statusFilter ?? "changed",
      page: String(opts.page ?? 1),
      page_size: String(opts.pageSize ?? 50),
    });
    for (const col of opts.keyColumns ?? []) {
      params.append("key_columns", col);
    }
    return requestJson<VersionDiffResponse>(
      `/datasets/${datasetId}/versions/diff?${params.toString()}`,
    );
  },
};

export const aiApi = {
  run: (datasetId: string) =>
    requestJson<AIInterpretationResponse>(
      `/datasets/${datasetId}/interpretations`,
      { method: "POST" },
    ),
  get: (datasetId: string, interpretationId: string) =>
    requestJson<AIInterpretationResponse>(
      `/datasets/${datasetId}/interpretations/${interpretationId}`,
    ),
  list: (
    datasetId: string,
    page = 1,
    pageSize = 50,
    versionId?: string,
    profileId?: string,
  ) =>
    requestJson<AIInterpretationListResponse>(
      withPage(`/datasets/${datasetId}/interpretations`, page, pageSize, {
        version_id: versionId,
        profile_id: profileId,
      }),
    ),
};

export const recommendationsApi = {
  run: (
    datasetId: string,
    opts?: { mode?: RecommendationRunMode; signal?: AbortSignal },
  ) => {
    const mode = opts?.mode ?? "auto";
    return requestJson<RecommendationResponse[]>(
      `/datasets/${datasetId}/recommendations?mode=${encodeURIComponent(mode)}`,
      { method: "POST", signal: opts?.signal },
    );
  },
  get: (datasetId: string, recommendationId: string) =>
    requestJson<RecommendationResponse>(
      `/datasets/${datasetId}/recommendations/${recommendationId}`,
    ),
  list: (
    datasetId: string,
    page = 1,
    pageSize = 50,
    versionId?: string,
    profileId?: string,
  ) =>
    requestJson<RecommendationListResponse>(
      withPage(`/datasets/${datasetId}/recommendations`, page, pageSize, {
        version_id: versionId,
        profile_id: profileId,
      }),
    ),
  validate: (datasetId: string, recommendationId: string) =>
    requestJson<ValidationResponse>(
      `/datasets/${datasetId}/recommendations/${recommendationId}/validate`,
      { method: "POST" },
    ),
  apply: (
    datasetId: string,
    recommendationId: string,
    expectedVersionId?: string,
  ) =>
    requestJson<ApplyRecommendationResponse>(
      `/datasets/${datasetId}/recommendations/${recommendationId}/apply`,
      {
        method: "POST",
        body: expectedVersionId
          ? JSON.stringify({ expected_version_id: expectedVersionId })
          : undefined,
      },
    ),
  listValidations: (
    datasetId: string,
    recommendationId: string,
    page = 1,
    pageSize = 50,
  ) =>
    requestJson<ValidationListResponse>(
      withPage(
        `/datasets/${datasetId}/recommendations/${recommendationId}/validations`,
        page,
        pageSize,
      ),
    ),
};

export const jobsApi = {
  create: (datasetId: string, payload: JobCreateRequest) =>
    requestJson<JobResponse>(`/datasets/${datasetId}/jobs`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  listForDataset: (datasetId: string, page = 1, pageSize = 50) =>
    requestJson<JobListResponse>(
      withPage(`/datasets/${datasetId}/jobs`, page, pageSize),
    ),
  get: (jobId: string) => requestJson<JobResponse>(`/datasets/jobs/${jobId}`),
};

export const agentApi = {
  createThread: (payload: {
    dataset_id?: string | null;
    dataset_version_id?: string | null;
    focus_recommendation_id?: string | null;
    title?: string | null;
  }) =>
    requestJson<AgentThreadResponse>("/agent/threads", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  listThreads: (datasetId?: string) => {
    const query = datasetId ? `?dataset_id=${encodeURIComponent(datasetId)}` : "";
    return requestJson<AgentThreadSummaryResponse[]>(`/agent/threads${query}`);
  },
  getThread: (threadId: string) =>
    requestJson<AgentThreadResponse>(`/agent/threads/${threadId}`),
  sendMessage: (
    threadId: string,
    payload: {
      content: string;
      dataset_id?: string | null;
      dataset_version_id?: string | null;
      focus_recommendation_id?: string | null;
    },
  ) =>
    requestJson<AgentTurnResponse>(`/agent/threads/${threadId}/messages`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
};

export const authApi = {
  me: () => requestJson<AuthUserResponse>("/auth/me"),
  login: (payload: LoginRequest) =>
    requestJson<AuthUserResponse>("/auth/login", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  register: (payload: RegisterRequest) =>
    requestJson<AuthUserResponse>("/auth/register", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  logout: () =>
    requestJson<LogoutResponse>("/auth/logout", {
      method: "POST",
    }),
};

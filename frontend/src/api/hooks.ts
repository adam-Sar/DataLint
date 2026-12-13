import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DataLintApiError } from "./client";
import {
  agentApi,
  aiApi,
  authApi,
  datasetsApi,
  findingsApi,
  historyApi,
  jobsApi,
  opsApi,
  profilesApi,
  recommendationsApi,
  scoresApi,
} from "./endpoints";
import type {
  DatasetProfileResponse,
  HistoryComparisonRequest,
  JobCreateRequest,
  QualityScoreResponse,
  RecommendationRunMode,
} from "./types";

export const queryKeys = {
  authMe: ["auth", "me"] as const,
  limits: ["ops", "limits"] as const,
  datasets: (page: number, pageSize: number) => ["datasets", page, pageSize] as const,
  dataset: (id: string) => ["dataset", id] as const,
  versions: (id: string) => ["dataset", id, "versions"] as const,
  rows: (
    id: string,
    versionId: string,
    page: number,
    pageSize: number,
    sortBy?: string,
    sortDir?: "asc" | "desc",
  ) =>
    [
      "dataset",
      id,
      "version",
      versionId,
      "rows",
      page,
      pageSize,
      sortBy ?? "",
      sortBy ? sortDir ?? "asc" : "",
    ] as const,
  profile: (id: string, versionId?: string) =>
    ["dataset", id, "profile", versionId ?? "latest"] as const,
  profiles: (id: string) => ["dataset", id, "profiles"] as const,
  findings: (id: string, page: number, versionId?: string, profileId?: string) =>
    ["dataset", id, "findings", page, versionId ?? "all", profileId ?? "all"] as const,
  score: (id: string, versionId?: string) =>
    ["dataset", id, "score", versionId ?? "latest"] as const,
  scores: (id: string) => ["dataset", id, "scores"] as const,
  comparisons: (id: string) => ["dataset", id, "comparisons"] as const,
  versionDiff: (
    id: string,
    baseVersionId: string,
    targetVersionId: string,
    keyColumns: string[],
    statusFilter: string,
    page: number,
    pageSize: number,
  ) =>
    [
      "dataset",
      id,
      "version-diff",
      baseVersionId,
      targetVersionId,
      keyColumns.join(","),
      statusFilter,
      page,
      pageSize,
    ] as const,
  lineage: (id: string) => ["dataset", id, "lineage"] as const,
  interpretations: (id: string, versionId?: string, profileId?: string) =>
    ["dataset", id, "interpretations", versionId ?? "all", profileId ?? "all"] as const,
  recommendations: (id: string, versionId?: string, profileId?: string) =>
    ["dataset", id, "recommendations", versionId ?? "all", profileId ?? "all"] as const,
  validations: (id: string, recId: string) =>
    ["dataset", id, "recommendations", recId, "validations"] as const,
  jobs: (id: string) => ["dataset", id, "jobs"] as const,
  job: (jobId: string) => ["job", jobId] as const,
  agentThreads: (datasetId?: string) => ["agent", "threads", datasetId ?? "all"] as const,
  agentThread: (threadId: string) => ["agent", "thread", threadId] as const,
};

function retryUnlessMissingOrConflict(failureCount: number, error: unknown): boolean {
  if (error instanceof DataLintApiError && [400, 404, 409, 413, 415, 422].includes(error.status)) {
    return false;
  }
  return failureCount < 1;
}

export function isNotReadyConflict(error: unknown): boolean {
  return error instanceof DataLintApiError && error.status === 409;
}

export function useLimits() {
  return useQuery({
    queryKey: queryKeys.limits,
    queryFn: opsApi.getLimits,
    staleTime: 60_000,
    retry: retryUnlessMissingOrConflict,
  });
}

export function useDatasets(page = 1, pageSize = 50) {
  return useQuery({
    queryKey: queryKeys.datasets(page, pageSize),
    queryFn: () => datasetsApi.list(page, pageSize),
    retry: retryUnlessMissingOrConflict,
  });
}

export function useDataset(datasetId: string) {
  return useQuery({
    queryKey: queryKeys.dataset(datasetId),
    queryFn: () => datasetsApi.get(datasetId),
    enabled: Boolean(datasetId),
    retry: retryUnlessMissingOrConflict,
  });
}

export function useDatasetVersions(datasetId: string) {
  return useQuery({
    queryKey: queryKeys.versions(datasetId),
    queryFn: () => datasetsApi.listVersions(datasetId, 1, 100),
    enabled: Boolean(datasetId),
    retry: retryUnlessMissingOrConflict,
  });
}

export function useVersionRows(
  datasetId: string,
  versionId?: string,
  page = 1,
  pageSize = 50,
  enabled = true,
  sortBy?: string,
  sortDir: "asc" | "desc" = "asc",
) {
  return useQuery({
    queryKey: queryKeys.rows(datasetId, versionId ?? "", page, pageSize, sortBy, sortDir),
    queryFn: () =>
      datasetsApi.previewRows(datasetId, versionId!, page, pageSize, sortBy, sortDir),
    enabled: Boolean(datasetId && versionId && enabled),
    retry: retryUnlessMissingOrConflict,
  });
}

export function useDatasetProfile(
  datasetId: string,
  versionId?: string,
  isLatest = true,
) {
  return useQuery<DatasetProfileResponse>({
    queryKey: queryKeys.profile(datasetId, isLatest ? undefined : versionId),
    queryFn: () =>
      !isLatest && versionId
        ? profilesApi.getForVersion(datasetId, versionId)
        : profilesApi.getLatest(datasetId),
    enabled: Boolean(datasetId),
    retry: retryUnlessMissingOrConflict,
  });
}

export function useDatasetFindings(
  datasetId: string,
  page = 1,
  versionId?: string,
  profileId?: string,
  enabled = true,
) {
  return useQuery({
    queryKey: queryKeys.findings(datasetId, page, versionId, profileId),
    queryFn: () => findingsApi.list(datasetId, page, 200, versionId, profileId),
    enabled: Boolean(datasetId && enabled),
    retry: retryUnlessMissingOrConflict,
  });
}

export function useDatasetScore(
  datasetId: string,
  versionId?: string,
  isLatest = true,
) {
  return useQuery<QualityScoreResponse>({
    queryKey: queryKeys.score(datasetId, isLatest ? undefined : versionId),
    queryFn: () =>
      !isLatest && versionId
        ? scoresApi.getForVersion(datasetId, versionId)
        : scoresApi.getLatest(datasetId),
    enabled: Boolean(datasetId),
    retry: retryUnlessMissingOrConflict,
  });
}

export function useScoreHistory(datasetId: string) {
  return useQuery({
    queryKey: queryKeys.scores(datasetId),
    queryFn: () => scoresApi.listRuns(datasetId, 1, 50),
    enabled: Boolean(datasetId),
    retry: retryUnlessMissingOrConflict,
  });
}

export function useDatasetLineage(datasetId: string) {
  return useQuery({
    queryKey: queryKeys.lineage(datasetId),
    queryFn: () => historyApi.getLineage(datasetId),
    enabled: Boolean(datasetId),
    retry: retryUnlessMissingOrConflict,
  });
}

export function useDatasetComparisons(datasetId: string) {
  return useQuery({
    queryKey: queryKeys.comparisons(datasetId),
    queryFn: () => historyApi.listComparisons(datasetId, 1, 50),
    enabled: Boolean(datasetId),
    retry: retryUnlessMissingOrConflict,
  });
}

export function useVersionDiff(
  datasetId: string,
  baseVersionId?: string,
  targetVersionId?: string,
  keyColumns: string[] = [],
  statusFilter: "all" | "changed" | "added" | "removed" | "modified" | "unchanged" = "changed",
  page = 1,
  pageSize = 50,
  enabled = true,
) {
  return useQuery({
    queryKey: queryKeys.versionDiff(
      datasetId,
      baseVersionId ?? "",
      targetVersionId ?? "",
      keyColumns,
      statusFilter,
      page,
      pageSize,
    ),
    queryFn: () =>
      historyApi.diff(datasetId, {
        baseVersionId: baseVersionId!,
        targetVersionId: targetVersionId!,
        keyColumns,
        statusFilter,
        page,
        pageSize,
      }),
    enabled: Boolean(
      datasetId &&
        baseVersionId &&
        targetVersionId &&
        baseVersionId !== targetVersionId &&
        enabled,
    ),
    placeholderData: keepPreviousData,
    retry: retryUnlessMissingOrConflict,
  });
}

export function useInterpretations(
  datasetId: string,
  versionId?: string,
  profileId?: string,
  enabled = true,
) {
  return useQuery({
    queryKey: queryKeys.interpretations(datasetId, versionId, profileId),
    queryFn: () => aiApi.list(datasetId, 1, 20, versionId, profileId),
    enabled: Boolean(datasetId && enabled),
    retry: retryUnlessMissingOrConflict,
  });
}

export function useRecommendations(
  datasetId: string,
  versionId?: string,
  profileId?: string,
  enabled = true,
) {
  return useQuery({
    queryKey: queryKeys.recommendations(datasetId, versionId, profileId),
    queryFn: () => recommendationsApi.list(datasetId, 1, 50, versionId, profileId),
    enabled: Boolean(datasetId && enabled),
    retry: retryUnlessMissingOrConflict,
  });
}

export function useRecommendationValidations(
  datasetId: string,
  recommendationId: string,
  enabled = true,
) {
  return useQuery({
    queryKey: queryKeys.validations(datasetId, recommendationId),
    queryFn: () =>
      recommendationsApi.listValidations(datasetId, recommendationId, 1, 20),
    enabled: Boolean(datasetId && recommendationId && enabled),
    retry: retryUnlessMissingOrConflict,
  });
}

export function useDatasetJobs(datasetId: string) {
  return useQuery({
    queryKey: queryKeys.jobs(datasetId),
    queryFn: () => jobsApi.listForDataset(datasetId, 1, 50),
    enabled: Boolean(datasetId),
    retry: retryUnlessMissingOrConflict,
  });
}

export function useDatasetMutations(datasetId: string) {
  const qc = useQueryClient();

  const invalidateWorkbench = () => {
    void qc.invalidateQueries({ queryKey: ["dataset", datasetId] });
  };

  const runProfile = useMutation({
    mutationFn: () => profilesApi.run(datasetId),
    onSuccess: invalidateWorkbench,
  });

  const runDetections = useMutation({
    mutationFn: () => findingsApi.run(datasetId),
    onSuccess: invalidateWorkbench,
  });

  const runScore = useMutation({
    mutationFn: () => scoresApi.run(datasetId),
    onSuccess: invalidateWorkbench,
  });

  const runInterpretation = useMutation({
    mutationFn: () => aiApi.run(datasetId),
    onSuccess: invalidateWorkbench,
  });

  const runRecommendations = useMutation({
    mutationFn: (
      opts?: { mode?: RecommendationRunMode; signal?: AbortSignal } | void,
    ) => recommendationsApi.run(datasetId, opts ?? undefined),
    onSuccess: invalidateWorkbench,
  });

  const validateRecommendation = useMutation({
    mutationFn: (recommendationId: string) =>
      recommendationsApi.validate(datasetId, recommendationId),
    onSuccess: (createdValidation, recommendationId) => {
      qc.setQueryData(
        queryKeys.validations(datasetId, recommendationId),
        (prev: { items: unknown[]; pagination: Record<string, number> } | undefined) => {
          if (!prev) {
            return {
              items: [createdValidation],
              pagination: { page: 1, page_size: 20, total_items: 1, total_pages: 1 },
            };
          }
          return {
            ...prev,
            items: [createdValidation, ...prev.items],
            pagination: {
              ...prev.pagination,
              total_items: (prev.pagination.total_items ?? prev.items.length) + 1,
            },
          };
        },
      );
      void qc.invalidateQueries({
        queryKey: queryKeys.validations(datasetId, recommendationId),
      });
      void qc.invalidateQueries({ queryKey: queryKeys.jobs(datasetId) });
    },
  });

  const applyRecommendation = useMutation({
    mutationFn: ({
      recommendationId,
      expectedVersionId,
    }: {
      recommendationId: string;
      expectedVersionId?: string;
    }) =>
      recommendationsApi.apply(datasetId, recommendationId, expectedVersionId),
    onSuccess: () => {
      invalidateWorkbench();
      void qc.invalidateQueries({ queryKey: ["datasets"] });
    },
  });

  const createComparison = useMutation({
    mutationFn: (payload: HistoryComparisonRequest) =>
      historyApi.compare(datasetId, payload),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.comparisons(datasetId) });
    },
  });

  const createJob = useMutation({
    mutationFn: (payload: JobCreateRequest) => jobsApi.create(datasetId, payload),
    onSuccess: invalidateWorkbench,
  });

  return {
    runProfile,
    runDetections,
    runScore,
    runInterpretation,
    runRecommendations,
    validateRecommendation,
    applyRecommendation,
    createComparison,
    createJob,
    invalidateWorkbench,
  };
}

export function useRenameDataset() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ datasetId, name }: { datasetId: string; name: string }) =>
      datasetsApi.update(datasetId, { name }),
    onSuccess: (updated, { datasetId }) => {
      qc.setQueryData(queryKeys.dataset(datasetId), updated);
      void qc.invalidateQueries({ queryKey: ["dataset", datasetId] });
      void qc.invalidateQueries({ queryKey: ["datasets"] });
      void qc.invalidateQueries({ queryKey: ["agent", "threads"] });
    },
  });
}

export function useDeleteDataset() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (datasetId: string) => datasetsApi.remove(datasetId),
    onSuccess: (_res, datasetId) => {
      qc.removeQueries({ queryKey: ["dataset", datasetId] });
      void qc.invalidateQueries({ queryKey: ["datasets"] });
      void qc.invalidateQueries({ queryKey: ["agent", "threads"] });
    },
  });
}

export function useAgentThreads(datasetId?: string) {
  return useQuery({
    queryKey: queryKeys.agentThreads(datasetId),
    queryFn: () => agentApi.listThreads(datasetId),
    retry: retryUnlessMissingOrConflict,
  });
}

export function useAgentThread(threadId?: string) {
  return useQuery({
    queryKey: queryKeys.agentThread(threadId ?? ""),
    queryFn: () => agentApi.getThread(threadId!),
    enabled: Boolean(threadId),
    retry: retryUnlessMissingOrConflict,
  });
}

export function useAgentMutations(datasetId?: string) {
  const qc = useQueryClient();

  const createThread = useMutation({
    mutationFn: agentApi.createThread,
    onSuccess: (created) => {
      void qc.invalidateQueries({ queryKey: ["agent", "threads"] });
      qc.setQueryData(queryKeys.agentThread(created.thread_id), created);
    },
  });

  const sendMessage = useMutation({
    mutationFn: ({
      threadId,
      content,
      versionId,
      focusRecommendationId,
    }: {
      threadId: string;
      content: string;
      versionId?: string | null;
      focusRecommendationId?: string | null;
    }) =>
      agentApi.sendMessage(threadId, {
        content,
        dataset_id: datasetId ?? null,
        dataset_version_id: versionId ?? null,
        focus_recommendation_id: focusRecommendationId ?? null,
      }),
    onSuccess: (turn) => {
      qc.setQueryData(queryKeys.agentThread(turn.thread.thread_id), turn.thread);
      void qc.invalidateQueries({ queryKey: ["agent", "threads"] });
      if (turn.thread.dataset_id) {
        void qc.invalidateQueries({ queryKey: ["dataset", turn.thread.dataset_id] });
      }
    },
  });

  return { createThread, sendMessage };
}

export function useAuth() {
  return useQuery({
    queryKey: queryKeys.authMe,
    queryFn: () => authApi.me(),
    retry: (count, error) => {
      if (error instanceof DataLintApiError && error.status === 401) {
        return false;
      }
      return retryUnlessMissingOrConflict(count, error);
    },
    staleTime: 60_000,
  });
}

export function useAuthMutations() {
  const qc = useQueryClient();

  const clearWorkspaceCache = () => {
    qc.removeQueries({
      predicate: (query) =>
        query.queryKey[0] !== "auth" && query.queryKey[0] !== "ops",
    });
  };

  const login = useMutation({
    mutationFn: authApi.login,
    onSuccess: (user) => {
      clearWorkspaceCache();
      qc.setQueryData(queryKeys.authMe, user);
    },
  });

  const register = useMutation({
    mutationFn: authApi.register,
    onSuccess: (user) => {
      clearWorkspaceCache();
      qc.setQueryData(queryKeys.authMe, user);
    },
  });

  const logout = useMutation({
    mutationFn: authApi.logout,
    onSettled: () => {
      clearWorkspaceCache();
      qc.setQueryData(queryKeys.authMe, null);
    },
  });

  return { login, register, logout };
}

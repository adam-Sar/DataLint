import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { motion } from "motion/react";
import {
  AlertTriangle,
  Check,
  ChevronRight,
  Copy,
  GitCompare,
  Pencil,
  Play,
  Trash2,
  X,
} from "lucide-react";
import { DataLintApiError } from "@/api/client";
import {
  isNotReadyConflict,
  useDataset,
  useDatasetFindings,
  useDatasetMutations,
  useDatasetProfile,
  useDatasetScore,
  useDatasetVersions,
  useDeleteDataset,
  useInterpretations,
  useRecommendations,
  useRenameDataset,
} from "@/api/hooks";
import { FormatBadge, GradeBadge } from "@/components/common/DomainBadges";
import { ErrorBanner } from "@/components/common/ErrorBanner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn, formatBytes, formatNumber, formatRelativeTime, shortHash } from "@/lib/utils";

const ProfileTab = lazy(() => import("@/components/workbench/ProfileTab"));
const FindingsTab = lazy(() => import("@/components/workbench/FindingsTab"));
const QualityScoreTab = lazy(() => import("@/components/workbench/QualityScoreTab"));
const AIReasoningTab = lazy(() => import("@/components/workbench/AIReasoningTab"));
const RecommendationsTab = lazy(
  () => import("@/components/workbench/RecommendationsTab"),
);
const VersionsDriftTab = lazy(() => import("@/components/workbench/VersionsDriftTab"));

export type WorkbenchTabId =
  | "profile"
  | "findings"
  | "score"
  | "ai"
  | "recommendations"
  | "versions";

const TABS: Array<{ id: WorkbenchTabId; label: string }> = [
  { id: "profile", label: "Data & Profile" },
  { id: "findings", label: "Findings" },
  { id: "score", label: "Quality Score" },
  { id: "ai", label: "AI Reasoning" },
  { id: "recommendations", label: "Recommendations" },
  { id: "versions", label: "Versions & Drift" },
];

export default function DatasetWorkbenchPage() {
  const { datasetId = "" } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const deleteDataset = useDeleteDataset();
  const renameDataset = useRenameDataset();

  const tabParam = searchParams.get("tab") as WorkbenchTabId | null;
  const activeTab: WorkbenchTabId = TABS.some((t) => t.id === tabParam)
    ? tabParam!
    : "profile";
  const focusedColumn = searchParams.get("column");
  const focusedFindingId = searchParams.get("finding");
  const focusedRecId = searchParams.get("rec");
  const shouldAutoPrompt = searchParams.get("autoprompt") === "1";

  const datasetQuery = useDataset(datasetId);
  const versionsQuery = useDatasetVersions(datasetId);

  const versions = versionsQuery.data?.items ?? [];
  const latestVersion = datasetQuery.data?.current_version ?? versions[0] ?? null;
  const [selectedVersionId, setSelectedVersionId] = useState<string>("");

  useEffect(() => {
    setSelectedVersionId("");
    setRenaming(false);
    setRenameDraft("");
  }, [datasetId]);

  const activeVersionId = selectedVersionId || latestVersion?.id || "";
  const activeVersion =
    versions.find((v) => v.id === activeVersionId) ?? latestVersion;
  const isLatestVersion =
    !activeVersion || !latestVersion || activeVersion.id === latestVersion.id;

  const profileQuery = useDatasetProfile(datasetId, activeVersionId, isLatestVersion);
  const profileReady = Boolean(profileQuery.data) && !isNotReadyConflict(profileQuery.error);
  const activeProfileId = profileReady ? profileQuery.data?.profile_id : undefined;
  const scopedReady = !activeVersionId || Boolean(activeProfileId);

  const findingsQuery = useDatasetFindings(
    datasetId,
    1,
    activeVersionId || undefined,
    activeProfileId,
    scopedReady,
  );
  const scoreQuery = useDatasetScore(datasetId, activeVersionId, isLatestVersion);
  const interpretationsQuery = useInterpretations(
    datasetId,
    activeVersionId || undefined,
    activeProfileId,
    scopedReady,
  );
  const recommendationsQuery = useRecommendations(
    datasetId,
    activeVersionId || undefined,
    activeProfileId,
    scopedReady,
  );

  const mutations = useDatasetMutations(datasetId);

  const [pipelineStep, setPipelineStep] = useState<string | null>(null);
  const [pipelineNotice, setPipelineNotice] = useState<string | null>(null);
  const [pipelineError, setPipelineError] = useState<unknown>(null);
  const [recMode, setRecMode] = useState<"ai" | "rules">("ai");
  const [copiedSha, setCopiedSha] = useState(false);
  const pipelineAbortRef = useRef<AbortController | null>(null);

  const setTab = (
    tab: WorkbenchTabId,
    extra?: Record<string, string | null>,
    opts?: { replace?: boolean; preserveScroll?: boolean },
  ) => {
    const next = new URLSearchParams(searchParams);
    next.set("tab", tab);
    if (extra) {
      for (const [k, v] of Object.entries(extra)) {
        if (v === null) next.delete(k);
        else next.set(k, v);
      }
    }
    setSearchParams(next, opts?.replace ? { replace: true } : undefined);
    if (!opts?.preserveScroll) {
      window.scrollTo(0, 0);
    }
  };

  const runFullPipeline = async () => {
    setPipelineError(null);
    setPipelineNotice(null);
    pipelineAbortRef.current?.abort();
    const controller = new AbortController();
    pipelineAbortRef.current = controller;
    try {
      setPipelineStep("Profiling...");
      await mutations.runProfile.mutateAsync();
      if (controller.signal.aborted) return;
      setPipelineStep("Detecting...");
      const detectionRun = await mutations.runDetections.mutateAsync();
      if (controller.signal.aborted) return;
      if (detectionRun.finding_count === 0) {
        setPipelineNotice(
          "No findings detected. Score, AI reasoning, and recommendations only run when findings exist.",
        );
        return;
      }
      setPipelineStep("Scoring...");
      await mutations.runScore.mutateAsync();
      if (controller.signal.aborted) return;
      setPipelineStep("Interpreting...");
      await mutations.runInterpretation.mutateAsync();
      if (controller.signal.aborted) return;
      setPipelineStep(recMode === "ai" ? "Recommending (AI)..." : "Recommending (Rules)...");
      await mutations.runRecommendations.mutateAsync({
        mode: recMode,
        signal: controller.signal,
      });
    } catch (err) {
      if (err instanceof DataLintApiError && err.code === "request_canceled") {
        setPipelineNotice("Analysis run canceled.");
      } else {
        setPipelineError(err);
      }
    } finally {
      if (pipelineAbortRef.current === controller) {
        pipelineAbortRef.current = null;
      }
      setPipelineStep(null);
    }
  };

  const cancelFullPipeline = () => {
    pipelineAbortRef.current?.abort();
    mutations.runRecommendations.reset();
    setPipelineStep(null);
    setPipelineNotice("Analysis run canceled.");
  };

  const copySha = async () => {
    if (!activeVersion?.content_sha256) return;
    await navigator.clipboard?.writeText(activeVersion.content_sha256).catch(() => {});
    setCopiedSha(true);
    setTimeout(() => setCopiedSha(false), 1500);
  };

  if (datasetQuery.isLoading) {
    return (
      <div className="space-y-4">
        <div className="h-8 w-64 rounded-[var(--radius-control)] bg-[var(--bg-raised)]" />
        <div className="h-32 rounded-[var(--radius-card)] bg-[var(--bg-raised)]" />
      </div>
    );
  }

  if (datasetQuery.isError || !datasetQuery.data) {
    return (
      <ErrorBanner
        error={datasetQuery.error}
        title="Could not load dataset"
        onRetry={() => void datasetQuery.refetch()}
      />
    );
  }

  const dataset = datasetQuery.data;
  const activeFindings = scopedReady ? (findingsQuery.data?.items ?? []) : [];
  const findingsCount = scopedReady
    ? (findingsQuery.data?.pagination.total_items ?? activeFindings.length)
    : 0;
  const detectionsReady = scopedReady && findingsQuery.isSuccess && findingsCount > 0;
  const scoreReady = Boolean(scoreQuery.data) && !isNotReadyConflict(scoreQuery.error);
  const aiReady = scopedReady && (interpretationsQuery.data?.items.length ?? 0) > 0;
  const scopedRecs = scopedReady ? (recommendationsQuery.data?.items ?? []) : [];
  const recsCount = scopedReady
    ? (recommendationsQuery.data?.pagination.total_items ?? scopedRecs.length)
    : 0;
  const recsReady = recsCount > 0;
  const isLargeDataset = Boolean(
    activeVersion &&
      (activeVersion.size_bytes >= 5 * 1024 * 1024 ||
        activeVersion.row_count >= 50_000),
  );

  return (
    <div className="space-y-5">
      {/* Breadcrumb */}
      <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-[13px] text-[var(--text-muted)]">
        <Link to="/datasets" className="hover:text-[var(--text-primary)]">
          Datasets
        </Link>
        <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.5} />
        <span className="font-medium text-[var(--text-primary)] truncate">
          {dataset.name}
        </span>
        {activeVersion && (
          <>
            <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.5} />
            <span className="font-mono text-[12px] text-[var(--text-secondary)]">
              v{activeVersion.version_number}
            </span>
          </>
        )}
      </nav>

      {/* Dataset Workbench Header */}
      <div className="rounded-[var(--radius-card)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-xs)]">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="space-y-2 min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              {renaming ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const trimmed = renameDraft.trim();
                    if (!trimmed || renameDataset.isPending) return;
                    void renameDataset
                      .mutateAsync({ datasetId: dataset.id, name: trimmed })
                      .then(() => setRenaming(false));
                  }}
                  className="flex flex-wrap items-center gap-1.5"
                >
                  <Input
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        setRenaming(false);
                        renameDataset.reset();
                      }
                    }}
                    aria-label="New dataset name"
                    maxLength={255}
                    autoFocus
                    disabled={renameDataset.isPending}
                    className="h-9 w-64 text-[15px] font-medium"
                  />
                  <Button
                    type="submit"
                    size="sm"
                    disabled={!renameDraft.trim() || renameDataset.isPending}
                  >
                    <Check className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span>{renameDataset.isPending ? "Saving..." : "Save"}</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={renameDataset.isPending}
                    onClick={() => {
                      setRenaming(false);
                      renameDataset.reset();
                    }}
                  >
                    Cancel
                  </Button>
                </form>
              ) : (
                <>
                  <h1 className="text-[24px] font-medium tracking-[-0.015em] text-[var(--text-primary)] leading-tight">
                    {dataset.name}
                  </h1>
                  <button
                    type="button"
                    onClick={() => {
                      setRenameDraft(dataset.name);
                      setRenaming(true);
                      renameDataset.reset();
                    }}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-tag)] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] cursor-pointer"
                    aria-label="Rename dataset"
                    title="Rename dataset across all sections and versions"
                  >
                    <Pencil className="h-3.5 w-3.5" strokeWidth={1.5} />
                  </button>
                </>
              )}
              {activeVersion && <FormatBadge format={activeVersion.format} />}
              {scoreReady && scoreQuery.data && (
                <div className="inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 py-0.5">
                  <GradeBadge grade={scoreQuery.data.grade} size="sm" />
                  <span className="font-mono text-[12px] font-medium tabular-nums text-[var(--text-primary)]">
                    {scoreQuery.data.score.toFixed(1)}/100
                  </span>
                </div>
              )}
            </div>

            {dataset.description && (
              <p className="max-w-2xl text-[13px] text-[var(--text-secondary)]">
                {dataset.description}
              </p>
            )}

            {activeVersion && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-1 text-[12px] text-[var(--text-secondary)]">
                <span className="font-mono tabular-nums">
                  {formatNumber(activeVersion.row_count)} rows
                </span>
                <span className="font-mono tabular-nums">
                  {formatNumber(activeVersion.column_count)} columns
                </span>
                <span className="font-mono tabular-nums">
                  {formatBytes(activeVersion.size_bytes)}
                </span>
                <button
                  type="button"
                  onClick={copySha}
                  className="inline-flex items-center gap-1 font-mono text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  title={`Copy full SHA-256: ${activeVersion.content_sha256}`}
                >
                  <span>sha256:{shortHash(activeVersion.content_sha256)}</span>
                  {copiedSha ? (
                    <Check className="h-3 w-3 text-[var(--status-success)]" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                </button>
                <span className="text-[var(--text-muted)]">
                  Ingested {formatRelativeTime(activeVersion.created_at)}
                </span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {versions.length > 0 && (
              <div className="w-40">
                <Select value={activeVersionId} onValueChange={setSelectedVersionId}>
                  <SelectTrigger aria-label="Select dataset version">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {versions.map((v) => (
                      <SelectItem key={v.id} value={v.id}>
                        v{v.version_number}
                        {v.id === latestVersion?.id ? " (latest)" : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            <Button
              variant="secondary"
              onClick={() => setTab("versions")}
              disabled={versions.length < 2}
              title={
                versions.length < 2
                  ? "Requires at least two versions"
                  : "Compare versions"
              }
            >
              <GitCompare className="h-3.5 w-3.5" strokeWidth={1.5} />
              <span>Compare</span>
            </Button>

            <div
              role="group"
              aria-label="Recommendation engine for Run analysis"
              className="inline-flex rounded-[var(--radius-control)] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-0.5 text-[12px]"
            >
              <button
                type="button"
                disabled={Boolean(pipelineStep)}
                onClick={() => setRecMode("ai")}
                className={cn(
                  "rounded-[6px] px-2.5 py-1 font-medium transition-colors cursor-pointer disabled:opacity-50",
                  recMode === "ai"
                    ? "bg-[var(--bg-surface)] text-[var(--accent-primary)] shadow-[var(--shadow-xs)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
                )}
                title="AI recommendations: slower (up to 5 min timeout), much higher accuracy"
              >
                AI rec
              </button>
              <button
                type="button"
                disabled={Boolean(pipelineStep)}
                onClick={() => setRecMode("rules")}
                className={cn(
                  "rounded-[6px] px-2.5 py-1 font-medium transition-colors cursor-pointer disabled:opacity-50",
                  recMode === "rules"
                    ? "bg-[var(--bg-surface)] text-[var(--accent-primary)] shadow-[var(--shadow-xs)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
                )}
                title="Rule-based recommendations: faster, much lower accuracy"
              >
                Rule-based
              </button>
            </div>

            <Button
              onClick={() => void runFullPipeline()}
              disabled={Boolean(pipelineStep) || !isLatestVersion}
              className="min-w-[144px]"
              title={
                !isLatestVersion
                  ? "Switch to latest version to run analysis"
                  : "Run full analysis"
              }
            >
              <Play className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>{pipelineStep ?? "Run analysis"}</span>
            </Button>

            {pipelineStep && (
              <Button
                variant="secondary"
                size="sm"
                onClick={cancelFullPipeline}
                title="Cancel active analysis step"
              >
                <X className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>Cancel</span>
              </Button>
            )}

            {confirmDelete ? (
              <div className="inline-flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={deleteDataset.isPending}
                  onClick={() => {
                    void deleteDataset
                      .mutateAsync(dataset.id)
                      .then(() => navigate("/datasets", { replace: true }));
                  }}
                >
                  {deleteDataset.isPending ? "Deleting..." : "Confirm delete"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={deleteDataset.isPending}
                  onClick={() => setConfirmDelete(false)}
                >
                  Cancel
                </Button>
              </div>
            ) : (
              <Button
                variant="secondary"
                onClick={() => setConfirmDelete(true)}
                aria-label="Delete dataset"
              >
                <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                <span>Delete</span>
              </Button>
            )}
          </div>
        </div>

        {renameDataset.isError && (
          <ErrorBanner
            error={renameDataset.error}
            title="Could not rename dataset"
            className="mt-3"
          />
        )}

        {deleteDataset.isError && (
          <ErrorBanner
            error={deleteDataset.error}
            title="Could not delete dataset"
            className="mt-3"
          />
        )}

        {/* Pipeline stages strip */}
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[var(--border-hairline)] pt-3.5 text-[12px]">
          <span className="mr-1 text-[var(--text-muted)]">Stages:</span>
          {[
            { label: "Profiled", ready: profileReady, tab: "profile" as const },
            { label: "Detected", ready: detectionsReady, tab: "findings" as const },
            { label: "Scored", ready: scoreReady, tab: "score" as const },
            { label: "Interpreted", ready: aiReady, tab: "ai" as const },
            {
              label: "Recommended",
              ready: recsReady,
              tab: "recommendations" as const,
            },
          ].map((stage, idx) => (
            <div key={stage.label} className="inline-flex items-center gap-1.5">
              {idx > 0 && (
                <span className="text-[var(--border-strong)]" aria-hidden="true">
                  /
                </span>
              )}
              <button
                type="button"
                onClick={() => setTab(stage.tab)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-[var(--radius-tag)] px-2 py-0.5 font-medium transition-colors cursor-pointer",
                  stage.ready
                    ? "bg-[var(--status-success-bg)] text-[var(--status-success)]"
                    : "bg-[var(--bg-raised)] text-[var(--text-muted)] hover:text-[var(--text-primary)]",
                )}
              >
                <span
                  className={cn(
                    "h-1.5 w-1.5 rounded-full",
                    stage.ready ? "bg-[var(--q-green-600)]" : "bg-[var(--q-slate-400)]",
                  )}
                />
                <span>{stage.label}</span>
              </button>
            </div>
          ))}
        </div>
      </div>

      {isLargeDataset && activeVersion && (
        <div className="flex flex-wrap items-center gap-2 rounded-[var(--radius-card)] border border-[#fde68a] bg-[var(--status-warning-bg)] px-4 py-2.5 text-[12px] text-[var(--text-primary)]">
          <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--status-warning)]" />
          <span>
            <strong>Large file ({formatNumber(activeVersion.row_count)} rows · {formatBytes(activeVersion.size_bytes)}):</strong>{" "}
            AI reasoning and AI recommendations allow up to a 5-minute timeout and may still take a long time or fail/time out. Switch to <strong>Rule-based</strong> for instant results.
          </span>
        </div>
      )}

      {!isLatestVersion && latestVersion && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-card)] border border-[#fde68a] bg-[var(--status-warning-bg)] px-4 py-2.5 text-[13px] text-[var(--text-primary)]">
          <span>
            Viewing historical version <strong>v{activeVersion?.version_number}</strong>{" "}
            (read-only). Analysis, validation, and transformations run on latest{" "}
            <strong>v{latestVersion.version_number}</strong>.
          </span>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setSelectedVersionId("")}
          >
            Switch to v{latestVersion.version_number} (latest)
          </Button>
        </div>
      )}

      {Boolean(pipelineError) && (
        <ErrorBanner error={pipelineError} title="Pipeline run stopped" />
      )}

      {pipelineNotice && (
        <div className="rounded-[var(--radius-card)] border border-[#bae6fd] bg-[var(--accent-subtle)] px-4 py-3 text-[13px] text-[var(--text-primary)]">
          {pipelineNotice}
        </div>
      )}

      {/* Kaggle-style horizontal tab strip */}
      <div
        role="tablist"
        aria-label="Dataset workbench views"
        className="flex items-center gap-1 overflow-x-auto border-b border-[var(--border-hairline)]"
      >
        {TABS.map((tab) => {
          const isActive = activeTab === tab.id;
          const count =
            tab.id === "findings" && findingsCount > 0
              ? findingsCount
              : tab.id === "recommendations" && recsCount > 0
                ? recsCount
                : tab.id === "versions" && versions.length > 0
                  ? versions.length
                  : null;

          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setTab(tab.id, { column: null, finding: null })}
              className={cn(
                "relative inline-flex items-center gap-2 px-3.5 py-2.5 text-[13px] font-medium whitespace-nowrap transition-colors cursor-pointer",
                isActive
                  ? "text-[var(--accent-primary)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
              )}
            >
              <span>{tab.label}</span>
              {count !== null && (
                <span
                  className={cn(
                    "rounded-[var(--radius-tag)] px-1.5 py-0.5 font-mono text-[11px] leading-none tabular-nums",
                    isActive
                      ? "bg-[var(--accent-subtle)] text-[var(--accent-primary)]"
                      : "bg-[var(--bg-raised)] text-[var(--text-muted)]",
                  )}
                >
                  {count}
                </span>
              )}
              {isActive && (
                <motion.span
                  layoutId="workbench-tab-underline"
                  transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                  className="absolute inset-x-0 bottom-0 h-[2px] bg-[var(--accent-primary)]"
                />
              )}
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      <Suspense
        fallback={
          <div className="h-64 rounded-[var(--radius-card)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 text-[13px] text-[var(--text-muted)]">
            Loading view...
          </div>
        }
      >
        {activeTab === "profile" && (
          <ProfileTab
            datasetId={datasetId}
            version={activeVersion}
            isLatestVersion={isLatestVersion}
            profile={profileQuery.data}
            profileLoading={profileQuery.isLoading}
            profileError={profileQuery.error}
            findings={activeFindings}
            initialColumn={focusedColumn}
            onRunProfile={() => mutations.runProfile.mutate()}
            isRunningProfile={mutations.runProfile.isPending}
            runProfileError={mutations.runProfile.error}
            onOpenFindingsForColumn={(colName) =>
              setTab("findings", { column: colName, finding: null })
            }
          />
        )}

        {activeTab === "findings" && (
          <FindingsTab
            datasetId={datasetId}
            versionId={activeVersionId || undefined}
            activeProfileId={activeProfileId}
            isLatestVersion={isLatestVersion}
            profileReady={profileReady}
            initialColumnFilter={focusedColumn}
            initialFindingId={focusedFindingId}
            onInspectColumn={(colName) =>
              setTab("profile", { column: colName, finding: null })
            }
          />
        )}

        {activeTab === "score" && (
          <QualityScoreTab
            datasetId={datasetId}
            versionId={activeVersionId}
            isLatestVersion={isLatestVersion}
            detectionsReady={detectionsReady}
          />
        )}

        {activeTab === "ai" && (
          <AIReasoningTab
            datasetId={datasetId}
            datasetName={dataset.name}
            versionId={activeVersion?.id}
            versionNumber={activeVersion?.version_number}
            activeProfileId={activeProfileId}
            isLatestVersion={isLatestVersion}
            detectionsReady={detectionsReady}
            findings={activeFindings}
            recommendations={scopedRecs}
            focusRecommendationId={focusedRecId}
            autoPrompt={(() => {
              if (!shouldAutoPrompt || !focusedRecId) return null;
              const rec = scopedRecs.find(
                (r) => r.recommendation_id === focusedRecId,
              );
              if (!rec) {
                return `Explain recommendation ${focusedRecId} for dataset "${dataset.name}" and review its validated impact before I apply it.`;
              }
              return `Explain recommendation "${rec.title}" (${rec.operation?.kind ?? rec.kind}) for dataset "${dataset.name}" and review its validated impact before I apply it.`;
            })()}
            onInspectFinding={(findingId) =>
              setTab("findings", { finding: findingId, column: null, rec: null, autoprompt: null })
            }
            onOpenRecommendations={() =>
              setTab("recommendations", { rec: null, autoprompt: null })
            }
            onAutoPromptConsumed={() =>
              setTab("ai", { autoprompt: null }, { replace: true, preserveScroll: true })
            }
            onApplied={() => setSelectedVersionId("")}
          />
        )}

        {activeTab === "recommendations" && (
          <RecommendationsTab
            datasetId={datasetId}
            activeVersionId={activeVersionId || undefined}
            activeProfileId={activeProfileId}
            latestVersionId={latestVersion?.id}
            latestVersionNumber={latestVersion?.version_number}
            isLatestVersion={isLatestVersion}
            detectionsReady={detectionsReady}
            recommendationMode={recMode}
            onChangeRecommendationMode={setRecMode}
            isAnalysisRunning={Boolean(pipelineStep)}
            isLargeDataset={isLargeDataset}
            datasetSummary={
              activeVersion
                ? {
                    rowCount: activeVersion.row_count,
                    sizeBytes: activeVersion.size_bytes,
                  }
                : undefined
            }
            onInspectFinding={(findingId) =>
              setTab("findings", { finding: findingId, column: null })
            }
            onOpenVersions={() => setTab("versions", { column: null, finding: null })}
            onSwitchToLatest={() => setSelectedVersionId("")}
            onApplied={() => setSelectedVersionId("")}
            onDiscussRecommendation={(rec) =>
              setTab("ai", {
                rec: rec.recommendation_id,
                autoprompt: "1",
                column: null,
                finding: null,
              })
            }
          />
        )}

        {activeTab === "versions" && <VersionsDriftTab datasetId={datasetId} />}
      </Suspense>
    </div>
  );
}

import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ChevronRight, Play, PlaySquare } from "lucide-react";
import { useDatasetJobs, useDatasetMutations, useDatasets } from "@/api/hooks";
import type { JobKindLiteral, JobResponse } from "@/api/types";
import { JobStatusBadge } from "@/components/common/DomainBadges";
import { EmptyState } from "@/components/common/EmptyState";
import { ErrorBanner } from "@/components/common/ErrorBanner";
import { SpotArtwork } from "@/components/common/SpotArtwork";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDurationMs, formatNumber, formatTimestamp } from "@/lib/utils";

const QUICK_JOB_KINDS: Array<{ kind: JobKindLiteral; label: string }> = [
  { kind: "profile", label: "Profile dataset" },
  { kind: "detect", label: "Run detectors" },
  { kind: "score", label: "Compute quality score" },
  { kind: "recommendations", label: "Generate recommendations" },
];

function tabForJobKind(kind: string): string {
  switch (kind) {
    case "profile":
      return "profile";
    case "detect":
      return "findings";
    case "score":
      return "score";
    case "recommendations":
    case "validate":
    case "apply":
      return "recommendations";
    case "ai":
    case "interpret":
      return "ai";
    default:
      return "profile";
  }
}

function formatJobOutcome(job: JobResponse): string {
  const error = job.error ?? {};
  if (Object.keys(error).length > 0) {
    const msg = error.message ?? error.code ?? error.detail;
    return typeof msg === "string" && msg.trim() ? msg : "Job failed";
  }

  const res = job.result ?? {};
  if (Object.keys(res).length === 0) {
    return job.status === "pending" || job.status === "running" ? "In progress" : "-";
  }

  if (job.kind === "score" && typeof res.score === "number") {
    const grade = typeof res.grade === "string" ? ` (${res.grade})` : "";
    return `Score ${res.score.toFixed(2)}${grade}`;
  }
  if (job.kind === "detect") {
    const count =
      typeof res.finding_count === "number"
        ? res.finding_count
        : Array.isArray(res.finding_ids)
          ? res.finding_ids.length
          : null;
    if (count !== null) {
      return `${formatNumber(count)} finding${count === 1 ? "" : "s"}`;
    }
  }
  if (job.kind === "profile") {
    const sample =
      typeof res.sample_size === "number" ? `${formatNumber(res.sample_size)} rows profiled` : null;
    const cols =
      typeof res.column_count === "number" ? `${formatNumber(res.column_count)} cols` : null;
    if (sample || cols) return [sample, cols].filter(Boolean).join(" · ");
    return "Profile completed";
  }
  if (job.kind === "recommendations") {
    const count = Array.isArray(res.recommendation_ids)
      ? res.recommendation_ids.length
      : typeof res.recommendation_count === "number"
        ? res.recommendation_count
        : null;
    if (count !== null) {
      return `${formatNumber(count)} recommendation${count === 1 ? "" : "s"}`;
    }
  }

  const pairs = Object.entries(res)
    .filter(([k]) => !k.endsWith("_id") && !k.endsWith("_ids"))
    .slice(0, 3)
    .map(([k, v]) => `${k.replace(/_/g, " ")}: ${Array.isArray(v) ? v.length : String(v)}`);
  return pairs.length > 0 ? pairs.join(" · ") : "Completed";
}

export default function JobsPage() {
  const navigate = useNavigate();
  const { data: datasetsData, isLoading: loadingDatasets } = useDatasets(1, 50);
  const datasets = datasetsData?.items ?? [];

  const [selectedDatasetId, setSelectedDatasetId] = useState<string>("");
  const activeDatasetId = selectedDatasetId || datasets[0]?.id || "";
  const [selectedKind, setSelectedKind] = useState<JobKindLiteral>("profile");

  const {
    data: jobsData,
    isLoading: loadingJobs,
    isError,
    error,
    refetch,
  } = useDatasetJobs(activeDatasetId);
  const { createJob } = useDatasetMutations(activeDatasetId);

  const handleDispatch = () => {
    if (!activeDatasetId) return;
    createJob.mutate({
      kind: selectedKind,
      title: QUICK_JOB_KINDS.find((k) => k.kind === selectedKind)?.label,
      parameters: {},
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-[28px] font-medium tracking-[-0.015em] text-[var(--text-primary)] leading-[1.15]">
            Analysis jobs
          </h1>
          <p className="mt-1.5 text-[14px] text-[var(--text-secondary)]">
            Run background profiling, detection, scoring, and recommendation jobs.
          </p>
        </div>
      </div>

      {datasets.length === 0 && !loadingDatasets ? (
        <EmptyState
          icon={PlaySquare}
          illustration="drafting-chronograph"
          title="No datasets yet"
          description="Upload a dataset before running analysis jobs."
        />
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Run job</CardTitle>
              {activeDatasetId && (
                <Link
                  to={`/datasets/${activeDatasetId}`}
                  className="text-[12px] font-medium text-[var(--accent-primary)] hover:underline"
                >
                  Open dataset
                </Link>
              )}
            </CardHeader>
            <CardContent className="flex flex-wrap items-center gap-3">
              <div className="w-64">
                <Select value={activeDatasetId} onValueChange={setSelectedDatasetId}>
                  <SelectTrigger aria-label="Select dataset">
                    <SelectValue placeholder="Choose dataset" />
                  </SelectTrigger>
                  <SelectContent>
                    {datasets.map((ds) => (
                      <SelectItem key={ds.id} value={ds.id}>
                        {ds.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="w-56">
                <Select
                  value={selectedKind}
                  onValueChange={(v) => setSelectedKind(v as JobKindLiteral)}
                >
                  <SelectTrigger aria-label="Select job kind">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {QUICK_JOB_KINDS.map((item) => (
                      <SelectItem key={item.kind} value={item.kind}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <Button
                onClick={handleDispatch}
                disabled={!activeDatasetId || createJob.isPending}
              >
                <Play className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>{createJob.isPending ? "Running..." : "Run job"}</span>
              </Button>
            </CardContent>
          </Card>

          {createJob.isError && (
            <ErrorBanner error={createJob.error} title="Job execution failed" />
          )}

          {isError && (
            <ErrorBanner
              error={error}
              title="Could not load jobs"
              onRetry={() => void refetch()}
            />
          )}

          <Card className="overflow-hidden">
            <CardHeader>
              <CardTitle>Recent jobs</CardTitle>
              <span className="font-mono text-[12px] text-[var(--text-muted)] tabular-nums">
                {jobsData?.pagination.total_items ?? 0} runs
              </span>
            </CardHeader>
            {loadingJobs ? (
              <div className="p-6 text-[13px] text-[var(--text-muted)]">Loading jobs...</div>
            ) : (jobsData?.items.length ?? 0) === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 p-8 text-center">
                <SpotArtwork variant="drafting-chronograph" className="h-24 w-24" />
                <p className="text-[13px] text-[var(--text-muted)]">
                  No jobs recorded for this dataset yet.
                </p>
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Kind</TableHead>
                    <TableHead>Title</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Duration</TableHead>
                    <TableHead>Formula</TableHead>
                    <TableHead>Created</TableHead>
                    <TableHead>Outcome</TableHead>
                    <TableHead className="w-8" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {jobsData?.items.map((job) => {
                    const duration =
                      job.started_at && job.completed_at
                        ? new Date(job.completed_at).getTime() -
                          new Date(job.started_at).getTime()
                        : null;
                    const hasError = Object.keys(job.error ?? {}).length > 0;
                    const targetUrl = `/datasets/${job.dataset_id}?tab=${tabForJobKind(job.kind)}`;

                    return (
                      <TableRow
                        key={job.job_id}
                        role="link"
                        tabIndex={0}
                        onClick={() => navigate(targetUrl)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            navigate(targetUrl);
                          }
                        }}
                        className="cursor-pointer hover:bg-[var(--bg-hover)]"
                      >
                        <TableCell className="font-mono text-[12px] font-medium">
                          {job.kind}
                        </TableCell>
                        <TableCell className="font-medium text-[var(--text-primary)]">
                          {job.title}
                        </TableCell>
                        <TableCell>
                          <JobStatusBadge status={job.status} />
                        </TableCell>
                        <TableCell className="font-mono text-[12px] tabular-nums text-[var(--text-secondary)]">
                          {formatDurationMs(duration)}
                        </TableCell>
                        <TableCell className="font-mono text-[12px] text-[var(--text-muted)]">
                          {job.formula_version}
                        </TableCell>
                        <TableCell className="text-[12px] text-[var(--text-secondary)] whitespace-nowrap">
                          {formatTimestamp(job.created_at)}
                        </TableCell>
                        <TableCell
                          className={
                            hasError
                              ? "max-w-xs truncate text-[12px] text-[var(--status-critical)]"
                              : "max-w-xs truncate text-[12px] text-[var(--text-secondary)]"
                          }
                        >
                          {formatJobOutcome(job)}
                        </TableCell>
                        <TableCell className="text-right text-[var(--text-muted)]">
                          <ChevronRight className="inline h-4 w-4" strokeWidth={1.5} />
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </Card>
        </>
      )}
    </div>
  );
}

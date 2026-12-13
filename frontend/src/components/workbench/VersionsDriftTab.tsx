import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Download, GitCommitHorizontal, GitCompare, Play } from "lucide-react";
import { datasetsApi } from "@/api/endpoints";
import {
  isNotReadyConflict,
  useDatasetComparisons,
  useDatasetFindings,
  useDatasetLineage,
  useDatasetMutations,
  useDatasetProfile,
  useDatasetScore,
  useDatasetVersions,
  useVersionRows,
} from "@/api/hooks";
import VersionDiffPane from "./VersionDiffPane";
import type {
  DatasetProfileResponse,
  DatasetRowsPreviewResponse,
  DatasetVersionResponse,
  FindingResponse,
  QualityScoreResponse,
} from "@/api/types";
import { FormatBadge, GradeBadge } from "@/components/common/DomainBadges";
import { ErrorBanner } from "@/components/common/ErrorBanner";
import { Badge } from "@/components/ui/badge";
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
import {
  cn,
  formatBytes,
  formatNumber,
  formatPercent,
  formatTimestamp,
  shortHash,
} from "@/lib/utils";

type ComparePane = "changes" | "results" | "schema" | "rows" | "drift";

function psiSeverity(psi: number): {
  label: string;
  variant: "success" | "warning" | "critical";
} {
  if (psi >= 0.2) return { label: "Significant", variant: "critical" };
  if (psi >= 0.1) return { label: "Moderate", variant: "warning" };
  return { label: "Stable", variant: "success" };
}

function VersionResultCard({
  role,
  datasetId,
  version,
  profile,
  profileMissing,
  score,
  findings,
}: {
  role: string;
  datasetId: string;
  version: DatasetVersionResponse;
  profile?: DatasetProfileResponse;
  profileMissing: boolean;
  score?: QualityScoreResponse;
  findings: FindingResponse[];
}) {
  const versionFindings = profile
    ? findings.filter((f) => f.profile_id === profile.profile_id)
    : findings;

  return (
    <Card>
      <CardHeader className="py-3.5">
        <div className="flex items-center gap-2">
          <Badge variant="neutral">{role}</Badge>
          <CardTitle className="font-mono">v{version.version_number}</CardTitle>
          <FormatBadge format={version.format} />
        </div>
        <a
          href={datasetsApi.downloadUrl(datasetId, version.id)}
          download
          className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--accent-primary)] hover:underline"
        >
          <Download className="h-3.5 w-3.5" strokeWidth={1.5} />
          <span>Download</span>
        </a>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-3 gap-3 rounded-[var(--radius-control)] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 text-[12px]">
          <div>
            <div className="text-[11px] text-[var(--text-muted)]">Rows</div>
            <div className="font-mono text-[15px] font-medium tabular-nums">
              {formatNumber(version.row_count)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[var(--text-muted)]">Columns</div>
            <div className="font-mono text-[15px] font-medium tabular-nums">
              {formatNumber(version.column_count)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[var(--text-muted)]">Size</div>
            <div className="font-mono text-[15px] font-medium tabular-nums">
              {formatBytes(version.size_bytes)}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between rounded-[var(--radius-control)] border border-[var(--border-hairline)] p-3">
          {score ? (
            <div className="flex items-center gap-3">
              <GradeBadge grade={score.grade} size="md" />
              <div>
                <div className="text-[11px] text-[var(--text-muted)]">Quality score</div>
                <div className="font-mono text-[18px] font-medium tabular-nums">
                  {score.score.toFixed(2)} / 100
                </div>
              </div>
            </div>
          ) : (
            <div>
              <div className="text-[11px] text-[var(--text-muted)]">Quality score</div>
              <div className="text-[13px] text-[var(--text-secondary)]">
                {profileMissing
                  ? "Not profiled yet"
                  : versionFindings.length === 0
                    ? "No findings to penalize"
                    : "Not scored yet"}
              </div>
            </div>
          )}

          <div className="text-right">
            <div className="text-[11px] text-[var(--text-muted)]">Findings</div>
            <div className="font-mono text-[16px] font-medium tabular-nums">
              {profileMissing ? "-" : formatNumber(versionFindings.length)}
            </div>
          </div>
        </div>

        <div className="text-[12px] text-[var(--text-muted)]">
          {profile
            ? `Profiled ${formatNumber(profile.sample_size)} rows (${profile.sampled})`
            : "Run analysis on this version to compute profile metrics, findings, and score."}
        </div>
      </CardContent>
    </Card>
  );
}

function SideBySideSchema({
  baseVersion,
  targetVersion,
}: {
  baseVersion: DatasetVersionResponse;
  targetVersion: DatasetVersionResponse;
}) {
  const rows = useMemo(() => {
    const baseMap = new Map(baseVersion.columns.map((c) => [c.name, c]));
    const targetMap = new Map(targetVersion.columns.map((c) => [c.name, c]));
    const seen = new Set<string>();
    const ordered: string[] = [];
    for (const c of baseVersion.columns) {
      if (!seen.has(c.name)) {
        seen.add(c.name);
        ordered.push(c.name);
      }
    }
    for (const c of targetVersion.columns) {
      if (!seen.has(c.name)) {
        seen.add(c.name);
        ordered.push(c.name);
      }
    }
    return ordered.map((name) => {
      const b = baseMap.get(name) ?? null;
      const t = targetMap.get(name) ?? null;
      let status: "Unchanged" | "Added" | "Removed" | "Type changed" = "Unchanged";
      if (!b && t) status = "Added";
      else if (b && !t) status = "Removed";
      else if (
        b &&
        t &&
        (b.physical_type !== t.physical_type || b.logical_type !== t.logical_type)
      ) {
        status = "Type changed";
      }
      return { name, b, t, status };
    });
  }, [baseVersion.columns, targetVersion.columns]);

  return (
    <Card className="overflow-hidden">
      <CardHeader className="py-3.5">
        <CardTitle>
          Schema side-by-side · v{baseVersion.version_number} vs v
          {targetVersion.version_number}
        </CardTitle>
        <span className="font-mono text-[12px] text-[var(--text-muted)] tabular-nums">
          {rows.filter((r) => r.status !== "Unchanged").length} changed
        </span>
      </CardHeader>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Column</TableHead>
            <TableHead>v{baseVersion.version_number} type</TableHead>
            <TableHead>v{targetVersion.version_number} type</TableHead>
            <TableHead>Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map(({ name, b, t, status }) => (
            <TableRow key={name}>
              <TableCell className="font-mono text-[12px] font-medium">
                {name}
              </TableCell>
              <TableCell className="font-mono text-[12px] text-[var(--text-secondary)]">
                {b ? `${b.physical_type} (${b.logical_type})` : "-"}
              </TableCell>
              <TableCell className="font-mono text-[12px] text-[var(--text-secondary)]">
                {t ? `${t.physical_type} (${t.logical_type})` : "-"}
              </TableCell>
              <TableCell>
                <Badge
                  variant={
                    status === "Added"
                      ? "success"
                      : status === "Removed"
                        ? "critical"
                        : status === "Type changed"
                          ? "warning"
                          : "neutral"
                  }
                >
                  {status}
                </Badge>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Card>
  );
}

function RowsPreviewCard({
  title,
  datasetId,
  version,
  data,
  otherRows,
  isLoading,
  error,
  pageOffset,
  sortBy,
  sortDir,
  onToggleSort,
}: {
  title: string;
  datasetId: string;
  version: DatasetVersionResponse;
  data?: DatasetRowsPreviewResponse;
  otherRows?: Record<string, unknown>[];
  isLoading: boolean;
  error: unknown;
  pageOffset: number;
  sortBy: string;
  sortDir: "asc" | "desc";
  onToggleSort: (col: string) => void;
}) {
  return (
    <Card className="overflow-hidden">
      <CardHeader className="py-3">
        <div className="flex items-center gap-2">
          <CardTitle>{title}</CardTitle>
          <span className="font-mono text-[12px] text-[var(--text-muted)] tabular-nums">
            {formatNumber(version.row_count)} rows · {version.column_count} cols
          </span>
        </div>
        <a
          href={datasetsApi.downloadUrl(datasetId, version.id)}
          download
          className="inline-flex items-center gap-1 text-[12px] font-medium text-[var(--accent-primary)] hover:underline"
        >
          <Download className="h-3.5 w-3.5" strokeWidth={1.5} />
          <span>Download v{version.version_number}</span>
        </a>
      </CardHeader>
      {isLoading ? (
        <div className="p-6 text-[13px] text-[var(--text-muted)]">Loading rows...</div>
      ) : error ? (
        <div className="p-4">
          <ErrorBanner error={error} title="Failed to load rows" />
        </div>
      ) : !data || data.rows.length === 0 ? (
        <div className="p-6 text-[13px] text-[var(--text-muted)]">
          No rows on this page.
        </div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10 text-right font-mono">#</TableHead>
              {data.columns.map((col) => {
                const isSorted = sortBy === col;
                return (
                  <TableHead key={col} className="whitespace-nowrap font-mono">
                    <button
                      type="button"
                      onClick={() => onToggleSort(col)}
                      className={cn(
                        "inline-flex items-center gap-1 hover:text-[var(--text-primary)] cursor-pointer",
                        isSorted && "font-semibold text-[var(--accent-primary)]",
                      )}
                      title={`Order both tables by ${col}`}
                    >
                      <span>{col}</span>
                      {isSorted ? (
                        sortDir === "asc" ? (
                          <ArrowUp className="h-3 w-3" />
                        ) : (
                          <ArrowDown className="h-3 w-3" />
                        )
                      ) : (
                        <ArrowUpDown className="h-3 w-3 opacity-35" />
                      )}
                    </button>
                  </TableHead>
                );
              })}
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.rows.map((row, idx) => {
              const peerRow = otherRows?.[idx];
              return (
                <TableRow key={pageOffset + idx + 1}>
                  <TableCell className="text-right font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                    {pageOffset + idx + 1}
                  </TableCell>
                  {data.columns.map((col) => {
                    const val = row[col];
                    const peerVal = peerRow ? peerRow[col] : undefined;
                    const differs =
                      peerRow !== undefined &&
                      col in peerRow &&
                      String(val ?? "__NULL__") !== String(peerVal ?? "__NULL__");
                    return (
                      <TableCell
                        key={col}
                        className={cn(
                          "max-w-[180px] truncate font-mono text-[12px]",
                          differs && "bg-[#fffbeb] font-medium text-[var(--text-primary)]",
                        )}
                        title={
                          differs
                            ? `Differs from peer row (${peerVal === null || peerVal === undefined ? "null" : String(peerVal)})`
                            : val === null || val === undefined
                              ? "null"
                              : String(val)
                        }
                      >
                        {val === null || val === undefined ? (
                          <span className="italic text-[var(--text-muted)]">null</span>
                        ) : (
                          String(val)
                        )}
                      </TableCell>
                    );
                  })}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </Card>
  );
}

export default function VersionsDriftTab({ datasetId }: { datasetId: string }) {
  const versionsQuery = useDatasetVersions(datasetId);
  const lineageQuery = useDatasetLineage(datasetId);
  const comparisonsQuery = useDatasetComparisons(datasetId);
  const mutations = useDatasetMutations(datasetId);
  const { createComparison } = mutations;

  const versions = versionsQuery.data?.items ?? [];
  const comparisons = comparisonsQuery.data?.items ?? [];
  const latestVersion = versions[0] ?? null;

  const [baseId, setBaseId] = useState("");
  const [targetId, setTargetId] = useState("");
  const [selectedComparisonId, setSelectedComparisonId] = useState<string | null>(
    null,
  );
  const [pane, setPane] = useState<ComparePane>("changes");
  const [rowsPage, setRowsPage] = useState(1);
  const [sortBy, setSortBy] = useState<string>("");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [sortInitializedFor, setSortInitializedFor] = useState<string>("");
  const [analyzingLatest, setAnalyzingLatest] = useState(false);
  const [analyzeError, setAnalyzeError] = useState<unknown>(null);

  useEffect(() => {
    if (versions.length >= 2 && !baseId && !targetId) {
      setTargetId(versions[0].id);
      setBaseId(versions[1].id);
    }
  }, [versions, baseId, targetId]);

  useEffect(() => {
    setRowsPage(1);
  }, [baseId, targetId]);

  const baseVersion = versions.find((v) => v.id === baseId) ?? null;
  const targetVersion = versions.find((v) => v.id === targetId) ?? null;

  const baseProfileQuery = useDatasetProfile(datasetId, baseId, false);
  const targetProfileQuery = useDatasetProfile(datasetId, targetId, false);
  const baseScoreQuery = useDatasetScore(datasetId, baseId, false);
  const targetScoreQuery = useDatasetScore(datasetId, targetId, false);
  const baseFindingsQuery = useDatasetFindings(
    datasetId,
    1,
    baseId || undefined,
    baseProfileQuery.data?.profile_id,
    Boolean(baseId && baseProfileQuery.data?.profile_id),
  );
  const targetFindingsQuery = useDatasetFindings(
    datasetId,
    1,
    targetId || undefined,
    targetProfileQuery.data?.profile_id,
    Boolean(targetId && targetProfileQuery.data?.profile_id),
  );

  const activeSortBy = sortBy && sortBy !== "__file_order__" ? sortBy : undefined;

  const baseRowsQuery = useVersionRows(
    datasetId,
    baseId,
    rowsPage,
    25,
    pane === "rows" && Boolean(baseId),
    activeSortBy,
    sortDir,
  );
  const targetRowsQuery = useVersionRows(
    datasetId,
    targetId,
    rowsPage,
    25,
    pane === "rows" && Boolean(targetId),
    activeSortBy,
    sortDir,
  );

  const sharedRowColumns = useMemo(() => {
    const baseCols =
      baseRowsQuery.data?.columns ??
      baseProfileQuery.data?.columns.map((c) => c.name) ??
      [];
    const targetCols = new Set(
      targetRowsQuery.data?.columns ??
        targetProfileQuery.data?.columns.map((c) => c.name) ??
        [],
    );
    if (targetCols.size === 0) return baseCols;
    return baseCols.filter((c) => targetCols.has(c));
  }, [
    baseRowsQuery.data?.columns,
    targetRowsQuery.data?.columns,
    baseProfileQuery.data?.columns,
    targetProfileQuery.data?.columns,
  ]);

  // Default to deterministic shared-column ordering so side-by-side rows align immediately.
  useEffect(() => {
    const pairKey = `${baseId}:${targetId}`;
    if (!baseId || !targetId || sortInitializedFor === pairKey) return;
    if (sharedRowColumns.length > 0) {
      const idCol =
        sharedRowColumns.find((c) => /(^id$|_id$|uuid|code|key)/i.test(c)) ??
        sharedRowColumns[0];
      setSortBy(idCol);
      setSortDir("asc");
      setSortInitializedFor(pairKey);
    }
  }, [baseId, targetId, sharedRowColumns, sortInitializedFor]);

  const handleToggleSort = (col: string) => {
    setSortInitializedFor(`${baseId}:${targetId}`);
    if (sortBy === col) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortBy(col);
      setSortDir("asc");
    }
    setRowsPage(1);
  };

  const activeComparison =
    comparisons.find(
      (c) =>
        c.comparison_id === selectedComparisonId ||
        (c.base_version_id === baseId && c.target_version_id === targetId),
    ) ??
    comparisons[0] ??
    null;

  const canCompare =
    Boolean(baseId) && Boolean(targetId) && baseId !== targetId;

  const handleCompare = () => {
    if (!canCompare) return;
    createComparison.mutate(
      { base_version_id: baseId, target_version_id: targetId },
      {
        onSuccess: (created) => {
          setSelectedComparisonId(created.comparison_id);
        },
      },
    );
  };

  const handleAnalyzeLatestAndCompare = async () => {
    if (!latestVersion || !canCompare) return;
    setAnalyzeError(null);
    setAnalyzingLatest(true);
    try {
      await mutations.runProfile.mutateAsync();
      const det = await mutations.runDetections.mutateAsync();
      if (det.finding_count > 0) {
        await mutations.runScore.mutateAsync();
      }
      const created = await createComparison.mutateAsync({
        base_version_id: baseId,
        target_version_id: targetId,
      });
      setSelectedComparisonId(created.comparison_id);
    } catch (err) {
      setAnalyzeError(err);
    } finally {
      setAnalyzingLatest(false);
    }
  };

  const latestMissingAnalysis =
    latestVersion &&
    (targetId === latestVersion.id || baseId === latestVersion.id) &&
    ((targetId === latestVersion.id &&
      (isNotReadyConflict(targetProfileQuery.error) ||
        isNotReadyConflict(targetScoreQuery.error))) ||
      (baseId === latestVersion.id &&
        (isNotReadyConflict(baseProfileQuery.error) ||
          isNotReadyConflict(baseScoreQuery.error))));

  const maxRowPages = Math.max(
    baseRowsQuery.data?.pagination.total_pages ?? 0,
    targetRowsQuery.data?.pagination.total_pages ?? 0,
  );

  return (
    <div className="space-y-5">
      {/* Version History & Lineage */}
      <Card className="overflow-hidden">
        <CardHeader className="py-3.5">
          <div className="flex items-center gap-2">
            <GitCommitHorizontal className="h-4 w-4 text-[var(--text-muted)]" />
            <CardTitle>Versions & lineage</CardTitle>
          </div>
          <span className="font-mono text-[12px] text-[var(--text-muted)] tabular-nums">
            {versions.length} versions · {lineageQuery.data?.edges.length ?? 0} edges
          </span>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Version</TableHead>
              <TableHead>Format</TableHead>
              <TableHead>Filename</TableHead>
              <TableHead className="text-right">Rows</TableHead>
              <TableHead className="text-right">Cols</TableHead>
              <TableHead className="text-right">Size</TableHead>
              <TableHead>SHA-256</TableHead>
              <TableHead>Created</TableHead>
              <TableHead className="text-right">File</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {versions.map((v) => (
              <TableRow key={v.id}>
                <TableCell className="font-mono text-[12px] font-medium">
                  v{v.version_number}
                  {v.id === latestVersion?.id ? " (latest)" : ""}
                </TableCell>
                <TableCell>
                  <FormatBadge format={v.format} />
                </TableCell>
                <TableCell className="text-[13px] text-[var(--text-secondary)]">
                  {v.original_filename}
                </TableCell>
                <TableCell className="text-right font-mono text-[12px] tabular-nums">
                  {formatNumber(v.row_count)}
                </TableCell>
                <TableCell className="text-right font-mono text-[12px] tabular-nums">
                  {formatNumber(v.column_count)}
                </TableCell>
                <TableCell className="text-right font-mono text-[12px] tabular-nums">
                  {formatBytes(v.size_bytes)}
                </TableCell>
                <TableCell className="font-mono text-[12px] text-[var(--text-muted)]">
                  {shortHash(v.content_sha256)}
                </TableCell>
                <TableCell className="text-[12px] text-[var(--text-secondary)]">
                  {formatTimestamp(v.created_at)}
                </TableCell>
                <TableCell className="text-right">
                  <a
                    href={datasetsApi.downloadUrl(datasetId, v.id)}
                    download
                    className="inline-flex items-center gap-1 rounded-[var(--radius-tag)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-raised)]"
                  >
                    <Download className="h-3 w-3" strokeWidth={1.5} />
                    <span>Download</span>
                  </a>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>

      {/* Version Drift Comparator */}
      <Card>
        <CardHeader className="py-3.5">
          <CardTitle>Compare versions</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {versions.length < 2 ? (
            <p className="text-[13px] text-[var(--text-muted)]">
              Upload or create another version to compare schema, results, and rows side-by-side.
            </p>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <div className="w-48">
                <Select value={baseId} onValueChange={setBaseId}>
                  <SelectTrigger aria-label="Base version">
                    <SelectValue placeholder="Base version" />
                  </SelectTrigger>
                  <SelectContent>
                    {versions.map((v) => (
                      <SelectItem key={v.id} value={v.id}>
                        Base: v{v.version_number}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <span className="text-[12px] text-[var(--text-muted)]">vs</span>

              <div className="w-48">
                <Select value={targetId} onValueChange={setTargetId}>
                  <SelectTrigger aria-label="Target version">
                    <SelectValue placeholder="Target version" />
                  </SelectTrigger>
                  <SelectContent>
                    {versions.map((v) => (
                      <SelectItem key={v.id} value={v.id}>
                        Target: v{v.version_number}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <Button
                onClick={handleCompare}
                disabled={!canCompare || createComparison.isPending}
              >
                <GitCompare className="h-3.5 w-3.5" strokeWidth={1.5} />
                <span>
                  {createComparison.isPending ? "Comparing..." : "Run comparison"}
                </span>
              </Button>

              {latestMissingAnalysis && canCompare && (
                <Button
                  variant="secondary"
                  onClick={() => void handleAnalyzeLatestAndCompare()}
                  disabled={analyzingLatest}
                >
                  <Play className="h-3.5 w-3.5" strokeWidth={1.5} />
                  <span>
                    {analyzingLatest
                      ? "Analyzing..."
                      : `Analyze v${latestVersion.version_number} & compare`}
                  </span>
                </Button>
              )}
            </div>
          )}

          {createComparison.isError && (
            <ErrorBanner error={createComparison.error} title="Comparison failed" />
          )}
          {Boolean(analyzeError) && (
            <ErrorBanner error={analyzeError} title="Analysis failed" />
          )}
        </CardContent>
      </Card>

      {baseVersion && targetVersion && baseVersion.id !== targetVersion.id && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              role="group"
              aria-label="Version comparison view"
              className="inline-flex rounded-[var(--radius-control)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-0.5"
            >
              {(
                [
                  ["changes", "Changes & Diff"],
                  ["rows", "Datasets side-by-side"],
                  ["results", "Results side-by-side"],
                  ["schema", "Schema side-by-side"],
                  ["drift", "Distribution drift"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setPane(id)}
                  className={cn(
                    "rounded-[6px] px-3 py-1.5 text-[12px] font-medium transition-colors cursor-pointer",
                    pane === id
                      ? "bg-[var(--accent-subtle)] text-[var(--accent-primary)]"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {pane === "changes" && (
            <VersionDiffPane
              datasetId={datasetId}
              baseVersion={baseVersion}
              targetVersion={targetVersion}
            />
          )}

          {pane === "results" && (
            <div className="space-y-4">
              {activeComparison && (
                <Card className="p-5">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <div className="text-[12px] text-[var(--text-muted)]">
                        Score comparison ({activeComparison.formula_version})
                      </div>
                      <div className="mt-1 flex items-baseline gap-3 font-mono text-[22px] font-medium tabular-nums">
                        <span>
                          {activeComparison.score_drift.base_score?.toFixed(2) ?? "-"} (
                          {activeComparison.score_drift.base_grade ?? "-"})
                        </span>
                        <span className="text-[var(--text-muted)]">→</span>
                        <span>
                          {activeComparison.score_drift.target_score?.toFixed(2) ?? "-"} (
                          {activeComparison.score_drift.target_grade ?? "-"})
                        </span>
                      </div>
                      {(activeComparison.score_drift.base_score === null ||
                        activeComparison.score_drift.target_score === null) && (
                        <p className="mt-1.5 text-[12px] text-[var(--text-secondary)]">
                          One side shows - because that version has not been scored yet (or had 0 findings).
                        </p>
                      )}
                    </div>

                    {activeComparison.score_drift.delta !== null && (
                      <Badge
                        variant={
                          activeComparison.score_drift.delta >= 0
                            ? "success"
                            : "critical"
                        }
                      >
                        {activeComparison.score_drift.delta >= 0 ? "+" : ""}
                        {activeComparison.score_drift.delta.toFixed(2)} pts
                      </Badge>
                    )}
                  </div>
                </Card>
              )}

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <VersionResultCard
                  role="Base"
                  datasetId={datasetId}
                  version={baseVersion}
                  profile={baseProfileQuery.data}
                  profileMissing={isNotReadyConflict(baseProfileQuery.error)}
                  score={baseScoreQuery.data}
                  findings={baseFindingsQuery.data?.items ?? []}
                />
                <VersionResultCard
                  role="Target"
                  datasetId={datasetId}
                  version={targetVersion}
                  profile={targetProfileQuery.data}
                  profileMissing={isNotReadyConflict(targetProfileQuery.error)}
                  score={targetScoreQuery.data}
                  findings={targetFindingsQuery.data?.items ?? []}
                />
              </div>
            </div>
          )}

          {pane === "schema" && (
            <SideBySideSchema
              baseVersion={baseVersion}
              targetVersion={targetVersion}
            />
          )}

          {pane === "rows" && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-2.5">
                <div className="text-[12px] text-[var(--text-secondary)]">
                  Synchronized ordering across Base and Target tables (amber cells differ by row position).
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-[12px] text-[var(--text-muted)]">Order by</span>
                  <Select
                    value={sortBy || "__file_order__"}
                    onValueChange={(val) => {
                      setSortInitializedFor(`${baseId}:${targetId}`);
                      setSortBy(val === "__file_order__" ? "" : val);
                      setRowsPage(1);
                    }}
                  >
                    <SelectTrigger className="h-8 w-44 text-[12px] font-mono">
                      <SelectValue placeholder="File order" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__file_order__">File order (raw)</SelectItem>
                      {sharedRowColumns.map((col) => (
                        <SelectItem key={col} value={col} className="font-mono text-[12px]">
                          {col}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!activeSortBy}
                    onClick={() => setSortDir((d) => (d === "asc" ? "desc" : "asc"))}
                  >
                    {sortDir === "asc" ? (
                      <>
                        <ArrowUp className="h-3.5 w-3.5" />
                        <span>Asc</span>
                      </>
                    ) : (
                      <>
                        <ArrowDown className="h-3.5 w-3.5" />
                        <span>Desc</span>
                      </>
                    )}
                  </Button>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                <RowsPreviewCard
                  title={`Base · v${baseVersion.version_number}`}
                  datasetId={datasetId}
                  version={baseVersion}
                  data={baseRowsQuery.data}
                  otherRows={targetRowsQuery.data?.rows}
                  isLoading={baseRowsQuery.isLoading}
                  error={baseRowsQuery.error}
                  pageOffset={(rowsPage - 1) * 25}
                  sortBy={sortBy}
                  sortDir={sortDir}
                  onToggleSort={handleToggleSort}
                />
                <RowsPreviewCard
                  title={`Target · v${targetVersion.version_number}`}
                  datasetId={datasetId}
                  version={targetVersion}
                  data={targetRowsQuery.data}
                  otherRows={baseRowsQuery.data?.rows}
                  isLoading={targetRowsQuery.isLoading}
                  error={targetRowsQuery.error}
                  pageOffset={(rowsPage - 1) * 25}
                  sortBy={sortBy}
                  sortDir={sortDir}
                  onToggleSort={handleToggleSort}
                />
              </div>

              {maxRowPages > 1 && (
                <div className="flex items-center justify-between rounded-[var(--radius-card)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-3 text-[12px] text-[var(--text-secondary)]">
                  <span className="tabular-nums">
                    Page {rowsPage} of {maxRowPages}
                  </span>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={rowsPage <= 1}
                      onClick={() => setRowsPage((p) => Math.max(1, p - 1))}
                    >
                      Previous
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={rowsPage >= maxRowPages}
                      onClick={() => setRowsPage((p) => p + 1)}
                    >
                      Next
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}

          {pane === "drift" && (
            !activeComparison ? (
              <Card className="p-6 text-[13px] text-[var(--text-muted)]">
                Click Run comparison above to compute numeric and categorical drift metrics.
              </Card>
            ) : (
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                <Card className="overflow-hidden">
                  <CardHeader className="py-3.5">
                    <CardTitle>Numeric distribution drift</CardTitle>
                  </CardHeader>
                  {activeComparison.distribution_drift.numeric.length === 0 ? (
                    <div className="p-6 text-[13px] text-[var(--text-muted)]">
                      No numeric drift entries. Make sure both versions have been profiled.
                    </div>
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Column</TableHead>
                          <TableHead>Metric</TableHead>
                          <TableHead className="text-right">Base → Target</TableHead>
                          <TableHead className="text-right">Rel. change</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {activeComparison.distribution_drift.numeric.map((nd, i) => (
                          <TableRow key={`${nd.column}-${nd.metric}-${i}`}>
                            <TableCell className="font-mono text-[12px]">
                              {nd.column}
                            </TableCell>
                            <TableCell className="font-mono text-[12px] text-[var(--text-muted)]">
                              {nd.metric}
                            </TableCell>
                            <TableCell className="text-right font-mono text-[12px] tabular-nums">
                              {formatNumber(nd.base_value, 2)} →{" "}
                              {formatNumber(nd.target_value, 2)}
                            </TableCell>
                            <TableCell
                              className={cn(
                                "text-right font-mono text-[12px] tabular-nums",
                                nd.relative_change !== null &&
                                  Math.abs(nd.relative_change) >= 0.2
                                  ? "text-[var(--status-warning)] font-medium"
                                  : "text-[var(--text-secondary)]",
                              )}
                            >
                              {nd.relative_change !== null
                                ? formatPercent(nd.relative_change)
                                : "-"}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  )}
                </Card>

                <Card className="overflow-hidden">
                  <CardHeader className="py-3.5">
                    <CardTitle>Categorical drift (PSI)</CardTitle>
                  </CardHeader>
                  {activeComparison.distribution_drift.categorical.length === 0 ? (
                    <div className="p-6 text-[13px] text-[var(--text-muted)]">
                      No categorical PSI entries. Make sure both versions have been profiled.
                    </div>
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Column</TableHead>
                          <TableHead className="text-right">PSI</TableHead>
                          <TableHead>Band</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {activeComparison.distribution_drift.categorical.map((cd) => {
                          const band = psiSeverity(cd.psi);
                          return (
                            <TableRow key={cd.column}>
                              <TableCell className="font-mono text-[12px]">
                                <div>{cd.column}</div>
                                {(cd.base_top_values.length > 0 ||
                                  cd.target_top_values.length > 0) && (
                                  <div className="mt-1 flex flex-wrap gap-1 text-[10px] text-[var(--text-muted)]">
                                    <span>
                                      Base:{" "}
                                      {cd.base_top_values
                                        .slice(0, 3)
                                        .map((v) => `${v.value} (${v.count ?? "-"})`)
                                        .join(", ")}
                                    </span>
                                    <span>·</span>
                                    <span>
                                      Target:{" "}
                                      {cd.target_top_values
                                        .slice(0, 3)
                                        .map((v) => `${v.value} (${v.count ?? "-"})`)
                                        .join(", ")}
                                    </span>
                                  </div>
                                )}
                              </TableCell>
                              <TableCell className="text-right font-mono text-[12px] tabular-nums font-medium">
                                {cd.psi.toFixed(3)}
                              </TableCell>
                              <TableCell>
                                <Badge variant={band.variant}>{band.label}</Badge>
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  )}
                </Card>
              </div>
            )
          )}
        </div>
      )}
    </div>
  );
}

import { useEffect, useState } from "react";
import { ArrowRight, Columns3, GitCompare, KeyRound, Rows3 } from "lucide-react";
import { useVersionDiff } from "@/api/hooks";
import type {
  DatasetVersionResponse,
  DiffStatusFilter,
  RowDiffItemResponse,
} from "@/api/types";
import { ErrorBanner } from "@/components/common/ErrorBanner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn, formatNumber } from "@/lib/utils";

function formatCellValue(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

const STATUS_BADGE: Record<
  RowDiffItemResponse["status"],
  { label: string; variant: "success" | "critical" | "warning" | "neutral" }
> = {
  added: { label: "Added", variant: "success" },
  removed: { label: "Removed", variant: "critical" },
  modified: { label: "Modified", variant: "warning" },
  unchanged: { label: "Unchanged", variant: "neutral" },
};

export default function VersionDiffPane({
  datasetId,
  baseVersion,
  targetVersion,
}: {
  datasetId: string;
  baseVersion: DatasetVersionResponse;
  targetVersion: DatasetVersionResponse;
}) {
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [keyModeInitializedFor, setKeyModeInitializedFor] = useState<string>("");
  const [statusFilter, setStatusFilter] = useState<DiffStatusFilter>("changed");
  const [page, setPage] = useState(1);

  const pairKey = `${baseVersion.id}:${targetVersion.id}`;

  const diffQuery = useVersionDiff(
    datasetId,
    baseVersion.id,
    targetVersion.id,
    selectedKeys,
    statusFilter,
    page,
    25,
    true,
  );

  // Auto-select suggested identifier key once per version pair when available.
  useEffect(() => {
    if (!diffQuery.data) return;
    if (keyModeInitializedFor === pairKey) return;
    setKeyModeInitializedFor(pairKey);
    if (
      selectedKeys.length === 0 &&
      diffQuery.data.suggested_key_columns.length > 0
    ) {
      setSelectedKeys([diffQuery.data.suggested_key_columns[0]]);
    }
  }, [diffQuery.data, keyModeInitializedFor, pairKey, selectedKeys.length]);

  useEffect(() => {
    setPage(1);
  }, [baseVersion.id, targetVersion.id, statusFilter, selectedKeys]);

  if (diffQuery.isLoading && !diffQuery.data) {
    return (
      <Card className="p-6 text-[13px] text-[var(--text-muted)]">
        Computing row-, cell-, and column-level changes between v
        {baseVersion.version_number} and v{targetVersion.version_number}...
      </Card>
    );
  }

  if (diffQuery.isError) {
    return (
      <ErrorBanner
        error={diffQuery.error}
        title="Could not compute version diff"
      />
    );
  }

  const diff = diffQuery.data;
  if (!diff) return null;

  const displayColumns = Array.from(
    new Set([...diff.shared_columns, ...diff.target_columns, ...diff.base_columns]),
  ).slice(0, 14);
  const changedColumnItems = diff.column_changes.filter(
    (c) =>
      c.change_type !== "shared" ||
      c.modified_cells_count > 0 ||
      c.nulls_delta !== 0 ||
      c.distinct_base !== c.distinct_target,
  );
  const maxModifiedCells = Math.max(
    1,
    ...changedColumnItems.map((c) => c.modified_cells_count),
  );
  const totalPages = diff.pagination.total_pages || 1;

  const toggleKeyColumn = (col: string) => {
    setKeyModeInitializedFor(pairKey);
    setSelectedKeys((prev) =>
      prev.includes(col) ? prev.filter((item) => item !== col) : [...prev, col].slice(0, 3),
    );
  };

  return (
    <div className="space-y-4">
      {diff.summary.sampled && (
        <div className="rounded-[var(--radius-control)] border border-[#fde68a] bg-[var(--status-warning-bg)] px-4 py-2 text-[12px] text-[var(--text-primary)]">
          Showing bounded diff across the first{" "}
          <span className="font-mono font-medium">
            {formatNumber(diff.summary.sample_limit)}
          </span>{" "}
          rows for responsiveness.
        </div>
      )}

      {/* Top delta strip */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Card className="p-3.5">
          <div className="text-[11px] font-medium text-[var(--text-muted)]">
            Row delta
          </div>
          <div className="mt-1 flex items-baseline gap-2 font-mono text-[18px] font-semibold tabular-nums">
            <span>{formatNumber(diff.summary.target_rows)}</span>
            <span
              className={cn(
                "text-[12px]",
                diff.summary.row_delta > 0
                  ? "text-[var(--status-success)]"
                  : diff.summary.row_delta < 0
                    ? "text-[var(--status-critical)]"
                    : "text-[var(--text-muted)]",
              )}
            >
              {diff.summary.row_delta > 0 ? "+" : ""}
              {formatNumber(diff.summary.row_delta)}
            </span>
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--text-muted)] font-mono tabular-nums">
            from {formatNumber(diff.summary.base_rows)}
          </div>
        </Card>

        <Card className="p-3.5">
          <div className="text-[11px] font-medium text-[var(--text-muted)]">
            Modified rows
          </div>
          <div className="mt-1 font-mono text-[18px] font-semibold text-[var(--status-warning)] tabular-nums">
            {formatNumber(diff.summary.modified_rows)}
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--text-muted)] font-mono tabular-nums">
            {formatNumber(diff.summary.changed_cells)} cell edit(s)
          </div>
        </Card>

        <Card className="p-3.5">
          <div className="text-[11px] font-medium text-[var(--text-muted)]">
            Added rows
          </div>
          <div className="mt-1 font-mono text-[18px] font-semibold text-[var(--status-success)] tabular-nums">
            +{formatNumber(diff.summary.added_rows)}
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
            new in v{targetVersion.version_number}
          </div>
        </Card>

        <Card className="p-3.5">
          <div className="text-[11px] font-medium text-[var(--text-muted)]">
            Removed rows
          </div>
          <div className="mt-1 font-mono text-[18px] font-semibold text-[var(--status-critical)] tabular-nums">
            -{formatNumber(diff.summary.removed_rows)}
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
            dropped from v{baseVersion.version_number}
          </div>
        </Card>

        <Card className="p-3.5">
          <div className="text-[11px] font-medium text-[var(--text-muted)]">
            Unchanged rows
          </div>
          <div className="mt-1 font-mono text-[18px] font-semibold text-[var(--text-primary)] tabular-nums">
            {formatNumber(diff.summary.unchanged_rows)}
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
            identical values
          </div>
        </Card>

        <Card className="p-3.5">
          <div className="text-[11px] font-medium text-[var(--text-muted)]">
            Findings delta
          </div>
          <div className="mt-1 flex items-center gap-2 font-mono text-[15px] font-semibold tabular-nums">
            <span className="text-[var(--status-success)]">
              {`-${diff.findings_delta.resolved_count} fixed`}
            </span>
            <span className="text-[var(--text-muted)]">/</span>
            <span className="text-[var(--status-critical)]">
              {`+${diff.findings_delta.introduced_count} new`}
            </span>
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--text-muted)] font-mono">
            {diff.findings_delta.persisting_count} persisting
          </div>
        </Card>
      </div>

      {/* Controls: key alignment + status filter */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-secondary)]">
              <KeyRound className="h-3.5 w-3.5" strokeWidth={1.6} />
              Match rows by:
            </span>
            <button
              type="button"
              onClick={() => {
                setKeyModeInitializedFor(pairKey);
                setSelectedKeys([]);
              }}
              className={cn(
                "rounded-[6px] border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer",
                selectedKeys.length === 0
                  ? "border-[#93c5fd] bg-[var(--accent-subtle)] text-[var(--accent-primary)]"
                  : "border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]",
              )}
            >
              Row sequence (no key)
            </button>
            {diff.shared_columns.slice(0, 8).map((col) => {
              const active = selectedKeys.includes(col);
              const suggested = diff.suggested_key_columns.includes(col);
              return (
                <button
                  key={col}
                  type="button"
                  onClick={() => toggleKeyColumn(col)}
                  className={cn(
                    "rounded-[6px] border px-2.5 py-1 font-mono text-[11px] transition-colors cursor-pointer",
                    active
                      ? "border-[#93c5fd] bg-[var(--accent-subtle)] text-[var(--accent-primary)] font-medium"
                      : "border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]",
                  )}
                  title={suggested ? "Suggested unique key column" : undefined}
                >
                  {col}
                  {suggested && !active ? " *" : ""}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ["changed", "Changed"],
                ["modified", "Modified"],
                ["added", "Added"],
                ["removed", "Removed"],
                ["all", "All rows"],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setStatusFilter(val)}
                className={cn(
                  "rounded-[6px] px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer",
                  statusFilter === val
                    ? "bg-[var(--accent-subtle)] text-[var(--accent-primary)]"
                    : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </Card>

      {/* Column impact + value transitions */}
      {changedColumnItems.length > 0 && (
        <Card className="overflow-hidden">
          <CardHeader className="py-3">
            <div className="flex items-center gap-2">
              <Columns3 className="h-4 w-4 text-[var(--text-muted)]" />
              <CardTitle>Column change breakdown & value transitions</CardTitle>
            </div>
            <span className="text-[11px] font-mono text-[var(--text-muted)]">
              {changedColumnItems.length} column(s) affected
            </span>
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Column</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Nulls</TableHead>
                <TableHead className="text-right">Distinct</TableHead>
                <TableHead className="w-44">Cell edits</TableHead>
                <TableHead>Top value transitions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {changedColumnItems.map((col) => {
                const barWidth = Math.round(
                  (col.modified_cells_count / maxModifiedCells) * 100,
                );
                return (
                  <TableRow key={col.column}>
                    <TableCell className="font-mono text-[12px] font-medium">
                      {col.column}
                      {col.base_dtype &&
                        col.target_dtype &&
                        col.base_dtype !== col.target_dtype && (
                          <div className="text-[10px] font-normal text-[var(--status-warning)]">
                            {col.base_dtype} → {col.target_dtype}
                          </div>
                        )}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          col.change_type === "added"
                            ? "success"
                            : col.change_type === "removed"
                              ? "critical"
                              : col.modified_cells_count > 0
                                ? "warning"
                                : "neutral"
                        }
                      >
                        {col.change_type === "shared"
                          ? "Modified"
                          : col.change_type}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right font-mono text-[12px] tabular-nums">
                      <span>{formatNumber(col.nulls_base)}</span>
                      <span className="mx-1 text-[var(--text-muted)]">→</span>
                      <span>{formatNumber(col.nulls_target)}</span>
                      {col.nulls_delta !== 0 && (
                        <span
                          className={cn(
                            "ml-1.5 text-[11px]",
                            col.nulls_delta < 0
                              ? "text-[var(--status-success)]"
                              : "text-[var(--status-critical)]",
                          )}
                        >
                          ({col.nulls_delta > 0 ? "+" : ""}
                          {col.nulls_delta})
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-right font-mono text-[12px] tabular-nums">
                      {formatNumber(col.distinct_base)} →{" "}
                      {formatNumber(col.distinct_target)}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <div className="h-2 flex-1 overflow-hidden rounded-full bg-[var(--bg-hover)]">
                          <div
                            className="h-full rounded-full bg-[var(--accent-primary)] transition-all"
                            style={{ width: `${barWidth}%` }}
                          />
                        </div>
                        <span className="w-10 text-right font-mono text-[11px] tabular-nums">
                          {formatNumber(col.modified_cells_count)}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell>
                      {col.top_transitions.length === 0 ? (
                        <span className="text-[11px] text-[var(--text-muted)]">
                          -
                        </span>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {col.top_transitions.map((tr, idx) => (
                            <span
                              key={idx}
                              className="inline-flex items-center gap-1 rounded border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[11px]"
                            >
                              <span className="text-[var(--status-critical)] line-through">
                                {formatCellValue(tr.from_value)}
                              </span>
                              <ArrowRight className="h-2.5 w-2.5 text-[var(--text-muted)]" />
                              <span className="text-[var(--status-success)]">
                                {formatCellValue(tr.to_value)}
                              </span>
                              <span className="text-[10px] text-[var(--text-muted)]">
                                ×{tr.count}
                              </span>
                            </span>
                          ))}
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Card>
      )}

      {/* Row & Cell diff table */}
      <Card className="overflow-hidden">
        <CardHeader className="py-3">
          <div className="flex items-center gap-2">
            <Rows3 className="h-4 w-4 text-[var(--text-muted)]" />
            <CardTitle>
              Row-level changes ({diff.mode === "keyed" ? `keyed on ${diff.key_columns.join(", ")}` : "sequence aligned"})
            </CardTitle>
          </div>
          <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
            {formatNumber(diff.pagination.total_items)} row(s) matching filter
          </span>
        </CardHeader>

        {diff.rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-1.5 py-10 text-center">
            <GitCompare className="h-5 w-5 text-[var(--text-muted)]" />
            <div className="text-[13px] font-medium text-[var(--text-primary)]">
              No row changes for this filter
            </div>
            <p className="text-[12px] text-[var(--text-muted)]">
              Try switching to &ldquo;All rows&rdquo; or adjusting the key columns above.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-24">Change</TableHead>
                  <TableHead className="w-28 font-mono">Row #</TableHead>
                  {displayColumns.map((col) => (
                    <TableHead key={col} className="whitespace-nowrap font-mono">
                      {col}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {diff.rows.map((item, idx) => {
                  const badge = STATUS_BADGE[item.status];
                  const activeRow = item.target_row ?? item.base_row ?? {};
                  return (
                    <TableRow
                      key={`${item.status}-${item.base_row_index ?? "n"}-${item.target_row_index ?? "n"}-${idx}`}
                      className={cn(
                        item.status === "added" && "bg-[#f0fdf4]/70",
                        item.status === "removed" && "bg-[#fef2f2]/70",
                      )}
                    >
                      <TableCell>
                        <Badge variant={badge.variant}>{badge.label}</Badge>
                      </TableCell>
                      <TableCell className="whitespace-nowrap font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                        {item.base_row_index !== null ? item.base_row_index + 1 : "-"}
                        {" → "}
                        {item.target_row_index !== null ? item.target_row_index + 1 : "-"}
                      </TableCell>
                      {displayColumns.map((col) => {
                        const cellChange = item.cell_diffs[col];
                        if (cellChange) {
                          return (
                            <TableCell
                              key={col}
                              className="max-w-[220px] bg-[#fffbeb] font-mono text-[12px]"
                            >
                              <div className="flex flex-wrap items-center gap-1">
                                <span className="truncate text-[var(--status-critical)] line-through">
                                  {formatCellValue(cellChange.before)}
                                </span>
                                <ArrowRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                                <span className="truncate font-medium text-[var(--status-success)]">
                                  {formatCellValue(cellChange.after)}
                                </span>
                              </div>
                            </TableCell>
                          );
                        }
                        const val = activeRow[col];
                        return (
                          <TableCell
                            key={col}
                            className="max-w-[180px] truncate font-mono text-[12px]"
                            title={formatCellValue(val)}
                          >
                            {val === null || val === undefined ? (
                              <span className="italic text-[var(--text-muted)]">
                                null
                              </span>
                            ) : (
                              formatCellValue(val)
                            )}
                          </TableCell>
                        );
                      })}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}

        {totalPages > 1 && (
          <CardContent className="flex items-center justify-between border-t border-[var(--border-hairline)] py-3 text-[12px] text-[var(--text-secondary)]">
            <span className="tabular-nums">
              Page {page} of {totalPages}
            </span>
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                Previous
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => p + 1)}
              >
                Next
              </Button>
            </div>
          </CardContent>
        )}
      </Card>
    </div>
  );
}

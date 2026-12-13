import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight, Check, Database, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import { useDatasets, useDeleteDataset, useRenameDataset } from "@/api/hooks";
import { FormatBadge } from "@/components/common/DomainBadges";
import { EmptyState } from "@/components/common/EmptyState";
import { ErrorBanner } from "@/components/common/ErrorBanner";
import { UploadDatasetModal } from "@/components/datasets/UploadDatasetModal";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn, formatBytes, formatNumber, formatRelativeTime } from "@/lib/utils";

type FormatFilter = "all" | "csv" | "parquet";

export default function DatasetsCatalogPage() {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [formatFilter, setFormatFilter] = useState<FormatFilter>("all");
  const [uploadOpen, setUploadOpen] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  const { data, isLoading, isError, error, refetch } = useDatasets(page, 50);
  const deleteDataset = useDeleteDataset();
  const renameDataset = useRenameDataset();

  const items = useMemo(() => {
    const raw = data?.items ?? [];
    const q = search.trim().toLowerCase();
    return raw.filter((ds) => {
      if (formatFilter !== "all" && ds.current_version?.format !== formatFilter) {
        return false;
      }
      if (!q) return true;
      return (
        ds.name.toLowerCase().includes(q) ||
        (ds.description?.toLowerCase().includes(q) ?? false) ||
        (ds.current_version?.original_filename.toLowerCase().includes(q) ?? false)
      );
    });
  }, [data?.items, search, formatFilter]);

  const totalCount = data?.pagination.total_items ?? 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-[28px] font-medium tracking-[-0.015em] text-[var(--text-primary)] leading-[1.15]">
            Datasets
          </h1>
          <p className="mt-1.5 text-[14px] text-[var(--text-secondary)]">
            Upload CSV or Parquet datasets to profile columns, detect quality issues, and apply fixes.
          </p>
        </div>
        <Button onClick={() => setUploadOpen(true)}>
          <Plus className="h-4 w-4" strokeWidth={1.75} />
          <span>Upload dataset</span>
        </Button>
      </div>

      {/* Filter toolbar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative w-full sm:max-w-sm">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]"
            strokeWidth={1.5}
          />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search datasets"
            className="pl-9"
          />
        </div>

        <div className="flex items-center gap-2">
          <div
            role="group"
            aria-label="Filter by file format"
            className="inline-flex rounded-[var(--radius-control)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-0.5"
          >
            {(["all", "csv", "parquet"] as const).map((fmt) => (
              <button
                key={fmt}
                type="button"
                onClick={() => setFormatFilter(fmt)}
                className={cn(
                  "rounded-[6px] px-2.5 py-1 text-[12px] font-medium transition-colors cursor-pointer",
                  formatFilter === fmt
                    ? "bg-[var(--bg-raised)] text-[var(--text-primary)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
                )}
              >
                {fmt === "all" ? "All formats" : fmt.toUpperCase()}
              </button>
            ))}
          </div>
          <span className="font-mono text-[12px] text-[var(--text-muted)] tabular-nums">
            {totalCount} total
          </span>
        </div>
      </div>

      {isError && (
        <ErrorBanner
          error={error}
          title="Could not load datasets"
          onRetry={() => void refetch()}
        />
      )}

      {renameDataset.isError && (
        <ErrorBanner error={renameDataset.error} title="Could not rename dataset" />
      )}

      {deleteDataset.isError && (
        <ErrorBanner error={deleteDataset.error} title="Could not delete dataset" />
      )}

      {isLoading ? (
        <Card className="p-6">
          <div className="space-y-3">
            {[1, 2, 3, 4].map((row) => (
              <div
                key={row}
                className="h-10 rounded-[var(--radius-control)] bg-[var(--bg-raised)]"
              />
            ))}
          </div>
        </Card>
      ) : items.length === 0 ? (
        <EmptyState
          icon={Database}
          illustration={totalCount === 0 ? "drafting-tray" : undefined}
          title={
            totalCount === 0
              ? "No datasets yet"
              : "No matching datasets"
          }
          description={
            totalCount === 0
              ? "Upload a CSV or Parquet file to get started."
              : "Try another search term or format filter."
          }
          actionLabel={totalCount === 0 ? "Upload dataset" : "Clear filters"}
          onAction={
            totalCount === 0
              ? () => setUploadOpen(true)
              : () => {
                  setSearch("");
                  setFormatFilter("all");
                }
          }
        />
      ) : (
        <Card className="overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Dataset</TableHead>
                <TableHead>Format</TableHead>
                <TableHead>Version</TableHead>
                <TableHead className="text-right">Rows</TableHead>
                <TableHead className="text-right">Columns</TableHead>
                <TableHead className="text-right">Size</TableHead>
                <TableHead>Updated</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((dataset) => {
                const v = dataset.current_version;
                return (
                  <TableRow key={dataset.id}>
                    <TableCell className="max-w-md">
                      {editingId === dataset.id ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            const trimmed = renameDraft.trim();
                            if (!trimmed || renameDataset.isPending) return;
                            void renameDataset
                              .mutateAsync({ datasetId: dataset.id, name: trimmed })
                              .then(() => setEditingId(null));
                          }}
                          className="flex items-center gap-1.5"
                        >
                          <Input
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Escape") {
                                setEditingId(null);
                                renameDataset.reset();
                              }
                            }}
                            aria-label={`New name for ${dataset.name}`}
                            maxLength={255}
                            autoFocus
                            disabled={renameDataset.isPending}
                            className="h-8 text-[13px]"
                          />
                          <Button
                            type="submit"
                            size="sm"
                            disabled={!renameDraft.trim() || renameDataset.isPending}
                            aria-label="Save dataset name"
                          >
                            <Check className="h-3.5 w-3.5" strokeWidth={1.75} />
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={renameDataset.isPending}
                            onClick={() => {
                              setEditingId(null);
                              renameDataset.reset();
                            }}
                            aria-label="Cancel rename"
                          >
                            <X className="h-3.5 w-3.5" strokeWidth={1.5} />
                          </Button>
                        </form>
                      ) : (
                        <Link
                          to={`/datasets/${dataset.id}`}
                          className="group block focus:outline-none"
                        >
                          <div className="font-medium text-[var(--text-primary)] group-hover:text-[var(--accent-primary)]">
                            {dataset.name}
                          </div>
                          <div className="truncate text-[12px] text-[var(--text-muted)]">
                            {dataset.description || v?.original_filename || dataset.id}
                          </div>
                        </Link>
                      )}
                    </TableCell>
                    <TableCell>{v ? <FormatBadge format={v.format} /> : "-"}</TableCell>
                    <TableCell className="font-mono text-[12px] text-[var(--text-secondary)] tabular-nums">
                      {v ? `v${v.version_number}` : "-"}
                    </TableCell>
                    <TableCell className="text-right font-mono text-[12px] tabular-nums">
                      {v ? formatNumber(v.row_count) : "-"}
                    </TableCell>
                    <TableCell className="text-right font-mono text-[12px] tabular-nums">
                      {v ? formatNumber(v.column_count) : "-"}
                    </TableCell>
                    <TableCell className="text-right font-mono text-[12px] tabular-nums text-[var(--text-secondary)]">
                      {v ? formatBytes(v.size_bytes) : "-"}
                    </TableCell>
                    <TableCell className="text-[12px] text-[var(--text-secondary)] whitespace-nowrap">
                      {formatRelativeTime(dataset.updated_at)}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        {confirmDeleteId === dataset.id ? (
                          <>
                            <Button
                              size="sm"
                              variant="destructive"
                              disabled={deleteDataset.isPending}
                              onClick={() => {
                                void deleteDataset
                                  .mutateAsync(dataset.id)
                                  .then(() => setConfirmDeleteId(null));
                              }}
                            >
                              {deleteDataset.isPending ? "Deleting..." : "Confirm"}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={deleteDataset.isPending}
                              onClick={() => setConfirmDeleteId(null)}
                            >
                              Cancel
                            </Button>
                          </>
                        ) : (
                          <>
                            <Link
                              to={`/datasets/${dataset.id}`}
                              className="inline-flex items-center gap-1 rounded-[var(--radius-tag)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-raised)]"
                            >
                              <span>Inspect</span>
                              <ArrowUpRight className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                            </Link>
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmDeleteId(null);
                                setRenameDraft(dataset.name);
                                setEditingId(dataset.id);
                                renameDataset.reset();
                              }}
                              aria-label={`Rename ${dataset.name}`}
                              title={`Rename ${dataset.name}`}
                              className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-tag)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] cursor-pointer"
                            >
                              <Pencil className="h-3.5 w-3.5" strokeWidth={1.5} />
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(dataset.id)}
                              aria-label={`Delete ${dataset.name}`}
                              title={`Delete ${dataset.name}`}
                              className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-tag)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:border-[#fecaca] hover:text-[var(--status-critical)] cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                            </button>
                          </>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>

          {data && data.pagination.total_pages > 1 && (
            <div className="flex items-center justify-between border-t border-[var(--border-hairline)] px-4 py-3 text-[12px] text-[var(--text-secondary)]">
              <span className="tabular-nums">
                Page {data.pagination.page} of {data.pagination.total_pages}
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
                  disabled={page >= data.pagination.total_pages}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </Card>
      )}

      <UploadDatasetModal open={uploadOpen} onOpenChange={setUploadOpen} />
    </div>
  );
}

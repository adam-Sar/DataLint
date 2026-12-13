import { useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  Bot,
  CheckCircle2,
  Cpu,
  Lock,
  MessageSquare,
  Play,
  ShieldCheck,
  X,
} from "lucide-react";
import { DataLintApiError } from "@/api/client";
import {
  useDatasetMutations,
  useRecommendationValidations,
  useRecommendations,
} from "@/api/hooks";
import type { ApplyRecommendationResponse, RecommendationResponse } from "@/api/types";
import {
  SeverityBadge,
  ValidationStatusBadge,
} from "@/components/common/DomainBadges";
import { EmptyState } from "@/components/common/EmptyState";
import { ErrorBanner } from "@/components/common/ErrorBanner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn, formatBytes, formatNumber, formatPercent } from "@/lib/utils";

interface PreparedSqlCheck {
  name?: string;
  sql?: string;
  expect?: string;
}

interface ExecutedValidationCheck {
  name: string;
  passed: boolean;
  detail?: string;
  sql?: string;
  expect?: string;
  observed?: unknown;
  kind?: string;
}

interface SchemaChangesInfo {
  added_columns?: string[];
  removed_columns?: string[];
  type_changes?: Array<{ column: string; before: string; after: string }>;
}

function formatValidationTime(iso: string | null | undefined): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(d);
}

interface RecommendationsTabProps {
  datasetId: string;
  activeVersionId?: string;
  activeProfileId?: string;
  latestVersionId?: string;
  latestVersionNumber?: number;
  isLatestVersion?: boolean;
  detectionsReady: boolean;
  recommendationMode?: "ai" | "rules";
  onChangeRecommendationMode?: (mode: "ai" | "rules") => void;
  isAnalysisRunning?: boolean;
  isLargeDataset?: boolean;
  datasetSummary?: { rowCount: number; sizeBytes: number };
  onInspectFinding: (findingId: string) => void;
  onOpenVersions?: () => void;
  onDiscussRecommendation?: (recommendation: RecommendationResponse) => void;
  onSwitchToLatest?: () => void;
  onApplied?: (res: ApplyRecommendationResponse) => void;
}

const OPERATION_LABELS: Record<string, string> = {
  drop_duplicates: "Drop duplicate rows",
  drop_column: "Drop column",
  impute_missing: "Impute missing values",
  cap_outliers: "Cap outliers",
  cast_type: "Cast column type",
  group_rare_categorical: "Group rare categories",
  replace_values: "Replace values",
  normalize_text: "Normalize text",
  filter_rows: "Filter rows",
  fill_conditional: "Conditional fill",
  sql_transform: "SQL transform",
  review: "Manual review",
};

function formatParamLabel(key: string): string {
  const clean = key.replace(/_/g, " ");
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

function formatParamValue(value: unknown): string {
  if (value === null || value === undefined) return "-";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) {
    if (value.length === 0) return "None";
    return value
      .map((item) => {
        if (item && typeof item === "object") {
          const f = item as Record<string, unknown>;
          if ("column" in f && "op" in f) {
            return `${String(f.column)} ${String(f.op)}${f.value !== undefined && f.value !== null ? ` ${String(f.value)}` : ""}`;
          }
          return Object.entries(f)
            .map(([k, v]) => `${k}: ${String(v)}`)
            .join(" ");
        }
        return String(item);
      })
      .join(" AND ");
  }
  if (typeof value === "object") {
    return Object.entries(value as Record<string, unknown>)
      .map(([k, v]) => `${k} → ${v === null ? "NULL" : String(v)}`)
      .join(", ");
  }
  if (typeof value === "string") {
    return value.includes("_") && !value.includes(" ")
      ? value.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase())
      : value;
  }
  return String(value);
}

function ValidationHistoryPanel({
  datasetId,
  latestVersionId,
  latestVersionNumber,
  isLatestVersion,
  recommendation,
  onValidate,
  isValidating,
  validationError,
  refreshedValidationId,
  onApply,
  isApplying,
  onDiscuss,
  onSwitchToLatest,
}: {
  datasetId: string;
  latestVersionId?: string;
  latestVersionNumber?: number;
  isLatestVersion: boolean;
  recommendation: RecommendationResponse;
  onValidate: () => void;
  isValidating: boolean;
  validationError?: unknown;
  refreshedValidationId?: string | null;
  onApply: () => void;
  isApplying: boolean;
  onDiscuss?: (recommendation: RecommendationResponse) => void;
  onSwitchToLatest?: () => void;
}) {
  const [confirmingApply, setConfirmingApply] = useState(false);
  const validationsQuery = useRecommendationValidations(
    datasetId,
    recommendation.recommendation_id,
  );
  const validations = validationsQuery.data?.items ?? [];
  const latestValidation = validations[0] ?? null;

  const opKind = recommendation.operation?.kind;
  const isApplicableOp = Boolean(opKind && opKind !== "review");
  const isStaleVersionValidation = Boolean(
    latestValidation &&
      latestVersionId &&
      latestValidation.dataset_version_id !== latestVersionId,
  );
  const hasPassingValidation = Boolean(
    latestValidation &&
      (latestValidation.status === "valid" || latestValidation.status === "warning") &&
      !isStaleVersionValidation,
  );
  const canApply = isLatestVersion && isApplicableOp && hasPassingValidation;
  const opParams = recommendation.operation?.params ?? {};
  const genericOpEntries = Object.entries(opParams).filter(
    ([k]) =>
      k !== "validation_checks" &&
      k !== "expected_columns" &&
      k !== "expected_row_change",
  );
  const preparedChecks = Array.isArray(opParams.validation_checks)
    ? (opParams.validation_checks as PreparedSqlCheck[])
    : [];
  const expectedColumns = Array.isArray(opParams.expected_columns)
    ? (opParams.expected_columns as string[])
    : [];
  const expectedRowChange =
    typeof opParams.expected_row_change === "string"
      ? opParams.expected_row_change
      : null;

  const valComponents = (latestValidation?.components ?? {}) as Record<string, unknown>;
  const executedChecks = Array.isArray(valComponents.checks)
    ? (valComponents.checks as ExecutedValidationCheck[])
    : [];
  const schemaChanges =
    valComponents.schema_changes && typeof valComponents.schema_changes === "object"
      ? (valComponents.schema_changes as SchemaChangesInfo)
      : null;
  const justRefreshed = Boolean(
    latestValidation &&
      refreshedValidationId &&
      latestValidation.validation_id === refreshedValidationId,
  );
  const isAiPreValidated = Boolean(
    latestValidation &&
      recommendation.components?.source === "agent_tool" &&
      validations.length === 1 &&
      !justRefreshed,
  );

  const disabledReason = !isLatestVersion
    ? "Switch to the latest version to apply changes."
    : !isApplicableOp
      ? "Review-only recommendation."
      : !hasPassingValidation
        ? "Validate impact on the latest version before applying."
        : "";

  return (
    <Card className="lg:sticky lg:top-20">
      <CardHeader className="py-3.5">
        <div>
          <div className="text-[12px] text-[var(--text-muted)]">
            Impact & apply
          </div>
          <CardTitle className="mt-0.5">{recommendation.title}</CardTitle>
        </div>
        <Badge variant="neutral">{isApplicableOp ? "Preview first" : "Review only"}</Badge>
      </CardHeader>

      <CardContent className="space-y-4 text-[13px]">
        <p className="text-[var(--text-secondary)]">{recommendation.rationale}</p>

        {recommendation.operation && (
          <div className="rounded-[var(--radius-control)] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 space-y-2.5">
            <div className="flex items-center justify-between text-[12px]">
              <span className="font-medium text-[var(--text-secondary)]">
                Operation
              </span>
              <span className="font-medium text-[var(--accent-primary)]">
                {OPERATION_LABELS[recommendation.operation.kind] ??
                  formatParamLabel(recommendation.operation.kind)}
              </span>
            </div>
            {genericOpEntries.length > 0 && (
              <div className="grid grid-cols-2 gap-2 border-t border-[var(--border-hairline)] pt-2 text-[12px]">
                {genericOpEntries.map(([k, v]) => (
                  <div
                    key={k}
                    className={k === "sql" ? "col-span-2 min-w-0" : "min-w-0"}
                  >
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {k === "sql" ? "SQL transformation" : formatParamLabel(k)}
                    </div>
                    {k === "sql" && typeof v === "string" ? (
                      <pre className="mt-1 max-h-40 overflow-auto rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-2 font-mono text-[11px] leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap break-words">
                        {v}
                      </pre>
                    ) : (
                      <div className="truncate font-mono text-[12px] text-[var(--text-primary)]">
                        {formatParamValue(v)}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
            {(preparedChecks.length > 0 || expectedColumns.length > 0 || expectedRowChange) && (
              <div className="border-t border-[var(--border-hairline)] pt-2 space-y-1.5 text-[11px]">
                <div className="font-medium text-[var(--text-muted)]">
                  AI-prepared validation spec
                </div>
                {(expectedRowChange || expectedColumns.length > 0) && (
                  <div className="flex flex-wrap gap-1.5 text-[var(--text-secondary)]">
                    {expectedRowChange && (
                      <span className="rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono">
                        rows: {expectedRowChange}
                      </span>
                    )}
                    {expectedColumns.length > 0 && (
                      <span className="rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono">
                        cols: {expectedColumns.join(", ")}
                      </span>
                    )}
                  </div>
                )}
                {preparedChecks.map((chk, i) => (
                  <div
                    key={i}
                    className="rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1.5"
                  >
                    <div className="font-medium text-[var(--text-primary)]">
                      {chk.name || `Check ${i + 1}`}{" "}
                      {chk.expect && (
                        <span className="font-mono text-[10px] text-[var(--text-muted)]">
                          ({chk.expect})
                        </span>
                      )}
                    </div>
                    {chk.sql && (
                      <div className="mt-0.5 truncate font-mono text-[10px] text-[var(--text-secondary)]">
                        {chk.sql}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {!isLatestVersion && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-[#fde68a] bg-[var(--status-warning-bg)] px-3 py-2 text-[12px] text-[var(--text-primary)]">
            <span>
              Viewing an older version (read-only). Switch to{" "}
              {latestVersionNumber ? `v${latestVersionNumber}` : "the latest version"} to
              validate and apply.
            </span>
            {onSwitchToLatest && (
              <Button size="sm" variant="secondary" onClick={onSwitchToLatest}>
                Switch to latest
              </Button>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            onClick={() => {
              setConfirmingApply(false);
              onValidate();
            }}
            disabled={isValidating || isApplying || !isLatestVersion}
          >
            <ShieldCheck className="h-4 w-4" strokeWidth={1.5} />
            <span>
              {isValidating
                ? "Validating impact..."
                : latestValidation && !isStaleVersionValidation
                  ? "Re-validate impact"
                  : "Validate impact"}
            </span>
          </Button>

          {canApply ? (
            <Button
              variant="secondary"
              disabled={isApplying}
              onClick={() => setConfirmingApply(true)}
            >
              <span>{isApplying ? "Applying..." : "Apply transformation"}</span>
            </Button>
          ) : (
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <span>
                    <Button variant="secondary" disabled className="gap-1.5">
                      <Lock className="h-3.5 w-3.5" strokeWidth={1.5} />
                      <span>Apply transformation</span>
                    </Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent>{disabledReason}</TooltipContent>
              </Tooltip>
            </TooltipProvider>
          )}
        </div>

        {confirmingApply && canApply && (
          <div className="rounded-[var(--radius-control)] border border-[#bfdbfe] bg-[var(--accent-subtle)] p-3 space-y-2.5">
            <div className="text-[12px] font-medium text-[var(--text-primary)]">
              Confirm transformation
            </div>
            <p className="text-[12px] text-[var(--text-secondary)]">
              Creates a new dataset version without editing the original file.
            </p>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                disabled={isApplying}
                onClick={() => {
                  setConfirmingApply(false);
                  onApply();
                }}
              >
                {isApplying ? "Creating version..." : "Confirm apply"}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={isApplying}
                onClick={() => setConfirmingApply(false)}
              >
                Cancel
              </Button>
            </div>
          </div>
        )}

        {validationError ? (
          <ErrorBanner
            error={validationError}
            title="Validation preview failed"
          />
        ) : null}

        {validationsQuery.isLoading ? (
          <p className="text-[12px] text-[var(--text-muted)]">
            Loading validation history...
          </p>
        ) : latestValidation ? (
          <div className="space-y-3 border-t border-[var(--border-hairline)] pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ValidationStatusBadge status={latestValidation.status} />
                {justRefreshed && (
                  <span className="rounded-[var(--radius-tag)] bg-[var(--accent-subtle)] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[var(--accent-primary)]">
                    Refreshed
                  </span>
                )}
                {isAiPreValidated && (
                  <span className="rounded-[var(--radius-tag)] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                    Auto-validated
                  </span>
                )}
              </div>
              <span className="text-[11px] font-mono text-[var(--text-muted)]">
                {formatValidationTime(latestValidation.created_at)}
                {validations.length > 1 ? ` · #${validations.length}` : ""}
              </span>
            </div>

            <div className="text-[13px] font-medium text-[var(--text-primary)]">
              {latestValidation.impact.summary || latestValidation.rationale}
            </div>

            {isStaleVersionValidation && (
              <div className="rounded-[var(--radius-control)] border border-[#fde68a] bg-[var(--status-warning-bg)] px-3 py-2 text-[12px] text-[var(--text-primary)]">
                This preview ran on an earlier dataset version. Click{" "}
                <strong>Validate impact</strong> to preview on the latest version before
                applying.
              </div>
            )}

            <div className="grid grid-cols-2 gap-3 rounded-[var(--radius-control)] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3">
              <div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  Affected rows
                </div>
                <div className="font-mono text-[15px] font-medium tabular-nums">
                  {latestValidation.impact.affected_rows !== null
                    ? formatNumber(latestValidation.impact.affected_rows)
                    : "Schema-only"}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  Affected columns
                </div>
                <div className="font-mono text-[13px] font-medium">
                  {latestValidation.impact.affected_columns.join(", ") || "-"}
                </div>
              </div>
            </div>

            {latestValidation.impact.unexpected_side_effects.length > 0 ? (
              <div className="rounded-[var(--radius-control)] border border-[#fde68a] bg-[var(--status-warning-bg)] p-3 text-[12px]">
                <div className="font-medium text-[var(--status-warning)]">
                  Unexpected side effects
                </div>
                <ul className="mt-1 list-disc pl-4 text-[var(--text-secondary)] space-y-0.5">
                  {latestValidation.impact.unexpected_side_effects.map((msg, i) => (
                    <li key={i}>{msg}</li>
                  ))}
                </ul>
              </div>
            ) : (
              <div className="flex items-center gap-1.5 text-[12px] text-[var(--status-success)]">
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>0 unexpected side effects detected in dry run.</span>
              </div>
            )}

            {executedChecks.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-[var(--text-muted)]">
                  Verification checks
                </div>
                <div className="space-y-1.5 rounded-[var(--radius-control)] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-2.5 text-[11px]">
                  {executedChecks.map((chk, idx) => (
                    <div key={idx} className="flex items-start gap-2">
                      {chk.passed ? (
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--status-success)]" />
                      ) : (
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--status-warning)]" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="font-medium text-[var(--text-primary)]">
                          {chk.name}
                        </div>
                        {chk.detail && (
                          <div className="text-[var(--text-secondary)]">{chk.detail}</div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {schemaChanges &&
              ((schemaChanges.added_columns?.length ?? 0) > 0 ||
                (schemaChanges.removed_columns?.length ?? 0) > 0 ||
                (schemaChanges.type_changes?.length ?? 0) > 0) && (
                <div className="space-y-1.5 rounded-[var(--radius-control)] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-2.5 text-[11px] font-mono">
                  <div className="font-sans font-medium text-[var(--text-muted)]">
                    Schema changes
                  </div>
                  {(schemaChanges.removed_columns?.length ?? 0) > 0 && (
                    <div className="text-[var(--text-secondary)]">
                      - Removed: {schemaChanges.removed_columns!.join(", ")}
                    </div>
                  )}
                  {(schemaChanges.added_columns?.length ?? 0) > 0 && (
                    <div className="text-[var(--text-primary)]">
                      + Added: {schemaChanges.added_columns!.join(", ")}
                    </div>
                  )}
                  {(schemaChanges.type_changes?.length ?? 0) > 0 && (
                    <div className="text-[var(--text-secondary)]">
                      ~ Retyped:{" "}
                      {schemaChanges.type_changes!
                        .map((t) => `${t.column} (${t.before} -> ${t.after})`)
                        .join(", ")}
                    </div>
                  )}
                </div>
              )}

            {(latestValidation.impact.sample_diffs?.length ?? 0) > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-[var(--text-muted)]">
                  Sample row preview
                </div>
                <div className="divide-y divide-[var(--border-hairline)] rounded-[var(--radius-control)] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[11px] font-mono">
                  {latestValidation.impact.sample_diffs!.slice(0, 3).map((diff, idx) => (
                    <div key={idx} className="grid grid-cols-2 gap-2 p-2">
                      <div className="truncate text-[var(--text-muted)]">
                        {Object.entries(diff.before)
                          .map(([k, v]) => `${k}: ${v === null ? "null" : String(v)}`)
                          .join(", ")}
                      </div>
                      <div className="truncate text-[var(--text-primary)]">
                        {diff.after === null
                          ? "Row removed"
                          : Object.entries(diff.after)
                              .map(([k, v]) => `${k}: ${v === null ? "null" : String(v)}`)
                              .join(", ")}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {onDiscuss && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="w-full"
                onClick={() => onDiscuss(recommendation)}
              >
                <MessageSquare className="h-3.5 w-3.5" strokeWidth={1.5} />
                <span>Ask AI about this recommendation</span>
              </Button>
            )}
          </div>
        ) : (
          <p className="border-t border-[var(--border-hairline)] pt-4 text-[12px] text-[var(--text-muted)]">
            Not validated yet.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

export default function RecommendationsTab({
  datasetId,
  activeVersionId,
  activeProfileId,
  latestVersionId,
  latestVersionNumber,
  isLatestVersion = true,
  detectionsReady,
  recommendationMode,
  onChangeRecommendationMode,
  isAnalysisRunning = false,
  isLargeDataset = false,
  datasetSummary,
  onInspectFinding,
  onOpenVersions,
  onDiscussRecommendation,
  onSwitchToLatest,
  onApplied,
}: RecommendationsTabProps) {
  const recsQuery = useRecommendations(
    datasetId,
    activeVersionId,
    activeProfileId,
    !activeVersionId || Boolean(activeProfileId),
  );
  const { runRecommendations, validateRecommendation, applyRecommendation } =
    useDatasetMutations(datasetId);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [refreshedValidationId, setRefreshedValidationId] = useState<string | null>(null);
  const [localMode, setLocalMode] = useState<"ai" | "rules">("ai");
  const [canceledNotice, setCanceledNotice] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const mode = recommendationMode ?? localMode;
  const setMode = (next: "ai" | "rules") => {
    setLocalMode(next);
    onChangeRecommendationMode?.(next);
  };

  const handleRunRecommendations = () => {
    if (isAnalysisRunning || runRecommendations.isPending) return;
    setCanceledNotice(false);
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    runRecommendations.mutate(
      { mode, signal: controller.signal },
      {
        onError: (err) => {
          if (err instanceof DataLintApiError && err.code === "request_canceled") {
            setCanceledNotice(true);
          }
        },
        onSettled: () => {
          if (abortRef.current === controller) {
            abortRef.current = null;
          }
        },
      },
    );
  };

  const handleCancelRecommendations = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setCanceledNotice(true);
    runRecommendations.reset();
  };

  const isCanceledError =
    runRecommendations.isError &&
    runRecommendations.error instanceof DataLintApiError &&
    runRecommendations.error.code === "request_canceled";

  const showRunError = runRecommendations.isError && !isCanceledError;

  const modeSelectorBar = (
    <Card className="p-3.5">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 flex-1">
          <button
            type="button"
            disabled={runRecommendations.isPending || isAnalysisRunning}
            onClick={() => setMode("ai")}
            aria-pressed={mode === "ai"}
            className={cn(
              "flex items-start gap-2.5 rounded-[var(--radius-control)] border px-3 py-2 text-left transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed",
              mode === "ai"
                ? "border-[#93c5fd] bg-[var(--accent-subtle)]"
                : "border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)]",
            )}
          >
            <Bot
              className={cn(
                "mt-0.5 h-4 w-4 shrink-0",
                mode === "ai" ? "text-[var(--accent-primary)]" : "text-[var(--text-muted)]",
              )}
            />
            <div>
              <div className="text-[12px] font-medium text-[var(--text-primary)]">
                AI recommendations
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                Takes more time (up to 5 min) · Much higher accuracy & SQL fixes
              </div>
            </div>
          </button>

          <button
            type="button"
            disabled={runRecommendations.isPending || isAnalysisRunning}
            onClick={() => setMode("rules")}
            aria-pressed={mode === "rules"}
            className={cn(
              "flex items-start gap-2.5 rounded-[var(--radius-control)] border px-3 py-2 text-left transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed",
              mode === "rules"
                ? "border-[#93c5fd] bg-[var(--accent-subtle)]"
                : "border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)]",
            )}
          >
            <Cpu
              className={cn(
                "mt-0.5 h-4 w-4 shrink-0",
                mode === "rules" ? "text-[var(--accent-primary)]" : "text-[var(--text-muted)]",
              )}
            />
            <div>
              <div className="text-[12px] font-medium text-[var(--text-primary)]">
                Rule-based recommendations
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                Much faster (instant) · Lower semantic accuracy
              </div>
            </div>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {isAnalysisRunning ? (
            <Button
              variant="secondary"
              size="sm"
              disabled
              aria-pressed="true"
              className="border-[var(--border-hairline)] bg-[var(--bg-raised)] text-[var(--text-muted)] shadow-inner opacity-80 cursor-not-allowed"
              title="Run analysis on the top bar is already running recommendations"
            >
              <Play className="h-3.5 w-3.5 opacity-60" strokeWidth={1.75} />
              <span>Analysis running...</span>
            </Button>
          ) : (
            <>
              <Button
                variant={runRecommendations.isPending ? "secondary" : "default"}
                size="sm"
                onClick={handleRunRecommendations}
                disabled={
                  !detectionsReady ||
                  !isLatestVersion ||
                  runRecommendations.isPending
                }
              >
                <Play className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>
                  {runRecommendations.isPending
                    ? mode === "ai"
                      ? "Running AI (up to 5m)..."
                      : "Running rules..."
                    : "Run recommendations"}
                </span>
              </Button>
              {runRecommendations.isPending && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleCancelRecommendations}
                >
                  <X className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>Cancel</span>
                </Button>
              )}
            </>
          )}
        </div>
      </div>
    </Card>
  );

  const largeFileBanner =
    isLargeDataset && mode === "ai" ? (
      <div className="flex flex-wrap items-center gap-2 rounded-[var(--radius-control)] border border-[#fde68a] bg-[var(--status-warning-bg)] px-3.5 py-2 text-[12px] text-[var(--text-primary)]">
        <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--status-warning)]" />
        <span>
          Very large file
          {datasetSummary
            ? ` (${formatNumber(datasetSummary.rowCount)} rows · ${formatBytes(datasetSummary.sizeBytes)})`
            : ""}
          : AI recommendations may take several minutes (5-minute timeout) and can still fail or time out.
        </span>
      </div>
    ) : null;

  const canceledBanner =
    canceledNotice && !runRecommendations.isPending ? (
      <div className="rounded-[var(--radius-control)] border border-[var(--border-hairline)] bg-[var(--bg-raised)] px-3.5 py-2 text-[12px] text-[var(--text-secondary)]">
        Recommendation generation canceled.
      </div>
    ) : null;

  const items = !activeVersionId || activeProfileId ? (recsQuery.data?.items ?? []) : [];
  const active =
    items.find((r) => r.recommendation_id === selectedId) ?? items[0] ?? null;

  if (recsQuery.isLoading) {
    return (
      <div className="h-64 rounded-[var(--radius-card)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 text-[13px] text-[var(--text-muted)]">
        Loading recommendations...
      </div>
    );
  }

  if (recsQuery.isError) {
    return (
      <ErrorBanner
        error={recsQuery.error}
        title="Could not load recommendations"
      />
    );
  }

  const applyBanner = applyRecommendation.data ? (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-[#bbf7d0] bg-[var(--status-success-bg)] px-4 py-2.5 text-[12px]">
      <div className="flex items-center gap-3">
        <span className="font-medium text-[var(--status-success)]">
          Created v{applyRecommendation.data.version.version_number}
        </span>
        <span className="font-mono text-[11px] text-[var(--text-secondary)] tabular-nums">
          {formatNumber(applyRecommendation.data.version.row_count)} rows ·{" "}
          {applyRecommendation.data.version.column_count} cols
        </span>
      </div>
      {onOpenVersions && (
        <button
          type="button"
          onClick={onOpenVersions}
          className="font-medium text-[var(--accent-primary)] hover:underline cursor-pointer"
        >
          Compare versions & drift
        </button>
      )}
    </div>
  ) : null;

  if (items.length === 0) {
    return (
      <div className="space-y-4">
        {largeFileBanner}
        {modeSelectorBar}
        {applyBanner}
        {canceledBanner}
        {showRunError && (
          <ErrorBanner
            error={runRecommendations.error}
            title="Recommendation generation failed"
          />
        )}
        <EmptyState
          icon={ShieldCheck}
          illustration="drafting-blueprint"
          title={
            detectionsReady
              ? "No recommendations yet"
              : "Findings required"
          }
          description={
            detectionsReady
              ? mode === "ai"
                ? "Run AI recommendations for deep CSV + SQL analysis, or switch to Rule-based mode."
                : "Run Rule-based recommendations for fast threshold-based fixes."
              : "Run detectors on the Findings tab first."
          }
          actionLabel={
            detectionsReady
              ? isAnalysisRunning
                ? "Analysis running..."
                : runRecommendations.isPending
                  ? "Generating..."
                  : mode === "ai"
                    ? "Generate AI recommendations"
                    : "Generate rule recommendations"
              : undefined
          }
          onAction={
            detectionsReady && !isAnalysisRunning
              ? handleRunRecommendations
              : undefined
          }
          actionDisabled={
            isAnalysisRunning || runRecommendations.isPending || !isLatestVersion
          }
        />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {largeFileBanner}
      {modeSelectorBar}

      <div className="flex items-center justify-between">
        <div className="text-[13px] text-[var(--text-secondary)]">
          Ordered by priority. Validate impact before applying.
        </div>
        <div className="flex items-center gap-2">
          {isAnalysisRunning ? (
            <Button
              variant="secondary"
              size="sm"
              disabled
              aria-pressed="true"
              className="border-[var(--border-hairline)] bg-[var(--bg-raised)] text-[var(--text-muted)] shadow-inner opacity-80 cursor-not-allowed"
            >
              <Play className="h-3.5 w-3.5 opacity-60" strokeWidth={1.75} />
              <span>Analysis running...</span>
            </Button>
          ) : (
            <>
              <Button
                variant="secondary"
                size="sm"
                onClick={handleRunRecommendations}
                disabled={
                  !detectionsReady ||
                  !isLatestVersion ||
                  runRecommendations.isPending
                }
              >
                <Play className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>
                  {runRecommendations.isPending ? "Generating..." : "Regenerate"}
                </span>
              </Button>
              {runRecommendations.isPending && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleCancelRecommendations}
                >
                  <X className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>Cancel</span>
                </Button>
              )}
            </>
          )}
        </div>
      </div>

      {applyBanner}
      {canceledBanner}
      {showRunError && (
        <ErrorBanner
          error={runRecommendations.error}
          title="Recommendation generation failed"
        />
      )}
      {validateRecommendation.isError && (
        <ErrorBanner
          error={validateRecommendation.error}
          title="Validation preview failed"
        />
      )}
      {applyRecommendation.isError && (
        <ErrorBanner
          error={applyRecommendation.error}
          title="Apply transformation failed"
        />
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-start">
        <div className="lg:col-span-7 space-y-2.5">
          {items.map((rec) => {
            const isSelected = active?.recommendation_id === rec.recommendation_id;
            return (
              <Card
                key={rec.recommendation_id}
                onClick={() => setSelectedId(rec.recommendation_id)}
                className={cn(
                  "p-4 transition-colors cursor-pointer",
                  isSelected
                    ? "border-[#93c5fd] bg-[var(--accent-subtle)]"
                    : "hover:bg-[var(--bg-hover)]",
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <SeverityBadge severity={rec.severity} />
                    <Badge variant="neutral">{rec.operation?.kind ?? rec.kind}</Badge>
                  </div>
                  <div className="flex items-center gap-3 font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                    <span>Priority {rec.priority}</span>
                    <span>Conf. {formatPercent(rec.confidence, 0)}</span>
                  </div>
                </div>

                <h3 className="mt-2 text-[14px] font-medium text-[var(--text-primary)]">
                  {rec.title}
                </h3>
                <p className="mt-1 line-clamp-2 text-[13px] text-[var(--text-secondary)]">
                  {rec.rationale}
                </p>

                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {rec.affected_columns.map((col) => (
                    <code
                      key={col}
                      className="rounded-[var(--radius-tag)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-primary)]"
                    >
                      {col}
                    </code>
                  ))}
                  {rec.supporting_finding_ids.slice(0, 2).map((fid) => (
                    <button
                      key={fid}
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onInspectFinding(fid);
                      }}
                      className="inline-flex items-center gap-1 font-mono text-[11px] text-[var(--accent-primary)] hover:underline cursor-pointer"
                    >
                      <span>Evidence</span>
                      <ArrowUpRight className="h-3 w-3" />
                    </button>
                  ))}
                </div>
              </Card>
            );
          })}
        </div>

        <div className="lg:col-span-5">
          {active && (
            <ValidationHistoryPanel
              key={active.recommendation_id}
              datasetId={datasetId}
              latestVersionId={latestVersionId}
              latestVersionNumber={latestVersionNumber}
              isLatestVersion={isLatestVersion}
              recommendation={active}
              onValidate={() =>
                validateRecommendation.mutate(active.recommendation_id, {
                  onSuccess: (created) => {
                    setRefreshedValidationId(created.validation_id);
                  },
                })
              }
              isValidating={validateRecommendation.isPending}
              validationError={
                validateRecommendation.isError ? validateRecommendation.error : null
              }
              refreshedValidationId={refreshedValidationId}
              onApply={() =>
                applyRecommendation.mutate(
                  {
                    recommendationId: active.recommendation_id,
                    expectedVersionId: latestVersionId,
                  },
                  {
                    onSuccess: (res) => {
                      setSelectedId(null);
                      onApplied?.(res);
                    },
                  },
                )
              }
              isApplying={applyRecommendation.isPending}
              onDiscuss={onDiscussRecommendation}
              onSwitchToLatest={onSwitchToLatest}
            />
          )}
        </div>
      </div>
    </div>
  );
}

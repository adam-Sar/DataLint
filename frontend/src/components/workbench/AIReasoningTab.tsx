import { useEffect, useState } from "react";
import { ArrowUpRight, Bot, Info, MessageSquarePlus, Play } from "lucide-react";
import {
  useAgentThreads,
  useDatasetMutations,
  useInterpretations,
} from "@/api/hooks";
import type { FindingResponse, RecommendationResponse } from "@/api/types";
import { AgentChatPanel } from "@/components/agent/AgentChatPanel";
import { EmptyState } from "@/components/common/EmptyState";
import { ErrorBanner } from "@/components/common/ErrorBanner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatPercent, formatRelativeTime, formatTimestamp, shortHash } from "@/lib/utils";

interface AIReasoningTabProps {
  datasetId: string;
  datasetName?: string;
  versionId?: string;
  versionNumber?: number;
  activeProfileId?: string;
  isLatestVersion?: boolean;
  detectionsReady: boolean;
  findings: FindingResponse[];
  recommendations?: RecommendationResponse[];
  focusRecommendationId?: string | null;
  autoPrompt?: string | null;
  onInspectFinding: (findingId: string) => void;
  onOpenRecommendations?: () => void;
  onAutoPromptConsumed?: () => void;
  onApplied?: () => void;
}

export default function AIReasoningTab({
  datasetId,
  datasetName,
  versionId,
  versionNumber,
  activeProfileId,
  isLatestVersion = true,
  detectionsReady,
  findings,
  recommendations = [],
  focusRecommendationId,
  autoPrompt,
  onInspectFinding,
  onOpenRecommendations,
  onAutoPromptConsumed,
  onApplied,
}: AIReasoningTabProps) {
  const interpretationsQuery = useInterpretations(
    datasetId,
    versionId,
    activeProfileId,
    !versionId || Boolean(activeProfileId),
  );
  const threadsQuery = useAgentThreads(datasetId);
  const { runInterpretation, invalidateWorkbench } = useDatasetMutations(datasetId);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [forceNewDraft, setForceNewDraft] = useState(false);

  useEffect(() => {
    setSelectedIdx(0);
    setActiveThreadId(null);
    setForceNewDraft(false);
  }, [datasetId, versionId, activeProfileId]);

  useEffect(() => {
    if (focusRecommendationId || autoPrompt) {
      setActiveThreadId(null);
      setForceNewDraft(false);
    }
  }, [focusRecommendationId, autoPrompt]);

  const runs = !versionId || activeProfileId ? (interpretationsQuery.data?.items ?? []) : [];
  const active = runs[selectedIdx] ?? runs[0] ?? null;
  const threads = threadsQuery.data ?? [];
  const existingRecThread = focusRecommendationId
    ? threads.find((t) => t.focus_recommendation_id === focusRecommendationId) ?? null
    : null;
  useEffect(() => {
    if (autoPrompt && !threadsQuery.isLoading && existingRecThread) {
      onAutoPromptConsumed?.();
    }
  }, [autoPrompt, threadsQuery.isLoading, existingRecThread, onAutoPromptConsumed]);
  const resolvedThreadId = forceNewDraft
    ? null
    : (activeThreadId ??
      existingRecThread?.thread_id ??
      (autoPrompt ? null : (threads[0]?.thread_id ?? null)));
  const effectiveAutoPrompt =
    !autoPrompt || threadsQuery.isLoading || Boolean(existingRecThread) || forceNewDraft
      ? null
      : autoPrompt;
  const focusedRec =
    recommendations.find((r) => r.recommendation_id === focusRecommendationId) ?? null;

  const findingLookup = new Map(findings.map((f) => [f.finding_id, f]));

  return (
    <div className="space-y-6">
      {/* Interactive LangGraph Gemini Assistant bound to this dataset */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-start">
        <div className="lg:col-span-8">
          <AgentChatPanel
            datasetId={datasetId}
            datasetName={datasetName}
            versionId={versionId}
            versionNumber={versionNumber}
            focusRecommendationId={focusRecommendationId}
            focusRecommendationTitle={focusedRec?.title ?? null}
            autoPrompt={effectiveAutoPrompt}
            threadId={resolvedThreadId}
            onThreadChange={(nextId) => {
              setForceNewDraft(false);
              setActiveThreadId(nextId);
            }}
            onAutoPromptConsumed={onAutoPromptConsumed}
            onApplied={() => {
              invalidateWorkbench();
              onApplied?.();
            }}
            onOpenRecommendations={onOpenRecommendations}
          />
        </div>

        <Card className="lg:col-span-4 overflow-hidden">
          <CardHeader className="py-3.5">
            <CardTitle>Dataset conversations</CardTitle>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setForceNewDraft(true);
                setActiveThreadId(null);
              }}
              title="New conversation"
            >
              <MessageSquarePlus className="h-3.5 w-3.5" strokeWidth={1.5} />
              <span>New</span>
            </Button>
          </CardHeader>
          <CardContent className="space-y-1 p-3 max-h-[420px] overflow-y-auto">
            {threads.length === 0 ? (
              <p className="p-2 text-[12px] text-[var(--text-muted)]">
                No conversations for this dataset yet. Ask a question to begin.
              </p>
            ) : (
              threads.map((t) => (
                <button
                  key={t.thread_id}
                  type="button"
                  onClick={() => {
                    setForceNewDraft(false);
                    setActiveThreadId(t.thread_id);
                  }}
                  className={`w-full rounded-[var(--radius-control)] border px-3 py-2 text-left text-[12px] transition-colors cursor-pointer ${
                    t.thread_id === resolvedThreadId
                      ? "border-[#bfdbfe] bg-[var(--accent-subtle)]"
                      : "border-transparent hover:bg-[var(--bg-raised)]"
                  }`}
                >
                  <div className="truncate font-medium text-[var(--text-primary)]">
                    {t.title}
                  </div>
                  <div className="mt-0.5 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                    <span>{t.provider_name}</span>
                    <span>{formatRelativeTime(t.updated_at)}</span>
                  </div>
                </button>
              ))
            )}
          </CardContent>
        </Card>
      </div>

      {/* Persisted Automated Interpretation Runs */}
      {interpretationsQuery.isLoading ? (
        <div className="h-36 rounded-[var(--radius-card)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 text-[13px] text-[var(--text-muted)]">
          Loading saved AI summaries...
        </div>
      ) : interpretationsQuery.isError ? (
        <ErrorBanner
          error={interpretationsQuery.error}
          title="Could not load AI interpretations"
        />
      ) : !active ? (
        <div className="space-y-4">
          {runInterpretation.isError && (
            <ErrorBanner
              error={runInterpretation.error}
              title="AI reasoning run failed"
            />
          )}
          <EmptyState
            icon={Bot}
            illustration="drafting-folio"
            title={
              detectionsReady
                ? "No automated summary saved yet"
                : "Findings required for automated summary"
            }
            description={
              detectionsReady
                ? "Generate a structured summary over the current findings."
                : "Run detectors first so AI reasoning has findings to inspect."
            }
          actionLabel={detectionsReady && isLatestVersion ? "Generate summary" : undefined}
          onAction={detectionsReady && isLatestVersion ? () => runInterpretation.mutate() : undefined}
            actionDisabled={runInterpretation.isPending}
          />
        </div>
      ) : (() => {
        const isNoop = active.provider_name.toLowerCase() === "noop";
        return (
          <div className="space-y-5">
            {runInterpretation.isError && (
              <ErrorBanner
                error={runInterpretation.error}
                title="AI reasoning run failed"
              />
            )}

            <div className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-2.5 text-[13px]">
                <Info
                  className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-primary)]"
                  strokeWidth={1.5}
                />
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-[var(--text-primary)]">
                      Automated summary
                    </span>
                    <Badge variant={isNoop ? "warning" : "accent"}>
                      {active.provider_name}
                      {isNoop ? " (offline)" : ` · ${active.model_name}`}
                    </Badge>
                  </div>
                  <p className="text-[12px] text-[var(--text-secondary)]">
                    Based on {active.input_finding_ids.length} findings.
                  </p>
                </div>
              </div>

              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setSelectedIdx(0);
                  runInterpretation.mutate();
                }}
                disabled={!detectionsReady || !isLatestVersion || runInterpretation.isPending}
              >
                <Play className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>
                  {runInterpretation.isPending ? "Generating..." : "Regenerate"}
                </span>
              </Button>
            </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-start">
        <div className="lg:col-span-8 space-y-4">
          <Card>
            <CardHeader className="py-3.5">
              <CardTitle>Interpretation summary</CardTitle>
              <span className="font-mono text-[12px] text-[var(--text-secondary)] tabular-nums">
                Overall confidence: {formatPercent(active.overall_confidence, 0)}
              </span>
            </CardHeader>
            <CardContent>
              <p className="max-w-[65ch] text-[14px] leading-relaxed text-[var(--text-primary)]">
                {active.summary}
              </p>
            </CardContent>
          </Card>

          <div className="space-y-3">
            <div className="text-[13px] font-medium text-[var(--text-secondary)]">
              Hypotheses ({active.hypotheses.length})
            </div>
            {active.hypotheses.map((hyp, idx) => (
              <Card key={`${hyp.category}-${idx}`} className="p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Badge variant="neutral">{hyp.category}</Badge>
                  <span className="font-mono text-[12px] text-[var(--text-secondary)] tabular-nums">
                    Confidence {formatPercent(hyp.confidence, 0)}
                  </span>
                </div>

                <p className="max-w-[65ch] text-[13px] leading-relaxed text-[var(--text-primary)]">
                  {hyp.summary}
                </p>

                <div className="flex flex-wrap items-center gap-2 pt-1 text-[12px]">
                  {hyp.affected_columns.map((col) => (
                    <code
                      key={col}
                      className="rounded-[var(--radius-tag)] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-primary)]"
                    >
                      {col}
                    </code>
                  ))}

                  {hyp.supporting_finding_ids.map((fid) => {
                    const f = findingLookup.get(fid);
                    return (
                      <button
                        key={fid}
                        type="button"
                        onClick={() => onInspectFinding(fid)}
                        className="inline-flex items-center gap-1 rounded-[var(--radius-tag)] border border-[#bfdbfe] bg-[var(--accent-subtle)] px-2 py-0.5 font-mono text-[11px] text-[var(--accent-primary)] hover:bg-[#dbeafe] cursor-pointer"
                      >
                        <span>
                          {f
                            ? `${f.kind}:${f.column_name ?? "table"}`
                            : `finding:${shortHash(fid, 8)}`}
                        </span>
                        <ArrowUpRight className="h-3 w-3" />
                      </button>
                    );
                  })}
                </div>
              </Card>
            ))}
          </div>
        </div>

        {/* Past runs selector */}
        <Card className="lg:col-span-4">
          <CardHeader className="py-3.5">
            <CardTitle>Interpretation runs</CardTitle>
            <span className="font-mono text-[12px] text-[var(--text-muted)]">
              {runs.length}
            </span>
          </CardHeader>
          <CardContent className="space-y-1.5 p-3">
            {runs.map((run, idx) => (
              <button
                key={run.interpretation_id}
                type="button"
                onClick={() => setSelectedIdx(idx)}
                className={`w-full rounded-[var(--radius-control)] border px-3 py-2.5 text-left text-[12px] transition-colors cursor-pointer ${
                  run.interpretation_id === active.interpretation_id
                    ? "border-[#bfdbfe] bg-[var(--accent-subtle)]"
                    : "border-transparent hover:bg-[var(--bg-raised)]"
                }`}
              >
                <div className="flex items-center justify-between font-medium text-[var(--text-primary)]">
                  <span>{run.provider_name}</span>
                  <span className="font-mono tabular-nums text-[11px] text-[var(--text-secondary)]">
                    {formatPercent(run.overall_confidence, 0)}
                  </span>
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                  {formatTimestamp(run.created_at)}
                </div>
              </button>
            ))}
          </CardContent>
        </Card>
      </div>
          </div>
        );
      })()}
    </div>
  );
}

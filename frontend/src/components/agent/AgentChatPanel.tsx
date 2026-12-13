import { useEffect, useRef, useState } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  ArrowUpRight,
  Bot,
  CheckCircle2,
  Send,
  ShieldAlert,
  Wrench,
} from "lucide-react";
import { recommendationsApi } from "@/api/endpoints";
import { useAgentMutations, useAgentThread } from "@/api/hooks";
import type { ApplyRecommendationResponse, PendingApplyAction } from "@/api/types";
import { ErrorBanner } from "@/components/common/ErrorBanner";
import { SpotArtwork } from "@/components/common/SpotArtwork";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatNumber, formatTimestamp } from "@/lib/utils";

interface AgentChatPanelProps {
  datasetId?: string | null;
  datasetName?: string | null;
  versionId?: string | null;
  versionNumber?: number | null;
  focusRecommendationId?: string | null;
  focusRecommendationTitle?: string | null;
  autoPrompt?: string | null;
  threadId?: string | null;
  onThreadChange?: (threadId: string) => void;
  onAutoPromptConsumed?: () => void;
  onApplied?: (res: ApplyRecommendationResponse) => void;
  onOpenRecommendations?: () => void;
}

const STARTER_PROMPTS = [
  "Summarize the main quality risks in this dataset and check sample rows.",
  "Are any current recommendations unsafe for this table's meaning?",
  "Check rare values and numeric quantiles before suggesting fixes.",
];

const markdownComponents: Components = {
  p: ({ children }) => <p className="my-1.5 first:mt-0 last:mb-0 leading-relaxed">{children}</p>,
  h1: ({ children }) => (
    <h1 className="mt-3 mb-1.5 first:mt-0 text-[15px] font-semibold text-[var(--text-primary)]">
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2 className="mt-3 mb-1.5 first:mt-0 text-[14px] font-semibold text-[var(--text-primary)]">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="mt-2.5 mb-1 first:mt-0 text-[13px] font-semibold text-[var(--text-primary)]">
      {children}
    </h3>
  ),
  h4: ({ children }) => (
    <h4 className="mt-2 mb-1 first:mt-0 text-[13px] font-medium text-[var(--text-primary)]">
      {children}
    </h4>
  ),
  ul: ({ children }) => <ul className="my-1.5 ml-4 list-disc space-y-1">{children}</ul>,
  ol: ({ children }) => <ol className="my-1.5 ml-4 list-decimal space-y-1">{children}</ol>,
  li: ({ children }) => <li className="leading-relaxed">{children}</li>,
  strong: ({ children }) => (
    <strong className="font-semibold text-[var(--text-primary)]">{children}</strong>
  ),
  hr: () => <hr className="my-2.5 border-[var(--border-hairline)]" />,
  blockquote: ({ children }) => (
    <blockquote className="my-2 border-l-2 border-[var(--border-strong)] pl-3 text-[var(--text-secondary)]">
      {children}
    </blockquote>
  ),
  pre: ({ children }) => (
    <pre className="my-2 overflow-x-auto rounded-[var(--radius-input)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-2.5 font-mono text-[12px] text-[var(--text-primary)] [&_code]:border-0 [&_code]:bg-transparent [&_code]:p-0">
      {children}
    </pre>
  ),
  code: ({ children }) => (
    <code className="rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-1 py-0.5 font-mono text-[12px] text-[var(--text-primary)]">
      {children}
    </code>
  ),
  table: ({ children }) => (
    <div className="my-2 overflow-x-auto rounded-[var(--radius-input)] border border-[var(--border-hairline)]">
      <table className="w-full border-collapse text-left text-[12px]">{children}</table>
    </div>
  ),
  thead: ({ children }) => (
    <thead className="bg-[var(--bg-surface)] text-[var(--text-secondary)]">{children}</thead>
  ),
  th: ({ children }) => (
    <th className="border-b border-[var(--border-hairline)] px-2.5 py-1.5 font-medium">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="border-t border-[var(--border-hairline)] px-2.5 py-1.5 text-[var(--text-primary)]">
      {children}
    </td>
  ),
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      className="text-[var(--accent-primary)] underline underline-offset-2"
    >
      {children}
    </a>
  ),
};

export function AgentChatPanel({
  datasetId,
  datasetName,
  versionId,
  versionNumber,
  focusRecommendationId,
  focusRecommendationTitle,
  autoPrompt,
  threadId,
  onThreadChange,
  onAutoPromptConsumed,
  onApplied,
  onOpenRecommendations,
}: AgentChatPanelProps) {
  const [input, setInput] = useState("");
  const [localThreadId, setLocalThreadId] = useState<string | null>(null);
  const [localError, setLocalError] = useState<unknown>(null);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [appliedMap, setAppliedMap] = useState<Record<string, ApplyRecommendationResponse>>({});
  const autoSentKeyRef = useRef<string | null>(null);
  const messagesBoxRef = useRef<HTMLDivElement | null>(null);

  const effectiveThreadId = threadId !== undefined ? threadId : localThreadId;
  const threadQuery = useAgentThread(effectiveThreadId ?? undefined);
  const { createThread, sendMessage } = useAgentMutations(datasetId ?? undefined);

  useEffect(() => {
    setLocalThreadId(null);
  }, [datasetId]);

  useEffect(() => {
    if (threadId === null) {
      setLocalThreadId(null);
      setLocalError(null);
      setAppliedMap({});
    }
  }, [threadId]);

  const messages = threadQuery.data?.messages ?? [];
  const userMessageCount = messages.filter((m) => m.role === "user").length;
  const isMessageLimitReached = userMessageCount >= 6;
  const isBusy = createThread.isPending || sendMessage.isPending;

  useEffect(() => {
    const el = messagesBoxRef.current;
    if (!el || messages.length === 0) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length, isBusy]);

  const dispatchPrompt = async (
    text: string,
    opts?: { forceNewThread?: boolean },
  ) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    setLocalError(null);
    try {
      let targetThreadId = opts?.forceNewThread ? null : effectiveThreadId;
      if (!targetThreadId) {
        const created = await createThread.mutateAsync({
          dataset_id: datasetId ?? null,
          dataset_version_id: versionId ?? null,
          focus_recommendation_id: focusRecommendationId ?? null,
        });
        targetThreadId = created.thread_id;
        setLocalThreadId(created.thread_id);
        onThreadChange?.(created.thread_id);
      }
      await sendMessage.mutateAsync({
        threadId: targetThreadId,
        content: trimmed,
        versionId: versionId ?? null,
        focusRecommendationId: focusRecommendationId ?? null,
      });
    } catch (err) {
      setLocalError(err);
    }
  };

  useEffect(() => {
    if (!autoPrompt) return;
    const key = `${datasetId ?? ""}:${focusRecommendationId ?? ""}:${autoPrompt}`;
    if (autoSentKeyRef.current === key) return;
    autoSentKeyRef.current = key;
    onAutoPromptConsumed?.();
    void dispatchPrompt(autoPrompt, { forceNewThread: !effectiveThreadId });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoPrompt, datasetId, focusRecommendationId, effectiveThreadId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || isBusy) return;
    const text = input;
    setInput("");
    await dispatchPrompt(text);
  };

  const handleConfirmApply = async (action: PendingApplyAction) => {
    const targetDs = threadQuery.data?.dataset_id ?? datasetId;
    if (!targetDs) return;
    setLocalError(null);
    setApplyingId(action.recommendation_id);
    try {
      const res = await recommendationsApi.apply(
        targetDs,
        action.recommendation_id,
        action.expected_version_id,
      );
      setAppliedMap((prev) => ({ ...prev, [action.recommendation_id]: res }));
      onApplied?.(res);
    } catch (err) {
      setLocalError(err);
    } finally {
      setApplyingId(null);
    }
  };

  return (
    <Card className="flex flex-col overflow-hidden">
      <CardHeader className="py-3.5 border-b border-[var(--border-hairline)]">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <Bot className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" strokeWidth={1.5} />
          <CardTitle className="truncate">
            {threadQuery.data?.title || "Data reliability assistant"}
          </CardTitle>
          {datasetName && (
            <Badge variant="neutral">
              {datasetName}
              {versionNumber ? ` · v${versionNumber}` : ""}
            </Badge>
          )}
          {focusRecommendationTitle && (
            <Badge variant="accent" className="max-w-[260px] truncate">
              Topic: {focusRecommendationTitle}
            </Badge>
          )}
        </div>
        {threadQuery.data && (
          <span className="font-mono text-[11px] text-[var(--text-muted)] shrink-0">
            {userMessageCount}/6 messages · {threadQuery.data.model_name}
          </span>
        )}
      </CardHeader>

      <CardContent className="flex flex-col gap-4 p-4">
        {Boolean(localError) && (
          <ErrorBanner error={localError} title="Agent request failed" />
        )}

        <div ref={messagesBoxRef} className="max-h-[480px] min-h-[260px] overflow-y-auto space-y-3 pr-1">
          {messages.length === 0 && !isBusy ? (
            <div className="rounded-[var(--radius-control)] border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)] p-5">
              <div className="flex items-start gap-4">
                <SpotArtwork
                  variant="drafting-folio"
                  className="hidden sm:block h-20 w-20 mt-0.5"
                />
                <div className="space-y-3 min-w-0 flex-1">
                  <div className="text-[13px] font-medium text-[var(--text-primary)]">
                    {datasetName
                      ? `Ready to inspect ${datasetName}${versionNumber ? ` (v${versionNumber})` : ""}.`
                      : "Select a dataset or ask a workspace question."}
                  </div>
                  <p className="text-[12px] text-[var(--text-secondary)]">
                    Ask about columns, sample rows, duplicate or outlier bounds, version drift, or refine candidate fixes before applying.
                  </p>
                  {datasetId && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {STARTER_PROMPTS.map((prompt) => (
                        <button
                          key={prompt}
                          type="button"
                          onClick={() => void dispatchPrompt(prompt)}
                          className="rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-left text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-raised)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          {prompt}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          ) : (
            messages.map((msg) => {
              const isUser = msg.role === "user";
              const pending = msg.pending_action;
              const applied = pending ? appliedMap[pending.recommendation_id] : undefined;

              return (
                <div
                  key={msg.message_id}
                  className={
                    isUser
                      ? "ml-auto max-w-[85%] rounded-[var(--radius-card)] bg-[var(--accent-primary)] px-4 py-2.5 text-[13px] text-white"
                      : "mr-auto max-w-[92%] space-y-2.5 rounded-[var(--radius-card)] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 py-3 text-[13px] text-[var(--text-primary)]"
                  }
                >
                  {isUser ? (
                    <div className="whitespace-pre-wrap leading-relaxed">{msg.content}</div>
                  ) : (
                    <div className="min-w-0 leading-relaxed">
                      <Markdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                        {msg.content}
                      </Markdown>
                    </div>
                  )}

                  {!isUser && msg.tool_events.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {msg.tool_events.map((ev, idx) => (
                        <span
                          key={`${ev.name}-${idx}`}
                          className="inline-flex items-center gap-1 rounded-[var(--radius-tag)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]"
                        >
                          <Wrench className="h-3 w-3 text-[var(--text-muted)]" />
                          <span>{ev.summary}</span>
                        </span>
                      ))}
                    </div>
                  )}

                  {!isUser &&
                    msg.proposed_recommendation_ids.length > 0 &&
                    onOpenRecommendations && (
                      <div>
                        <button
                          type="button"
                          onClick={onOpenRecommendations}
                          className="inline-flex items-center gap-1 text-[12px] font-medium text-[var(--accent-primary)] hover:underline cursor-pointer"
                        >
                          <span>
                            View {msg.proposed_recommendation_ids.length} proposed fix(es) in Recommendations
                          </span>
                          <ArrowUpRight className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}

                  {!isUser && pending && (
                    <div className="rounded-[var(--radius-control)] border border-[#bfdbfe] bg-[var(--bg-surface)] p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-primary)]">
                          <ShieldAlert className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                          <span>{pending.title}</span>
                        </div>
                        <Badge variant="neutral">{pending.operation_kind}</Badge>
                      </div>
                      <p className="text-[12px] text-[var(--text-secondary)]">
                        {pending.summary}
                        {pending.affected_rows !== null
                          ? ` (${formatNumber(pending.affected_rows)} rows affected)`
                          : ""}
                      </p>
                      {applied ? (
                        <div className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--status-success)]">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          <span>Applied · Created v{applied.version.version_number}</span>
                        </div>
                      ) : (
                        <Button
                          size="sm"
                          disabled={applyingId === pending.recommendation_id}
                          onClick={() => void handleConfirmApply(pending)}
                        >
                          {applyingId === pending.recommendation_id
                            ? "Applying..."
                            : "Confirm & apply"}
                        </Button>
                      )}
                    </div>
                  )}

                  <div
                    className={
                      isUser
                        ? "mt-1 text-[10px] text-white/75"
                        : "text-[10px] text-[var(--text-muted)]"
                    }
                  >
                    {formatTimestamp(msg.created_at)}
                  </div>
                </div>
              );
            })
          )}

          {isBusy && (
            <div className="mr-auto max-w-[70%] rounded-[var(--radius-card)] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 py-2.5 text-[13px] text-[var(--text-muted)]">
              Inspecting dataset and thinking...
            </div>
          )}
        </div>

        {isMessageLimitReached && (
          <div className="rounded-[var(--radius-control)] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-[12px] text-[var(--text-secondary)]">
            This chat reached the 6-message limit. Start a new chat to continue.
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="flex gap-2">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={
              isMessageLimitReached
                ? "Chat limit reached (6/6). Start a new chat."
                : datasetName
                  ? `Ask about ${datasetName} or request a fix...`
                  : "Ask about your datasets..."
            }
            disabled={isBusy || isMessageLimitReached}
            className="h-9 flex-1 rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none disabled:opacity-50"
          />
          <Button type="submit" disabled={isBusy || isMessageLimitReached || !input.trim()}>
            <Send className="h-3.5 w-3.5" strokeWidth={1.5} />
            <span>Send</span>
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

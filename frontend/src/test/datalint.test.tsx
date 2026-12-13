import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Database } from "lucide-react";
import { DataLintApiError, requestJson } from "@/api/client";
import type { DatasetProfileResponse, FindingResponse } from "@/api/types";
import { AnimatedTraySprite } from "@/components/common/AnimatedTraySprite";
import { EmptyState } from "@/components/common/EmptyState";
import { ErrorBanner } from "@/components/common/ErrorBanner";
import { SpotArtwork } from "@/components/common/SpotArtwork";
import AuthPage from "@/pages/AuthPage";
import AIReasoningTab from "@/components/workbench/AIReasoningTab";
import DatasetsCatalogPage from "@/pages/DatasetsCatalogPage";
import { UploadDatasetModal } from "@/components/datasets/UploadDatasetModal";
import { AppShell } from "@/components/layout/AppShell";
import FindingsTab from "@/components/workbench/FindingsTab";
import ProfileTab from "@/components/workbench/ProfileTab";
import QualityScoreTab from "@/components/workbench/QualityScoreTab";
import RecommendationsTab from "@/components/workbench/RecommendationsTab";
import VersionsDriftTab from "@/components/workbench/VersionsDriftTab";
import { AgentChatPanel } from "@/components/agent/AgentChatPanel";

function renderWithQuery(ui: React.ReactNode) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("DataLint API client & error envelope", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("injects X-Request-ID and normalizes standard backend error envelopes", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            code: "upload_too_large",
            message: "File exceeds configured cap.",
            details: { max_size_bytes: 1024 },
            request_id: "srv-req-123",
          },
        }),
        {
          status: 413,
          headers: {
            "Content-Type": "application/json",
            "X-Request-ID": "srv-req-123",
          },
        },
      ),
    );

    await expect(requestJson("/datasets")).rejects.toMatchObject({
      name: "DataLintApiError",
      status: 413,
      code: "upload_too_large",
      message: "File exceeds configured cap.",
      requestId: "srv-req-123",
    });

    const calledInit = fetchSpy.mock.calls[0]?.[1];
    expect(calledInit?.credentials).toBe("include");
    const sentHeaders = new Headers(calledInit?.headers);
    expect(sentHeaders.get("X-Request-ID")).toMatch(/^ui-/);
  });

  it("renders clean ErrorBanner without exposing internal codes or request IDs", () => {
    const err = new DataLintApiError({
      status: 409,
      code: "dataset_not_profileable",
      message: "Dataset has no active version.",
      requestId: "req-abc-999",
    });

    render(<ErrorBanner error={err} title="Profile failed" />);
    expect(screen.getByText("Profile failed")).toBeInTheDocument();
    expect(screen.getByText("Dataset has no active version.")).toBeInTheDocument();
    expect(screen.queryByText("dataset_not_profileable")).not.toBeInTheDocument();
    expect(screen.queryByText(/req-abc-999/)).not.toBeInTheDocument();
  });
});

describe("ProfileTab Kaggle split inspector", () => {
  it("updates column deep-dive inspector when selecting another column", async () => {
    const user = userEvent.setup();
    const profile: DatasetProfileResponse = {
      profile_id: "prof-1",
      dataset_id: "ds-1",
      dataset_version_id: "ver-1",
      sample_size: 1000,
      sampled: "full",
      started_at: "2026-07-30T09:05:00Z",
      completed_at: "2026-07-30T09:05:01Z",
      duration_ms: 142,
      columns: [
        {
          name: "customer_id",
          ordinal_position: 1,
          metrics: {
            physical_type: "Int64",
            sample_size: 1000,
            non_null_count: 1000,
            null_count: 0,
            null_rate: 0,
            distinct_count: 1000,
            distinct_rate: 1,
            top_values: [{ value: "101", count: 1, frequency: 0.001 }],
            numeric: { min: 1, max: 1000, mean: 500.5, median: 500.5, std: 288.8, sum: 500500 },
            temporal: { min: null, max: null },
            string_length: { min: null, max: null, mean: null },
          },
        },
        {
          name: "email",
          ordinal_position: 2,
          metrics: {
            physical_type: "String",
            sample_size: 1000,
            non_null_count: 750,
            null_count: 250,
            null_rate: 0.25,
            distinct_count: 740,
            distinct_rate: 0.74,
            top_values: [{ value: "alice@example.com", count: 12, frequency: 0.012 }],
            numeric: { min: null, max: null, mean: null, median: null, std: null, sum: null },
            temporal: { min: null, max: null },
            string_length: { min: 8, max: 42, mean: 21.4 },
          },
        },
      ],
    };

    renderWithQuery(
      <ProfileTab
        datasetId="ds-1"
        version={null}
        isLatestVersion={true}
        profile={profile}
        profileLoading={false}
        profileError={null}
        findings={[]}
        initialColumn={null}
        onRunProfile={() => {}}
        isRunningProfile={false}
        onOpenFindingsForColumn={() => {}}
      />,
    );

    expect(screen.getByText("Column #1")).toBeInTheDocument();
    await user.click(screen.getByText("email"));
    expect(screen.getByText("Column #2")).toBeInTheDocument();
    expect(screen.getByText("alice@example.com")).toBeInTheDocument();
  });
});

describe("FindingsTab filtering", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("filters rendered findings by search text", async () => {
    const user = userEvent.setup();
    const findings: FindingResponse[] = [
      {
        finding_id: "f-1",
        dataset_id: "ds-1",
        dataset_version_id: "ver-1",
        profile_id: "prof-1",
        kind: "missingness",
        severity: "high",
        column_name: "email",
        metric: "null_rate",
        value: 0.62,
        threshold: 0.5,
        description: "Column email has 62% null values.",
        details: {},
      },
      {
        finding_id: "f-2",
        dataset_id: "ds-1",
        dataset_version_id: "ver-1",
        profile_id: "prof-1",
        kind: "outlier",
        severity: "medium",
        column_name: "age",
        metric: "iqr_outlier_rate",
        value: 0.14,
        threshold: 0.05,
        description: "Column age contains extreme values.",
        details: {},
      },
    ];

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          items: findings,
          pagination: { page: 1, page_size: 200, total_items: 2, total_pages: 1 },
        }),
        { status: 200 },
      ),
    );

    renderWithQuery(
      <FindingsTab
        datasetId="ds-1"
        isLatestVersion={true}
        profileReady={true}
        initialColumnFilter={null}
        initialFindingId={null}
        onInspectColumn={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("Column email has 62% null values.")).toBeInTheDocument();
    });

    await user.type(screen.getByPlaceholderText("Filter findings"), "age");
    expect(
      screen.queryByText("Column email has 62% null values."),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Column age contains extreme values.")).toBeInTheDocument();
  });
});

describe("QualityScoreTab dual-confidence audit", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders score, grade, and distinct detection vs data-error confidences", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/score")) {
        return new Response(
          JSON.stringify({
            score_id: "score-1",
            dataset_id: "ds-1",
            dataset_version_id: "ver-1",
            profile_id: "prof-1",
            finding_count: 1,
            score: 82.4,
            grade: "B",
            formula_version: "task5-1.0",
            created_at: "2026-07-30T09:30:00Z",
            components: {
              by_kind: {
                missingness: {
                  count: 1,
                  penalty_total: 0.35,
                  penalty_normalized: 0.176,
                },
              },
              by_severity: {
                high: {
                  count: 1,
                  penalty_total: 0.35,
                  penalty_normalized: 0.176,
                },
              },
              by_column: {
                email: {
                  count: 1,
                  penalty_total: 0.35,
                  penalty_normalized: 0.176,
                },
              },
              overall_penalty_total: 0.35,
              overall_penalty_normalized: 0.176,
              column_count: 5,
              per_finding: [
                {
                  kind: "missingness",
                  severity: "high",
                  column_name: "email",
                  metric: "null_rate",
                  value: 0.62,
                  threshold: 0.5,
                  detection_confidence: 0.24,
                  data_error_confidence: 0.83,
                  penalty: 0.1494,
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          items: [],
          pagination: { page: 1, page_size: 50, total_items: 0, total_pages: 0 },
        }),
        { status: 200 },
      );
    });

    renderWithQuery(
      <QualityScoreTab
        datasetId="ds-1"
        versionId="ver-1"
        isLatestVersion={true}
        detectionsReady={true}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("82.40")).toBeInTheDocument();
    });
    expect(screen.getByLabelText("Quality grade B")).toBeInTheDocument();
    expect(screen.getByText("24%")).toBeInTheDocument();
    expect(screen.getByText("83%")).toBeInTheDocument();
  });
});

describe("RecommendationsTab preview-only guardrail", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps Apply disabled and shows deterministic validation dry-run impact", async () => {
    const user = userEvent.setup();
    const persistedValidations: unknown[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("/recommendations?") && (!init?.method || init.method === "GET")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                recommendation_id: "rec-1",
                dataset_id: "ds-1",
                profile_id: "prof-1",
                kind: "missingness_treatment",
                severity: "high",
                title: "Drop sparse column email",
                rationale: "Null rate exceeds threshold.",
                affected_columns: ["email"],
                supporting_finding_ids: ["find-1"],
                confidence: 0.72,
                priority: 31,
                operation: {
                  kind: "drop_column",
                  params: { column: "email", strategy: "drop" },
                  preview_only: true,
                },
                formula_version: "task8-1.0",
                components: {},
                created_at: "2026-07-30T11:00:00Z",
              },
            ],
            pagination: { page: 1, page_size: 50, total_items: 1, total_pages: 1 },
          }),
          { status: 200 },
        );
      }

      if (url.endsWith("/validate") && init?.method === "POST") {
        const created = {
          validation_id: "val-1",
          dataset_id: "ds-1",
          dataset_version_id: "ver-1",
          profile_id: "prof-1",
          recommendation_id: "rec-1",
          operation_kind: "drop_column",
          status: "valid",
          title: "Preview drop_column",
          rationale: "1 column would be removed.",
          impact: {
            affected_rows: null,
            affected_columns: ["email"],
            summary: "1 column would be removed; 0 unexpected side effects.",
            unexpected_side_effects: [],
          },
          components: {},
          formula_version: "task9-1.0",
          created_at: "2026-07-30T12:00:00Z",
        };
        persistedValidations.unshift(created);
        return new Response(JSON.stringify(created), { status: 201 });
      }

      if (url.endsWith("/apply") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            recommendation_id: "rec-1",
            validation_id: "val-1",
            dataset_id: "ds-1",
            previous_version_id: "ver-1",
            operation_kind: "drop_column",
            version: {
              id: "ver-2",
              version_number: 2,
              format: "csv",
              status: "stored",
              original_filename: "people.csv",
              media_type: "text/csv",
              size_bytes: 128,
              row_count: 10,
              column_count: 2,
              content_sha256: "abc123",
              created_at: "2026-07-30T12:05:00Z",
              columns: [],
            },
          }),
          { status: 201 },
        );
      }

      return new Response(
        JSON.stringify({
          items: persistedValidations,
          pagination: {
            page: 1,
            page_size: 20,
            total_items: persistedValidations.length,
            total_pages: persistedValidations.length > 0 ? 1 : 0,
          },
        }),
        { status: 200 },
      );
    });

    renderWithQuery(
      <RecommendationsTab
        datasetId="ds-1"
        latestVersionId="ver-1"
        isLatestVersion={true}
        detectionsReady={true}
        onInspectFinding={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getAllByText("Drop sparse column email").length).toBeGreaterThan(0);
    });

    expect(screen.getByRole("button", { name: /Apply transformation/i })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: /Validate impact/i }));

    await waitFor(() => {
      expect(
        screen.getByText("1 column would be removed; 0 unexpected side effects."),
      ).toBeInTheDocument();
    });

    const enabledApplyBtn = screen.getByRole("button", { name: /Apply transformation/i });
    expect(enabledApplyBtn).toBeEnabled();

    await user.click(enabledApplyBtn);
    await user.click(screen.getByRole("button", { name: /Confirm apply/i }));

    await waitFor(() => {
      expect(screen.getByText("Created v2")).toBeInTheDocument();
    });
  });

  it("shows Ask AI button after validation and forwards recommendation to AI tab", async () => {
    const user = userEvent.setup();
    const onDiscuss = vi.fn();

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/recommendations?")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                recommendation_id: "rec-1",
                dataset_id: "ds-1",
                profile_id: "prof-1",
                kind: "duplicate_removal",
                severity: "medium",
                title: "Drop duplicate rows",
                rationale: "Exact duplicates found.",
                affected_columns: [],
                supporting_finding_ids: [],
                confidence: 0.9,
                priority: 50,
                operation: { kind: "drop_duplicates", params: { scope: "exact_rows" }, preview_only: true },
                formula_version: "task8-1.0",
                components: {},
                created_at: "2026-12-06T10:00:00Z",
              },
            ],
            pagination: { page: 1, page_size: 50, total_items: 1, total_pages: 1 },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          items: [
            {
              validation_id: "val-1",
              dataset_id: "ds-1",
              dataset_version_id: "ver-1",
              profile_id: "prof-1",
              recommendation_id: "rec-1",
              operation_kind: "drop_duplicates",
              status: "valid",
              title: "Preview",
              rationale: "Removes 2 duplicate rows.",
              impact: {
                affected_rows: 2,
                affected_columns: [],
                summary: "Removes 2 duplicate rows.",
                unexpected_side_effects: [],
              },
              components: {},
              formula_version: "task9-1.0",
              created_at: "2026-12-06T10:01:00Z",
            },
          ],
          pagination: { page: 1, page_size: 20, total_items: 1, total_pages: 1 },
        }),
        { status: 200 },
      );
    });

    renderWithQuery(
      <RecommendationsTab
        datasetId="ds-1"
        latestVersionId="ver-1"
        isLatestVersion={true}
        detectionsReady={true}
        onInspectFinding={() => {}}
        onDiscussRecommendation={onDiscuss}
      />,
    );

    const askBtn = await screen.findByRole("button", { name: /Ask AI about this recommendation/i });
    await user.click(askBtn);
    expect(onDiscuss).toHaveBeenCalledTimes(1);
    expect(onDiscuss.mock.calls[0]?.[0]?.recommendation_id).toBe("rec-1");
  });

  it("shows read-only switch-to-latest banner when viewing an older version", async () => {
    const user = userEvent.setup();
    const onSwitchToLatest = vi.fn();

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/recommendations?") && !url.includes("/validations")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                recommendation_id: "rec-1",
                dataset_id: "ds-1",
                profile_id: "prof-1",
                kind: "duplicate_removal",
                severity: "high",
                title: "Drop duplicate rows",
                rationale: "Removes duplicate rows.",
                affected_columns: [],
                supporting_finding_ids: [],
                confidence: 0.9,
                priority: 80,
                operation: { kind: "drop_duplicates", params: {}, preview_only: true },
                formula_version: "task8-1.0",
                components: {},
                created_at: "2026-12-06T10:00:00Z",
              },
            ],
            pagination: { page: 1, page_size: 50, total_items: 1, total_pages: 1 },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          items: [
            {
              validation_id: "val-old",
              dataset_id: "ds-1",
              dataset_version_id: "ver-1",
              profile_id: "prof-1",
              recommendation_id: "rec-1",
              operation_kind: "drop_duplicates",
              status: "valid",
              title: "Preview",
              rationale: "Removes duplicate rows.",
              impact: {
                affected_rows: 2,
                affected_columns: [],
                summary: "Removes 2 duplicate rows.",
                unexpected_side_effects: [],
              },
              components: {},
              formula_version: "task9-1.0",
              created_at: "2026-12-06T10:01:00Z",
            },
          ],
          pagination: { page: 1, page_size: 20, total_items: 1, total_pages: 1 },
        }),
        { status: 200 },
      );
    });

    renderWithQuery(
      <RecommendationsTab
        datasetId="ds-1"
        activeVersionId="ver-1"
        activeProfileId="prof-1"
        latestVersionId="ver-2"
        latestVersionNumber={2}
        isLatestVersion={false}
        detectionsReady={true}
        onInspectFinding={() => {}}
        onSwitchToLatest={onSwitchToLatest}
      />,
    );

    const switchBtn = await screen.findByRole("button", { name: /Switch to latest/i });
    expect(
      await screen.findByText(/This preview ran on an earlier dataset version/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Validate impact/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Apply transformation/i })).toBeDisabled();
    await user.click(switchBtn);
    expect(onSwitchToLatest).toHaveBeenCalledTimes(1);
  });
});

describe("AgentChatPanel autoPrompt & context binding", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("creates a focused thread and automatically sends initial recommendation prompt", async () => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn();

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/agent/threads") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            thread_id: "th-1",
            dataset_id: "ds-1",
            dataset_version_id: "ver-1",
            focus_recommendation_id: "rec-1",
            title: "Review: Drop duplicates",
            provider_name: "gemini",
            model_name: "gemini-2.5-flash",
            created_at: "2026-12-06T10:00:00Z",
            updated_at: "2026-12-06T10:00:00Z",
            messages: [],
          }),
          { status: 201 },
        );
      }
      if (url.endsWith("/agent/threads/th-1/messages") && init?.method === "POST") {
        const userMsg = {
          message_id: "m-1",
          thread_id: "th-1",
          role: "user",
          content: "Explain Drop duplicates",
          tool_events: [],
          proposed_recommendation_ids: [],
          pending_action: null,
          created_at: "2026-12-06T10:00:01Z",
        };
        const botMsg = {
          message_id: "m-2",
          thread_id: "th-1",
          role: "assistant",
          content:
            "This removes 2 exact duplicate rows safely.\n\n- **Finding:** Clean `Code` column.\n\n| Code | Symbol |\n|---|---|\n| USD | $ |",
          tool_events: [{ name: "sample_dataset_rows", summary: "Sampled 10 rows from v1" }],
          proposed_recommendation_ids: [],
          pending_action: {
            recommendation_id: "rec-1",
            validation_id: "val-1",
            expected_version_id: "ver-1",
            title: "Drop duplicates",
            operation_kind: "drop_duplicates",
            summary: "Removes 2 duplicate rows.",
            affected_rows: 2,
          },
          created_at: "2026-12-06T10:00:02Z",
        };
        return new Response(
          JSON.stringify({
            thread: {
              thread_id: "th-1",
              dataset_id: "ds-1",
              dataset_version_id: "ver-1",
              focus_recommendation_id: "rec-1",
              title: "Review: Drop duplicates",
              provider_name: "gemini",
              model_name: "gemini-2.5-flash",
              created_at: "2026-12-06T10:00:00Z",
              updated_at: "2026-12-06T10:00:02Z",
              messages: [userMsg, botMsg],
            },
            user_message: userMsg,
            assistant_message: botMsg,
            updated_recommendations: [],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ messages: [] }), { status: 200 });
    });

    renderWithQuery(
      <AgentChatPanel
        datasetId="ds-1"
        datasetName="currencies"
        versionId="ver-1"
        versionNumber={1}
        focusRecommendationId="rec-1"
        focusRecommendationTitle="Drop duplicates"
        autoPrompt="Explain Drop duplicates"
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByText("This removes 2 exact duplicate rows safely."),
      ).toBeInTheDocument();
    });
    expect(screen.getByText("Finding:").tagName).toBe("STRONG");
    expect(screen.getAllByText("Code")[0]?.closest("code")).not.toBeNull();
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.getByText("USD")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Confirm & apply/i })).toBeInTheDocument();
  });

  it("resets to an empty chat when controlled threadId returns to null", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : "";
      if (url.endsWith("/agent/threads")) {
        return new Response(
          JSON.stringify({
            thread_id: "th-new",
            dataset_id: "ds-1",
            dataset_version_id: "ver-1",
            focus_recommendation_id: null,
            title: "orders assistant",
            provider_name: "gemini",
            model_name: "gemini-3.5-flash-lite",
            created_at: "2026-12-10T00:00:00Z",
            updated_at: "2026-12-10T00:00:00Z",
            messages: [],
          }),
          { status: 201 },
        );
      }
      if (url.endsWith("/agent/threads/th-new/messages")) {
        const userMsg = {
          message_id: "m-1",
          thread_id: "th-new",
          role: "user",
          content: "First question",
          tool_events: [],
          proposed_recommendation_ids: [],
          pending_action: null,
          created_at: "2026-12-10T00:00:01Z",
        };
        const botMsg = {
          message_id: "m-2",
          thread_id: "th-new",
          role: "assistant",
          content: "First reply",
          tool_events: [],
          proposed_recommendation_ids: [],
          pending_action: null,
          created_at: "2026-12-10T00:00:02Z",
        };
        return new Response(
          JSON.stringify({
            thread: {
              thread_id: "th-new",
              dataset_id: "ds-1",
              dataset_version_id: "ver-1",
              focus_recommendation_id: null,
              title: "orders assistant",
              provider_name: "gemini",
              model_name: "gemini-3.5-flash-lite",
              created_at: "2026-12-10T00:00:00Z",
              updated_at: "2026-12-10T00:00:02Z",
              messages: [userMsg, botMsg],
            },
            user_message: userMsg,
            assistant_message: botMsg,
            updated_recommendations: [],
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 404 });
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const renderPanel = (threadId: string | null, onThreadChange?: (id: string) => void) => (
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <AgentChatPanel
            datasetId="ds-1"
            datasetName="orders"
            versionId="ver-1"
            versionNumber={1}
            threadId={threadId}
            onThreadChange={onThreadChange}
          />
        </MemoryRouter>
      </QueryClientProvider>
    );

    const view = render(
      renderPanel(null, (id) => view.rerender(renderPanel(id))),
    );
    const textbox = screen.getByRole("textbox");
    await user.type(textbox, "First question");
    await user.click(screen.getByRole("button", { name: /Send/i }));

    await waitFor(() => {
      expect(screen.getByText("First reply")).toBeInTheDocument();
    });

    // Clicking New chat sets threadId back from "th-new" to null.
    view.rerender(renderPanel(null));
    await waitFor(() => {
      expect(screen.queryByText("First reply")).not.toBeInTheDocument();
    });
  });
});

describe("AuthPage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("submits login credentials and switches to account creation", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : "";
      if (url.endsWith("/auth/login")) {
        return new Response(
          JSON.stringify({
            id: "u-1",
            email: "alice@example.com",
            name: "Alice",
            created_at: "2026-12-07T00:00:00Z",
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/auth/register")) {
        return new Response(
          JSON.stringify({
            id: "u-2",
            email: "bob@example.com",
            name: "Bob",
            created_at: "2026-12-07T00:00:00Z",
          }),
          { status: 201 },
        );
      }
      return new Response("{}", { status: 404 });
    });

    renderWithQuery(<AuthPage />);

    await user.type(screen.getByLabelText("Email"), "alice@example.com");
    await user.type(screen.getByLabelText("Password"), "password-123");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        "/api/auth/login",
        expect.objectContaining({
          method: "POST",
          credentials: "include",
        }),
      );
    });

    await user.click(screen.getByRole("tab", { name: "Create account" }));
    await user.type(screen.getByLabelText("Name"), "Bob");
    await user.clear(screen.getByLabelText("Email"));
    await user.type(screen.getByLabelText("Email"), "bob@example.com");
    await user.clear(screen.getByLabelText("Password"));
    await user.type(screen.getByLabelText("Password"), "password-456");
    await user.click(screen.getByRole("button", { name: "Create account" }));

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        "/api/auth/register",
        expect.objectContaining({
          method: "POST",
          credentials: "include",
        }),
      );
    });
  });
});

describe("SpotArtwork & AnimatedTraySprite", () => {
  it("renders the animated pixel tray sprite at exact integer scale", () => {
    render(<AnimatedTraySprite scale={2} />);
    const sprite = screen.getByRole("img", {
      name: /animated isometric pixel illustration/i,
    });
    expect(sprite).toHaveStyle({
      width: "310px",
      height: "238px",
    });
  });

  it("renders animated drafting SVG artwork and integrates cleanly with EmptyState", () => {
    render(
      <EmptyState
        icon={Database}
        illustration="drafting-gauge"
        title="Findings required"
        description="Run detectors first."
      />,
    );
    expect(screen.getByText("Findings required")).toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: /analog calibration gauge/i }),
    ).toBeInTheDocument();

    render(<SpotArtwork variant="animated-tray" scale={1} />);
    expect(
      screen.getByRole("img", {
        name: /animated isometric pixel illustration/i,
      }),
    ).toHaveStyle({ width: "155px", height: "119px" });

    render(<SpotArtwork variant="drafting-folio" />);
    render(<SpotArtwork variant="drafting-intake" />);
    render(<SpotArtwork variant="drafting-chronograph" />);
    render(<SpotArtwork variant="drafting-blueprint" />);
    render(<SpotArtwork variant="drafting-clean" />);
    render(<SpotArtwork variant="drafting-tray" />);
    expect(screen.getByRole("img", { name: /optical inspection loupe/i })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /archival intake tray/i })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /mechanical laboratory chronograph/i })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /set-square triangle/i })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /emerald inspection seal/i })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /sliding cobalt caliper/i })).toBeInTheDocument();
  });
});

describe("VersionsDriftTab Changes & Diff + Synchronized Ordering", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders row/cell changes & transitions and requests synchronized sort_by on side-by-side rows", async () => {
    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      requestedUrls.push(url);

      if (url.includes("/versions/diff")) {
        return new Response(
          JSON.stringify({
            dataset_id: "ds-1",
            base_version_id: "ver-1",
            target_version_id: "ver-2",
            mode: "keyed",
            key_columns: ["id"],
            suggested_key_columns: ["id"],
            base_columns: ["id", "city"],
            target_columns: ["id", "city"],
            shared_columns: ["id", "city"],
            summary: {
              base_rows: 2,
              target_rows: 2,
              row_delta: 0,
              added_rows: 1,
              removed_rows: 1,
              modified_rows: 1,
              unchanged_rows: 0,
              changed_cells: 1,
              sampled: false,
              sample_limit: 25000,
            },
            column_changes: [
              {
                column: "city",
                change_type: "shared",
                base_dtype: "String",
                target_dtype: "String",
                nulls_base: 0,
                nulls_target: 0,
                nulls_delta: 0,
                distinct_base: 2,
                distinct_target: 2,
                modified_cells_count: 1,
                top_transitions: [{ from_value: "paris", to_value: "Paris", count: 1 }],
              },
            ],
            findings_delta: {
              resolved_count: 1,
              introduced_count: 0,
              persisting_count: 0,
              items: [],
            },
            rows: [
              {
                status: "modified",
                key: { id: 1 },
                base_row_index: 0,
                target_row_index: 0,
                changed_columns: ["city"],
                cell_diffs: { city: { before: "paris", after: "Paris" } },
                base_row: { id: 1, city: "paris" },
                target_row: { id: 1, city: "Paris" },
              },
            ],
            pagination: { page: 1, page_size: 25, total_items: 1, total_pages: 1 },
          }),
          { status: 200 },
        );
      }

      if (url.includes("/rows")) {
        return new Response(
          JSON.stringify({
            dataset_id: "ds-1",
            version_id: url.includes("ver-2") ? "ver-2" : "ver-1",
            columns: ["id", "city"],
            rows: [{ id: 1, city: url.includes("ver-2") ? "Paris" : "paris" }],
            pagination: { page: 1, page_size: 25, total_items: 2, total_pages: 1 },
          }),
          { status: 200 },
        );
      }

      if (url.endsWith("/versions?page=1&page_size=100")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: "ver-2",
                version_number: 2,
                format: "csv",
                status: "stored",
                original_filename: "cities.csv",
                media_type: "text/csv",
                size_bytes: 64,
                row_count: 2,
                column_count: 2,
                content_sha256: "b".repeat(64),
                created_at: "2026-08-01T10:00:00Z",
                columns: [
                  { name: "id", ordinal_position: 1, physical_type: "Int64", logical_type: "integer", nullable: false },
                  { name: "city", ordinal_position: 2, physical_type: "String", logical_type: "string", nullable: false },
                ],
              },
              {
                id: "ver-1",
                version_number: 1,
                format: "csv",
                status: "stored",
                original_filename: "cities.csv",
                media_type: "text/csv",
                size_bytes: 64,
                row_count: 2,
                column_count: 2,
                content_sha256: "a".repeat(64),
                created_at: "2026-08-01T09:00:00Z",
                columns: [
                  { name: "id", ordinal_position: 1, physical_type: "Int64", logical_type: "integer", nullable: false },
                  { name: "city", ordinal_position: 2, physical_type: "String", logical_type: "string", nullable: false },
                ],
              },
            ],
            pagination: { page: 1, page_size: 100, total_items: 2, total_pages: 1 },
          }),
          { status: 200 },
        );
      }

      if (url.includes("/lineage")) {
        return new Response(JSON.stringify({ dataset_id: "ds-1", edges: [] }), { status: 200 });
      }
      if (url.includes("/comparisons")) {
        return new Response(
          JSON.stringify({ items: [], pagination: { page: 1, page_size: 50, total_items: 0, total_pages: 0 } }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ error: { code: "not_found", message: "missing" } }), { status: 404 });
    });

    const user = userEvent.setup();
    renderWithQuery(<VersionsDriftTab datasetId="ds-1" />);

    await waitFor(() => {
      expect(screen.getByText(/Column change breakdown & value transitions/i)).toBeInTheDocument();
    });
    expect(screen.getByText("-1 fixed")).toBeInTheDocument();
    expect(screen.getAllByText("paris").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("Paris").length).toBeGreaterThanOrEqual(1);

    await user.click(screen.getByRole("button", { name: "Datasets side-by-side" }));
    await waitFor(() => {
      expect(
        requestedUrls.some((u) => u.includes("/rows") && u.includes("sort_by=id")),
      ).toBe(true);
    });
  });

  it("supports Rule-based vs AI selection, large-file warning, cancel button, and pressed state during Run analysis", async () => {
    const requestedPosts: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (init?.method === "POST" && url.includes("/recommendations")) {
        requestedPosts.push(url);
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        });
      }
      return new Response(
        JSON.stringify({
          items: [],
          pagination: { page: 1, page_size: 50, total_items: 0, total_pages: 0 },
        }),
        { status: 200 },
      );
    });

    const user = userEvent.setup();
    const { rerender } = renderWithQuery(
      <RecommendationsTab
        datasetId="ds-1"
        activeVersionId="ver-1"
        activeProfileId="prof-1"
        latestVersionId="ver-1"
        isLatestVersion
        detectionsReady
        isLargeDataset
        datasetSummary={{ rowCount: 100000, sizeBytes: 18 * 1024 * 1024 }}
        onInspectFinding={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText(/Very large file/i)).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /Rule-based recommendations/i }));
    await user.click(screen.getByRole("button", { name: /Run recommendations/i }));
    await waitFor(() => {
      expect(
        requestedPosts.some((u) => u.includes("/recommendations?mode=rules")),
      ).toBe(true);
    });

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(screen.getByText(/Recommendation generation canceled/i)).toBeInTheDocument();
    });

    rerender(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <RecommendationsTab
            datasetId="ds-1"
            activeVersionId="ver-1"
            activeProfileId="prof-1"
            latestVersionId="ver-1"
            isLatestVersion
            detectionsReady
            isAnalysisRunning
            onInspectFinding={() => {}}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      const pressedBtns = screen.getAllByRole("button", { name: /Analysis running/i });
      expect(pressedBtns.length).toBeGreaterThanOrEqual(1);
      expect(pressedBtns[0]).toBeDisabled();
      expect(pressedBtns[0]).toHaveAttribute("aria-pressed", "true");
    });
  });
});

describe("Upload filename reset, collapsed logo expand, and dataset rename", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("updates dataset name when switching selected files unless manually edited", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          max_datasets_per_user: 5,
          max_upload_size_bytes: 50_000_000,
          dataset_retention_hours: 48,
          agent_max_messages_per_thread: 6,
          agent_thread_rate_limit_capacity: 3,
          agent_thread_rate_limit_window_seconds: 900,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const { container } = renderWithQuery(
      <UploadDatasetModal open onOpenChange={() => {}} />,
    );
    const fileInput = document.body.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).toBeTruthy();

    await user.upload(
      fileInput,
      new File(["a,b\n1,2\n"], "first_file.csv", { type: "text/csv" }),
    );
    const nameInput = screen.getByLabelText("Dataset name") as HTMLInputElement;
    expect(nameInput.value).toBe("first_file");

    await user.upload(
      fileInput,
      new File(["x,y\n3,4\n"], "second_file.csv", { type: "text/csv" }),
    );
    expect(nameInput.value).toBe("second_file");

    await user.clear(nameInput);
    await user.type(nameInput, "Custom Name");
    await user.upload(
      fileInput,
      new File(["p,q\n5,6\n"], "third_file.csv", { type: "text/csv" }),
    );
    expect(nameInput.value).toBe("Custom Name");
    void container;
  });

  it("expands collapsed sidebar when clicking the top logo/arrow control", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({ id: "u1", email: "a@b.com", name: "Ada" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    renderWithQuery(
      <AppShell>
        <div>Body</div>
      </AppShell>,
    );

    await user.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    const expandBtn = screen.getByRole("button", { name: "Expand sidebar" });
    expect(expandBtn).toBeInTheDocument();

    await user.click(expandBtn);
    expect(screen.getByRole("button", { name: "Collapse sidebar" })).toBeInTheDocument();
  });

  it("renames a dataset inline in the catalog via PATCH", async () => {
    const user = userEvent.setup();
    let currentName = "old_orders";
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/datasets/ds-9") && init?.method === "PATCH") {
        const parsed = JSON.parse(String(init.body ?? "{}"));
        currentName = parsed.name;
        return new Response(
          JSON.stringify({
            id: "ds-9",
            name: currentName,
            description: null,
            created_at: "2026-12-13T10:00:00Z",
            updated_at: "2026-12-13T12:00:00Z",
            current_version: {
              id: "v1",
              version_number: 1,
              format: "csv",
              status: "stored",
              original_filename: `${currentName}.csv`,
              media_type: "text/csv",
              size_bytes: 100,
              row_count: 5,
              column_count: 2,
              content_sha256: "a".repeat(64),
              created_at: "2026-12-13T10:00:00Z",
              columns: [],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          items: [
            {
              id: "ds-9",
              name: currentName,
              description: null,
              created_at: "2026-12-13T10:00:00Z",
              updated_at: "2026-12-13T10:00:00Z",
              current_version: {
                id: "v1",
                version_number: 1,
                format: "csv",
                status: "stored",
                original_filename: `${currentName}.csv`,
                media_type: "text/csv",
                size_bytes: 100,
                row_count: 5,
                column_count: 2,
                content_sha256: "a".repeat(64),
                created_at: "2026-12-13T10:00:00Z",
                columns: [],
              },
            },
          ],
          pagination: { page: 1, page_size: 50, total_items: 1, total_pages: 1 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    renderWithQuery(<DatasetsCatalogPage />);
    expect(await screen.findByText("old_orders")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Rename old_orders" }));
    const renameInput = screen.getByLabelText("New name for old_orders");
    await user.clear(renameInput);
    await user.type(renameInput, "fresh_orders");
    await user.click(screen.getByRole("button", { name: "Save dataset name" }));

    expect(await screen.findByText("fresh_orders")).toBeInTheDocument();
  });

  it("reuses an existing recommendation thread without creating duplicate chats", async () => {
    const postUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (init?.method === "POST") {
        postUrls.push(url);
      }
      if (url.includes("/interpretations")) {
        return new Response(
          JSON.stringify({
            items: [],
            pagination: { page: 1, page_size: 20, total_items: 0, total_pages: 0 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/agent/threads?dataset_id=ds-1") || url.includes("/agent/threads?dataset_id=ds-1")) {
        return new Response(
          JSON.stringify([
            {
              thread_id: "thread-rec-1",
              dataset_id: "ds-1",
              dataset_version_id: "ver-1",
              focus_recommendation_id: "rec-1",
              title: "Review: Existing rec thread",
              provider_name: "gemini",
              model_name: "gemini-3.5-flash-lite",
              created_at: "2026-12-13T10:00:00Z",
              updated_at: "2026-12-13T10:01:00Z",
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/agent/threads/thread-rec-1")) {
        return new Response(
          JSON.stringify({
            thread_id: "thread-rec-1",
            dataset_id: "ds-1",
            dataset_version_id: "ver-1",
            focus_recommendation_id: "rec-1",
            title: "Review: Existing rec thread",
            provider_name: "gemini",
            model_name: "gemini-3.5-flash-lite",
            created_at: "2026-12-13T10:00:00Z",
            updated_at: "2026-12-13T10:01:00Z",
            messages: [
              {
                message_id: "m1",
                thread_id: "thread-rec-1",
                role: "user",
                content: "Explain rec-1",
                tool_events: [],
                proposed_recommendation_ids: [],
                pending_action: null,
                created_at: "2026-12-13T10:00:00Z",
              },
              {
                message_id: "m2",
                thread_id: "thread-rec-1",
                role: "assistant",
                content: "Existing explanation ready.",
                tool_events: [],
                proposed_recommendation_ids: [],
                pending_action: null,
                created_at: "2026-12-13T10:01:00Z",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    const consumed = vi.fn();
    renderWithQuery(
      <AIReasoningTab
        datasetId="ds-1"
        datasetName="full_aligned"
        versionId="ver-1"
        activeProfileId="prof-1"
        detectionsReady
        findings={[]}
        focusRecommendationId="rec-1"
        autoPrompt='Explain recommendation "rec-1"'
        onAutoPromptConsumed={consumed}
        onInspectFinding={() => {}}
      />,
    );

    expect(await screen.findByText("Existing explanation ready.")).toBeInTheDocument();
    expect(postUrls).toEqual([]);
    expect(consumed).toHaveBeenCalled();
  });
});

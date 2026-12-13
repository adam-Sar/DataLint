import { useMemo, useState } from "react";
import { Gauge, Play } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  isNotReadyConflict,
  useDatasetMutations,
  useDatasetScore,
  useScoreHistory,
} from "@/api/hooks";
import { GradeBadge, SeverityBadge } from "@/components/common/DomainBadges";
import { EmptyState } from "@/components/common/EmptyState";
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
import { cn, formatNumber, formatPercent, formatTimestamp } from "@/lib/utils";

interface QualityScoreTabProps {
  datasetId: string;
  versionId: string;
  isLatestVersion: boolean;
  detectionsReady: boolean;
}

export default function QualityScoreTab({
  datasetId,
  versionId,
  isLatestVersion,
  detectionsReady,
}: QualityScoreTabProps) {
  const [breakdownMode, setBreakdownMode] = useState<"by_kind" | "by_column">(
    "by_kind",
  );
  const scoreQuery = useDatasetScore(datasetId, versionId, isLatestVersion);
  const historyQuery = useScoreHistory(datasetId);
  const { runScore } = useDatasetMutations(datasetId);

  const score = scoreQuery.data;
  const notScoredYet = isNotReadyConflict(scoreQuery.error);

  const breakdownData = useMemo(() => {
    if (!score) return [];
    const source =
      breakdownMode === "by_kind"
        ? score.components.by_kind
        : score.components.by_column;
    return Object.entries(source)
      .map(([name, bucket]) => ({
        name,
        penalty: Number((bucket.penalty_normalized * 100).toFixed(2)),
        count: bucket.count,
      }))
      .sort((a, b) => b.penalty - a.penalty)
      .slice(0, 12);
  }, [score, breakdownMode]);

  const trendData = useMemo(() => {
    const items = historyQuery.data?.items ?? [];
    return [...items]
      .reverse()
      .map((item, idx) => ({
        run: `#${idx + 1}`,
        score: item.score,
        grade: item.grade,
        createdAt: formatTimestamp(item.created_at),
      }));
  }, [historyQuery.data?.items]);

  if (scoreQuery.isLoading) {
    return (
      <div className="h-64 rounded-[var(--radius-card)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 text-[13px] text-[var(--text-muted)]">
        Loading quality score...
      </div>
    );
  }

  if (scoreQuery.error && !notScoredYet) {
    return <ErrorBanner error={scoreQuery.error} title="Could not load quality score" />;
  }

  if (notScoredYet || !score) {
    return (
      <div className="space-y-4">
        {runScore.isError && (
          <ErrorBanner error={runScore.error} title="Score calculation failed" />
        )}
        <EmptyState
          icon={Gauge}
          illustration="drafting-gauge"
          title={
            detectionsReady
              ? "No quality score yet"
              : "Findings required"
          }
          description={
            detectionsReady
              ? "Compute a 0–100 score and A–F grade from the current findings."
              : "Run detectors on the Findings tab first."
          }
          actionLabel={detectionsReady && isLatestVersion ? "Compute quality score" : undefined}
          onAction={detectionsReady && isLatestVersion ? () => runScore.mutate() : undefined}
          actionDisabled={runScore.isPending}
        />
      </div>
    );
  }

  const columnCount = Object.keys(score.components.by_column).length;

  return (
    <div className="space-y-5">
      {runScore.isError && (
        <ErrorBanner error={runScore.error} title="Score recalculation failed" />
      )}

      {/* Top Hero + Stat Cards (numbers only, no sparklines inside stat cards) */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <Card className="lg:col-span-5 p-5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <GradeBadge grade={score.grade} size="lg" />
            <div>
              <div className="text-[12px] font-medium text-[var(--text-muted)]">
                Quality score
              </div>
              <div className="mt-0.5 flex items-baseline gap-1.5">
                <span className="font-mono text-[32px] font-medium leading-none tabular-nums text-[var(--text-primary)]">
                  {score.score.toFixed(2)}
                </span>
                <span className="font-mono text-[13px] text-[var(--text-muted)]">
                  / 100
                </span>
              </div>
              <div className="mt-1.5 flex items-center gap-2 text-[12px] text-[var(--text-secondary)]">
                <code className="rounded-[var(--radius-tag)] bg-[var(--bg-raised)] px-1.5 py-0.5 font-mono text-[11px]">
                  {score.formula_version}
                </code>
                <span>{formatTimestamp(score.created_at)}</span>
              </div>
            </div>
          </div>

          {isLatestVersion && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => runScore.mutate()}
              disabled={runScore.isPending}
            >
              <Play className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>{runScore.isPending ? "Scoring..." : "Recalculate"}</span>
            </Button>
          )}
        </Card>

        <Card className="lg:col-span-7 grid grid-cols-3 divide-x divide-[var(--border-hairline)]">
          <div className="p-5">
            <div className="text-[12px] text-[var(--text-muted)]">
              Findings evaluated
            </div>
            <div className="mt-2 font-mono text-[26px] font-medium leading-none tabular-nums">
              {formatNumber(score.finding_count)}
            </div>
            <div className="mt-1.5 text-[12px] text-[var(--text-secondary)]">
              Across {score.components.column_count} columns
            </div>
          </div>

          <div className="p-5">
            <div className="text-[12px] text-[var(--text-muted)]">
              Normalized penalty
            </div>
            <div className="mt-2 font-mono text-[26px] font-medium leading-none tabular-nums">
              {formatPercent(score.components.overall_penalty_normalized)}
            </div>
            <div className="mt-1.5 font-mono text-[12px] text-[var(--text-secondary)] tabular-nums">
              Raw sum {score.components.overall_penalty_total.toFixed(3)}
            </div>
          </div>

          <div className="p-5">
            <div className="text-[12px] text-[var(--text-muted)]">
              Penalized columns
            </div>
            <div className="mt-2 font-mono text-[26px] font-medium leading-none tabular-nums">
              {formatNumber(columnCount)}
            </div>
            <div className="mt-1.5 text-[12px] text-[var(--text-secondary)]">
              With active penalties
            </div>
          </div>
        </Card>
      </div>

      {/* Main Chart + Trend (varied widths, single accent color) */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <Card className="lg:col-span-8">
          <CardHeader className="py-3.5">
            <CardTitle>Penalty contribution (%)</CardTitle>
            <div className="inline-flex rounded-[var(--radius-control)] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-0.5">
              {(
                [
                  ["by_kind", "By detector"],
                  ["by_column", "By column"],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setBreakdownMode(mode)}
                  className={cn(
                    "rounded-[6px] px-2.5 py-1 text-[12px] font-medium cursor-pointer",
                    breakdownMode === mode
                      ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          </CardHeader>
          <CardContent>
            {breakdownData.length === 0 ? (
              <div className="py-12 text-center text-[13px] text-[var(--text-muted)]">
                No penalties recorded - dataset scored 100.
              </div>
            ) : (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={breakdownData}
                    layout="vertical"
                    margin={{ top: 4, right: 20, left: 20, bottom: 4 }}
                  >
                    <CartesianGrid
                      stroke="rgba(15, 23, 42, 0.06)"
                      horizontal={false}
                    />
                    <XAxis
                      type="number"
                      tick={{ fontSize: 11, fill: "#64748b" }}
                      tickFormatter={(v) => `${v}%`}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      type="category"
                      dataKey="name"
                      width={120}
                      tick={{ fontSize: 12, fill: "#334155" }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <RechartsTooltip
                      formatter={(val: number) => [`${val}%`, "Normalized penalty"]}
                      contentStyle={{
                        backgroundColor: "#ffffff",
                        border: "1px solid rgba(15, 23, 42, 0.12)",
                        borderRadius: "8px",
                        fontSize: "12px",
                      }}
                    />
                    <Bar dataKey="penalty" radius={[0, 4, 4, 0]} barSize={18}>
                      {breakdownData.map((entry, idx) => (
                        <Cell
                          key={entry.name}
                          fill={idx === 0 ? "#1d4ed8" : "#94a3b8"}
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-4">
          <CardHeader className="py-3.5">
            <CardTitle>Score run history</CardTitle>
            <span className="font-mono text-[12px] text-[var(--text-muted)] tabular-nums">
              {trendData.length} runs
            </span>
          </CardHeader>
          <CardContent>
            {trendData.length < 2 ? (
              <div className="py-12 text-center text-[13px] text-[var(--text-muted)]">
                Run scoring at least twice across updates to plot score progression.
              </div>
            ) : (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart
                    data={trendData}
                    margin={{ top: 8, right: 12, left: -16, bottom: 4 }}
                  >
                    <CartesianGrid stroke="rgba(15, 23, 42, 0.06)" />
                    <XAxis
                      dataKey="run"
                      tick={{ fontSize: 11, fill: "#64748b" }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      domain={[0, 100]}
                      tick={{ fontSize: 11, fill: "#64748b" }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <RechartsTooltip
                      formatter={(val: number) => [`${val.toFixed(2)}`, "Score"]}
                      contentStyle={{
                        backgroundColor: "#ffffff",
                        border: "1px solid rgba(15, 23, 42, 0.12)",
                        borderRadius: "8px",
                        fontSize: "12px",
                      }}
                    />
                    <Line
                      type="monotone"
                      dataKey="score"
                      stroke="#1d4ed8"
                      strokeWidth={2}
                      dot={{ r: 3, fill: "#1d4ed8" }}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Dual-Confidence Per-Finding Audit */}
      <Card className="overflow-hidden">
        <CardHeader className="py-3.5">
          <div>
            <CardTitle>Penalty breakdown</CardTitle>
            <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
              Detection confidence measures signal strength; error confidence estimates defect likelihood.
            </p>
          </div>
          <Badge variant="neutral">
            {score.components.per_finding.length} items
          </Badge>
        </CardHeader>
        {score.components.per_finding.length === 0 ? (
          <div className="p-8 text-center text-[13px] text-[var(--text-muted)]">
            No finding penalties applied.
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Severity</TableHead>
                <TableHead>Detector</TableHead>
                <TableHead>Column</TableHead>
                <TableHead className="text-right">Observed / Threshold</TableHead>
                <TableHead className="text-right">Detection conf.</TableHead>
                <TableHead className="text-right">Data-error conf.</TableHead>
                <TableHead className="text-right">Penalty</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {score.components.per_finding.map((item, idx) => (
                <TableRow key={`${item.kind}-${item.column_name ?? "table"}-${idx}`}>
                  <TableCell>
                    <SeverityBadge severity={item.severity} />
                  </TableCell>
                  <TableCell>
                    <Badge variant="neutral">{item.kind}</Badge>
                  </TableCell>
                  <TableCell className="font-mono text-[12px]">
                    {item.column_name ?? "Table-level"}
                  </TableCell>
                  <TableCell className="text-right font-mono text-[12px] tabular-nums text-[var(--text-secondary)]">
                    {formatNumber(item.value, 3)} / {formatNumber(item.threshold, 3)}
                  </TableCell>
                  <TableCell className="text-right font-mono text-[12px] tabular-nums">
                    {formatPercent(item.detection_confidence, 0)}
                  </TableCell>
                  <TableCell className="text-right font-mono text-[12px] tabular-nums">
                    {formatPercent(item.data_error_confidence, 0)}
                  </TableCell>
                  <TableCell className="text-right font-mono text-[12px] font-medium tabular-nums">
                    {item.penalty.toFixed(4)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
    </div>
  );
}

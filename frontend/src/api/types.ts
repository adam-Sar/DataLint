/**
 * Public API contracts matching backend/app/schemas/*.py.
 */

export interface Pagination {
  page: number;
  page_size: number;
  total_items: number;
  total_pages: number;
}

export interface ApiErrorDetail {
  code: string;
  message: string;
  details: Record<string, unknown> | unknown[] | null;
  request_id: string;
}

export interface ApiErrorEnvelope {
  error: ApiErrorDetail;
}

/* Health & Ops */
export interface HealthResponse {
  status: string;
  service: string;
  version: string;
  environment: string;
  timestamp: string;
}

export interface ReadinessResponse {
  status: string;
  checks: {
    database: string;
  };
  timestamp: string;
}

export interface LimitsPayload {
  rate_limit_capacity: number;
  rate_limit_window_seconds: number;
  max_request_bytes: number;
  max_upload_size_bytes: number;
  request_budget_ms: number;
  metrics_buffer_capacity: number;
}

export interface MetricObservation {
  method: string;
  path: string;
  status_code: number;
  duration_ms: number;
  observed_at: number;
  request_id: string | null;
}

export interface MetricsSummary {
  total_requests: number;
  average_ms: number;
  min_ms: number;
  max_ms: number;
  by_status: Record<string, number>;
  by_path: Record<string, number>;
}

export interface MetricsPayload {
  capacity: number;
  size: number;
  summary: MetricsSummary;
  recent: MetricObservation[];
}

/* Datasets */
export type DatasetFormat = "csv" | "parquet";
export type DatasetVersionStatus = string;
export type LogicalDataType =
  | "integer"
  | "float"
  | "string"
  | "boolean"
  | "date"
  | "datetime"
  | "unknown"
  | string;

export interface DatasetColumnResponse {
  name: string;
  ordinal_position: number;
  physical_type: string;
  logical_type: LogicalDataType;
  nullable: boolean | null;
}

export interface DatasetVersionResponse {
  id: string;
  version_number: number;
  format: DatasetFormat;
  status: DatasetVersionStatus;
  original_filename: string;
  media_type: string | null;
  size_bytes: number;
  row_count: number;
  column_count: number;
  content_sha256: string;
  created_at: string;
  columns: DatasetColumnResponse[];
}

export interface DatasetResponse {
  id: string;
  name: string;
  description: string | null;
  created_at: string;
  updated_at: string;
  current_version: DatasetVersionResponse | null;
}

export interface DatasetUpdateRequest {
  name: string;
  description?: string | null;
}

export interface DatasetListResponse {
  items: DatasetResponse[];
  pagination: Pagination;
}

export interface DatasetVersionListResponse {
  items: DatasetVersionResponse[];
  pagination: Pagination;
}

export interface DatasetRowsPreviewResponse {
  dataset_id: string;
  version_id: string;
  version_number: number;
  columns: string[];
  rows: Array<Record<string, unknown>>;
  pagination: Pagination;
}

/* Profiles */
export type ColumnSamplingFlag = "full" | "sampled";

export interface TopValueResponse {
  value: string;
  count: number;
  frequency: number;
}

export interface NumericMetricsResponse {
  min: number | null;
  max: number | null;
  mean: number | null;
  median: number | null;
  std: number | null;
  sum: number | null;
}

export interface TemporalMetricsResponse {
  min: string | null;
  max: string | null;
}

export interface StringLengthMetricsResponse {
  min: number | null;
  max: number | null;
  mean: number | null;
}

export interface ColumnProfileMetricsResponse {
  physical_type: string;
  sample_size: number;
  non_null_count: number;
  null_count: number;
  null_rate: number;
  distinct_count: number;
  distinct_rate: number;
  top_values: TopValueResponse[];
  numeric: NumericMetricsResponse;
  temporal: TemporalMetricsResponse;
  string_length: StringLengthMetricsResponse;
}

export interface ColumnProfileResponse {
  name: string;
  ordinal_position: number;
  metrics: ColumnProfileMetricsResponse;
}

export interface DatasetProfileResponse {
  profile_id: string;
  dataset_id: string;
  dataset_version_id: string;
  sample_size: number;
  sampled: ColumnSamplingFlag;
  started_at: string;
  completed_at: string;
  duration_ms: number;
  columns: ColumnProfileResponse[];
}

export interface DatasetProfileListResponse {
  items: DatasetProfileResponse[];
  pagination: Pagination;
}

/* Findings */
export type FindingKind =
  | "missingness"
  | "duplicates"
  | "invalid_values"
  | "outlier"
  | "cardinality";

export type FindingSeverity = "info" | "low" | "medium" | "high" | "critical";

export interface FindingResponse {
  finding_id: string;
  dataset_id: string;
  dataset_version_id: string;
  profile_id: string;
  kind: FindingKind;
  severity: FindingSeverity;
  column_name: string | null;
  metric: string;
  value: number;
  threshold: number;
  description: string;
  details: Record<string, unknown>;
}

export interface FindingListResponse {
  items: FindingResponse[];
  pagination: Pagination;
}

export interface DetectionRunResponse {
  dataset_id: string;
  profile_id: string;
  finding_count: number;
  findings: FindingResponse[];
}

/* Quality Scores */
export type QualityGrade = "A" | "B" | "C" | "D" | "F";

export interface ScoreComponentBucket {
  count: number;
  penalty_total: number;
  penalty_normalized: number;
}

export interface PerFindingScore {
  kind: FindingKind;
  severity: FindingSeverity;
  column_name: string | null;
  metric: string;
  value: number;
  threshold: number;
  detection_confidence: number;
  data_error_confidence: number;
  penalty: number;
}

export interface ScoreComponents {
  by_kind: Record<string, ScoreComponentBucket>;
  by_severity: Record<string, ScoreComponentBucket>;
  by_column: Record<string, ScoreComponentBucket>;
  overall_penalty_total: number;
  overall_penalty_normalized: number;
  column_count: number;
  per_finding: PerFindingScore[];
}

export interface QualityScoreResponse {
  score_id: string;
  dataset_id: string;
  dataset_version_id: string;
  profile_id: string;
  finding_count: number;
  score: number;
  grade: QualityGrade;
  formula_version: string;
  components: ScoreComponents;
  created_at: string;
}

export interface QualityScoreListResponse {
  items: QualityScoreResponse[];
  pagination: Pagination;
}

/* History & Lineage */
export type SchemaChangeType = "added" | "removed" | "type_changed";

export interface ColumnDiffResponse {
  name: string;
  change: SchemaChangeType;
  base_physical_type: string | null;
  target_physical_type: string | null;
  base_logical_type: string | null;
  target_logical_type: string | null;
}

export interface SchemaDiffResponse {
  added: string[];
  removed: string[];
  type_changes: ColumnDiffResponse[];
}

export interface NumericDriftResponse {
  column: string;
  metric: "mean" | "median" | "std" | "min" | "max";
  base_value: number | null;
  target_value: number | null;
  absolute_change: number | null;
  relative_change: number | null;
}

export interface CategoricalDriftResponse {
  column: string;
  metric: "psi";
  psi: number;
  base_top_values: Array<{ value: string; count?: number; frequency?: number }>;
  target_top_values: Array<{ value: string; count?: number; frequency?: number }>;
}

export interface DistributionDriftResponse {
  numeric: NumericDriftResponse[];
  categorical: CategoricalDriftResponse[];
}

export interface ScoreDriftResponse {
  base_score: number | null;
  target_score: number | null;
  delta: number | null;
  absolute_delta: number | null;
  base_grade: string | null;
  target_grade: string | null;
  grade_changed: boolean;
}

export interface HistoryComparisonRequest {
  base_version_id: string;
  target_version_id: string;
}

export interface HistoryComparisonResponse {
  comparison_id: string;
  dataset_id: string;
  base_version_id: string;
  target_version_id: string;
  formula_version: string;
  schema_diff: SchemaDiffResponse;
  distribution_drift: DistributionDriftResponse;
  score_drift: ScoreDriftResponse;
  created_at: string;
}

export interface HistoryComparisonListResponse {
  items: HistoryComparisonResponse[];
  pagination: Pagination;
}

export type DiffRowStatus = "added" | "removed" | "modified" | "unchanged";
export type DiffStatusFilter = "all" | DiffRowStatus | "changed";

export interface ValueTransitionResponse {
  from_value: unknown;
  to_value: unknown;
  count: number;
}

export interface ColumnChangeResponse {
  column: string;
  change_type: "shared" | "added" | "removed";
  base_dtype: string | null;
  target_dtype: string | null;
  nulls_base: number;
  nulls_target: number;
  nulls_delta: number;
  distinct_base: number;
  distinct_target: number;
  modified_cells_count: number;
  top_transitions: ValueTransitionResponse[];
}

export interface RowDiffItemResponse {
  status: DiffRowStatus;
  key: Record<string, unknown> | null;
  base_row_index: number | null;
  target_row_index: number | null;
  changed_columns: string[];
  cell_diffs: Record<string, { before?: unknown; after?: unknown }>;
  base_row: Record<string, unknown> | null;
  target_row: Record<string, unknown> | null;
}

export interface DiffSummaryResponse {
  base_rows: number;
  target_rows: number;
  row_delta: number;
  added_rows: number;
  removed_rows: number;
  modified_rows: number;
  unchanged_rows: number;
  changed_cells: number;
  sampled: boolean;
  sample_limit: number;
}

export interface FindingDeltaItemResponse {
  status: "resolved" | "introduced" | "persisting";
  kind: string;
  severity: string;
  column_name: string | null;
  metric: string;
  base_value: number | null;
  target_value: number | null;
  description: string;
}

export interface FindingsDeltaResponse {
  resolved_count: number;
  introduced_count: number;
  persisting_count: number;
  items: FindingDeltaItemResponse[];
}

export interface VersionDiffResponse {
  dataset_id: string;
  base_version_id: string;
  target_version_id: string;
  mode: "keyed" | "sequence";
  key_columns: string[];
  suggested_key_columns: string[];
  base_columns: string[];
  target_columns: string[];
  shared_columns: string[];
  summary: DiffSummaryResponse;
  column_changes: ColumnChangeResponse[];
  findings_delta: FindingsDeltaResponse;
  rows: RowDiffItemResponse[];
  pagination: Pagination;
}

export interface LineageEdgeResponse {
  dataset_id: string;
  from_version_id: string;
  from_version_number: number;
  from_created_at: string;
  to_version_id: string;
  to_version_number: number;
  to_created_at: string;
}

export interface LineageResponse {
  dataset_id: string;
  edges: LineageEdgeResponse[];
}

/* AI Interpretations */
export type HypothesisCategoryLiteral =
  | "schema_drift"
  | "data_quality"
  | "pipeline"
  | "upstream_source"
  | "other";

export interface HypothesisResponse {
  category: HypothesisCategoryLiteral;
  summary: string;
  affected_columns: string[];
  supporting_finding_ids: string[];
  confidence: number;
}

export interface AIInterpretationResponse {
  interpretation_id: string;
  dataset_id: string;
  profile_id: string;
  provider_name: string;
  model_name: string;
  formula_version: string;
  summary: string;
  overall_confidence: number;
  input_finding_ids: string[];
  hypotheses: HypothesisResponse[];
  created_at: string;
}

export interface AIInterpretationListResponse {
  items: AIInterpretationResponse[];
  pagination: Pagination;
}

/* Recommendations */
export type RecommendationKindLiteral =
  | "data_quality_fix"
  | "duplicate_removal"
  | "outlier_treatment"
  | "schema_normalization"
  | "cardinality_reduction"
  | "missingness_treatment"
  | "pipeline_review";

export type OperationKindLiteral =
  | "impute_missing"
  | "drop_column"
  | "drop_duplicates"
  | "cap_outliers"
  | "cast_type"
  | "group_rare_categorical"
  | "replace_values"
  | "normalize_text"
  | "filter_rows"
  | "fill_conditional"
  | "sql_transform"
  | "review";

export type RecommendationRunMode = "ai" | "rules" | "auto";

export interface RecommendationOperationResponse {
  kind: OperationKindLiteral;
  params: Record<string, unknown>;
  preview_only: boolean;
}

export interface RecommendationResponse {
  recommendation_id: string;
  dataset_id: string;
  profile_id: string;
  kind: RecommendationKindLiteral;
  severity: FindingSeverity;
  title: string;
  rationale: string;
  affected_columns: string[];
  supporting_finding_ids: string[];
  confidence: number;
  priority: number;
  operation: RecommendationOperationResponse | null;
  formula_version: string;
  components: Record<string, unknown>;
  created_at: string;
}

export interface RecommendationListResponse {
  items: RecommendationResponse[];
  pagination: Pagination;
}

export interface ApplyRecommendationResponse {
  recommendation_id: string;
  validation_id: string;
  dataset_id: string;
  previous_version_id: string;
  operation_kind: OperationKindLiteral;
  version: DatasetVersionResponse;
}

/* Validations */
export type ValidationStatusLiteral = "valid" | "warning" | "invalid";

export interface ValidationSampleDiff {
  row_index: number;
  before: Record<string, unknown>;
  after: Record<string, unknown> | null;
}

export interface ValidationImpactResponse {
  affected_rows: number | null;
  affected_columns: string[];
  summary: string;
  unexpected_side_effects: string[];
  sample_diffs?: ValidationSampleDiff[];
}

export interface ValidationResponse {
  validation_id: string;
  dataset_id: string;
  dataset_version_id: string;
  profile_id: string;
  recommendation_id: string;
  operation_kind: string;
  status: ValidationStatusLiteral;
  title: string;
  rationale: string;
  impact: ValidationImpactResponse;
  components: Record<string, unknown>;
  formula_version: string;
  created_at: string;
}

export interface ValidationListResponse {
  items: ValidationResponse[];
  pagination: Pagination;
}

/* Jobs */
export type JobKindLiteral =
  | "profile"
  | "detect"
  | "score"
  | "history"
  | "recommendations"
  | "validations";

export type JobStatusLiteral = "pending" | "running" | "succeeded" | "failed";

export interface JobCreateRequest {
  kind: JobKindLiteral;
  profile_id?: string | null;
  title?: string | null;
  parameters?: Record<string, unknown>;
}

export interface JobResponse {
  job_id: string;
  dataset_id: string;
  profile_id: string | null;
  kind: JobKindLiteral;
  status: JobStatusLiteral;
  title: string;
  parameters: Record<string, unknown>;
  result: Record<string, unknown>;
  error: Record<string, unknown>;
  formula_version: string;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
}

export interface JobListResponse {
  items: JobResponse[];
  pagination: Pagination;
}

/* LangGraph AI Agent Threads */
export interface AgentToolEvent {
  name: string;
  summary: string;
}

export interface PendingApplyAction {
  recommendation_id: string;
  validation_id: string | null;
  expected_version_id: string;
  title: string;
  operation_kind: string;
  summary: string;
  affected_rows: number | null;
}

export interface AgentMessageResponse {
  message_id: string;
  thread_id: string;
  role: "user" | "assistant";
  content: string;
  tool_events: AgentToolEvent[];
  proposed_recommendation_ids: string[];
  pending_action: PendingApplyAction | null;
  created_at: string;
}

export interface AgentThreadSummaryResponse {
  thread_id: string;
  dataset_id: string | null;
  dataset_version_id: string | null;
  focus_recommendation_id: string | null;
  title: string;
  provider_name: string;
  model_name: string;
  created_at: string;
  updated_at: string;
}

export interface AgentThreadResponse extends AgentThreadSummaryResponse {
  messages: AgentMessageResponse[];
}

export interface AgentTurnResponse {
  thread: AgentThreadResponse;
  user_message: AgentMessageResponse;
  assistant_message: AgentMessageResponse;
  updated_recommendations: RecommendationResponse[];
}

/* Authentication */
export interface AuthUserResponse {
  id: string;
  email: string;
  name: string;
  created_at: string;
}

export interface LoginRequest {
  email: string;
  password: string;
}

export interface RegisterRequest {
  email: string;
  name: string;
  password: string;
}

export interface LogoutResponse {
  ok: boolean;
}

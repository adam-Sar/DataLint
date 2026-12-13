import type { ApiErrorEnvelope, DatasetResponse } from "./types";

export const API_BASE_URL =
  (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/+$/, "") || "/api";

export function generateRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `ui-${crypto.randomUUID().slice(0, 16)}`;
  }
  return `ui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export class DataLintApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, unknown> | unknown[] | null;
  readonly requestId: string;

  constructor(params: {
    status: number;
    code: string;
    message: string;
    details?: Record<string, unknown> | unknown[] | null;
    requestId: string;
  }) {
    super(params.message);
    this.name = "DataLintApiError";
    this.status = params.status;
    this.code = params.code;
    this.details = params.details ?? null;
    this.requestId = params.requestId;
  }
}

function extractErrorMessage(parsed: Partial<ApiErrorEnvelope>, status: number): string {
  const err = parsed.error;
  if (!err || typeof err !== "object") {
    return `Request failed with status ${status}.`;
  }
  if (err.code === "validation_error" && Array.isArray(err.details) && err.details.length > 0) {
    const first = err.details[0] as { message?: unknown };
    if (typeof first?.message === "string" && first.message.trim()) {
      return first.message.replace(/^Value error,\s*/i, "");
    }
  }
  return err.message || `Request failed with status ${status}.`;
}

function parseErrorEnvelope(
  rawText: string,
  status: number,
  fallbackRequestId: string,
): DataLintApiError {
  if (rawText) {
    try {
      const parsed = JSON.parse(rawText) as Partial<ApiErrorEnvelope>;
      if (parsed.error && typeof parsed.error === "object") {
        return new DataLintApiError({
          status,
          code: parsed.error.code || `http_${status}`,
          message: extractErrorMessage(parsed, status),
          details: parsed.error.details ?? null,
          requestId: parsed.error.request_id || fallbackRequestId,
        });
      }
    } catch {
      // Never leak raw HTML or unparsed 500 bodies.
    }
  }

  return new DataLintApiError({
    status,
    code: status >= 500 ? "internal_error" : `http_${status}`,
    message:
      status === 503
        ? "DataLint backend is temporarily unavailable."
        : status >= 500
          ? "An unexpected server error occurred. Please try again."
          : `Request failed with status ${status}.`,
    details: null,
    requestId: fallbackRequestId,
  });
}

export async function requestJson<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const clientRequestId = generateRequestId();
  const headers = new Headers(init.headers);
  headers.set("X-Request-ID", clientRequestId);
  if (init.body && !(init.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const url = `${API_BASE_URL}${path.startsWith("/") ? path : `/${path}`}`;

  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      credentials: init.credentials ?? "include",
      headers,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw new DataLintApiError({
        status: 0,
        code: "request_canceled",
        message: "Request canceled.",
        requestId: clientRequestId,
      });
    }
    throw new DataLintApiError({
      status: 0,
      code: "network_error",
      message: "Unable to reach the DataLint API. Check that the backend service is running.",
      requestId: clientRequestId,
    });
  }

  const resolvedRequestId = response.headers.get("X-Request-ID") || clientRequestId;

  if (!response.ok) {
    const rawText = await response.text().catch(() => "");
    throw parseErrorEnvelope(rawText, response.status, resolvedRequestId);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
}

export interface UploadDatasetParams {
  file: File;
  name: string;
  description?: string;
  onProgress?: (percent: number) => void;
}

export function uploadDataset({
  file,
  name,
  description,
  onProgress,
}: UploadDatasetParams): Promise<DatasetResponse> {
  const clientRequestId = generateRequestId();
  const url = `${API_BASE_URL}/datasets`;

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url, true);
    xhr.withCredentials = true;
    xhr.setRequestHeader("X-Request-ID", clientRequestId);

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };

    xhr.onload = () => {
      const resolvedRequestId =
        xhr.getResponseHeader("X-Request-ID") || clientRequestId;

      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText) as DatasetResponse);
        } catch {
          reject(
            new DataLintApiError({
              status: xhr.status,
              code: "invalid_response",
              message: "Received malformed JSON from dataset endpoint.",
              requestId: resolvedRequestId,
            }),
          );
        }
        return;
      }

      reject(parseErrorEnvelope(xhr.responseText, xhr.status, resolvedRequestId));
    };

    xhr.onerror = () => {
      reject(
        new DataLintApiError({
          status: 0,
          code: "network_error",
          message: "Upload failed due to a network error.",
          requestId: clientRequestId,
        }),
      );
    };

    const formData = new FormData();
    formData.append("file", file);
    formData.append("name", name.trim());
    if (description && description.trim()) {
      formData.append("description", description.trim());
    }
    xhr.send(formData);
  });
}

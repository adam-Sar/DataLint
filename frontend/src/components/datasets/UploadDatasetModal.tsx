import { useState, type DragEvent, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { FileSpreadsheet } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { uploadDataset } from "@/api/client";
import { useLimits } from "@/api/hooks";
import { ErrorBanner } from "@/components/common/ErrorBanner";
import { SpotArtwork } from "@/components/common/SpotArtwork";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn, formatBytes } from "@/lib/utils";

interface UploadDatasetModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const ACCEPTED_EXTENSIONS = [".csv", ".parquet"];

function stripExtension(filename: string): string {
  return filename.replace(/\.(csv|parquet)$/i, "");
}

function hasValidExtension(filename: string): boolean {
  const lower = filename.toLowerCase();
  return ACCEPTED_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export function UploadDatasetModal({ open, onOpenChange }: UploadDatasetModalProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: limits } = useLimits();

  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState("");
  const [nameEdited, setNameEdited] = useState(false);
  const [description, setDescription] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [validationMessage, setValidationMessage] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<unknown>(null);

  const maxUploadBytes = limits?.max_upload_size_bytes ?? 250 * 1024 * 1024;

  const reset = () => {
    setFile(null);
    setName("");
    setNameEdited(false);
    setDescription("");
    setProgress(null);
    setValidationMessage(null);
    setUploadError(null);
  };

  const selectFile = (candidate: File | null) => {
    setUploadError(null);
    setValidationMessage(null);
    if (!candidate) return;

    if (!hasValidExtension(candidate.name)) {
      setValidationMessage("Only .csv and .parquet files are supported.");
      return;
    }
    if (candidate.size === 0) {
      setValidationMessage("The selected file is empty (0 bytes).");
      return;
    }
    if (candidate.size > maxUploadBytes) {
      setValidationMessage(
        `File exceeds the active upload limit (${formatBytes(maxUploadBytes)}).`,
      );
      return;
    }

    setFile(candidate);
    if (!nameEdited || !name.trim()) {
      setName(stripExtension(candidate.name).slice(0, 255));
      setNameEdited(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    setIsDragging(false);
    const dropped = event.dataTransfer.files?.[0] ?? null;
    selectFile(dropped);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setValidationMessage(null);
    setUploadError(null);

    if (!file) {
      setValidationMessage("Select a CSV or Parquet file to ingest.");
      return;
    }
    const trimmedName = name.trim();
    if (!trimmedName) {
      setValidationMessage("Dataset name is required.");
      return;
    }

    setIsSubmitting(true);
    setProgress(0);
    try {
      const created = await uploadDataset({
        file,
        name: trimmedName,
        description: description.trim() || undefined,
        onProgress: setProgress,
      });
      await queryClient.invalidateQueries({ queryKey: ["datasets"] });
      reset();
      onOpenChange(false);
      navigate(`/datasets/${created.id}`);
    } catch (err) {
      setUploadError(err);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!isSubmitting) {
          if (!next) reset();
          onOpenChange(next);
        }
      }}
    >
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Upload dataset</DialogTitle>
          <DialogDescription>
            Upload a CSV or Parquet file up to {formatBytes(maxUploadBytes)}.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <label
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            className={cn(
              "flex flex-col items-center justify-center rounded-[var(--radius-card)] border border-dashed px-4 py-6 text-center transition-colors cursor-pointer",
              isDragging
                ? "border-[var(--accent-primary)] bg-[var(--accent-subtle)]"
                : "border-[var(--border-strong)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-raised)]",
            )}
          >
            <input
              type="file"
              accept=".csv,.parquet"
              className="sr-only"
              disabled={isSubmitting}
              onChange={(e) => {
                selectFile(e.target.files?.[0] ?? null);
                e.currentTarget.value = "";
              }}
            />
            {file ? (
              <div className="flex items-center gap-3 text-left">
                <div className="flex h-9 w-9 items-center justify-center rounded-[var(--radius-control)] border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
                  <FileSpreadsheet
                    className="h-4 w-4 text-[var(--accent-primary)]"
                    strokeWidth={1.5}
                  />
                </div>
                <div>
                  <div className="text-[13px] font-medium text-[var(--text-primary)]">
                    {file.name}
                  </div>
                  <div className="font-mono text-[12px] text-[var(--text-muted)] tabular-nums">
                    {formatBytes(file.size)}
                  </div>
                </div>
              </div>
            ) : (
              <>
                <SpotArtwork
                  variant="drafting-intake"
                  className="mb-2 h-20 w-20"
                />
                <div className="text-[13px] font-medium text-[var(--text-primary)]">
                  Drop a CSV or Parquet file here, or browse
                </div>
                <div className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                  CSV or Parquet, max {formatBytes(maxUploadBytes)}
                </div>
              </>
            )}
          </label>

          <div className="space-y-1.5">
            <label
              htmlFor="dataset-name-input"
              className="block text-[13px] font-medium text-[var(--text-primary)]"
            >
              Dataset name
            </label>
            <Input
              id="dataset-name-input"
              value={name}
              onChange={(e) => {
                const nextName = e.target.value;
                setName(nextName);
                setNameEdited(nextName.trim().length > 0);
              }}
              placeholder="customers_daily"
              maxLength={255}
              disabled={isSubmitting}
              required
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="dataset-description-input"
              className="block text-[13px] font-medium text-[var(--text-primary)]"
            >
              Description <span className="font-normal text-[var(--text-muted)]">(optional)</span>
            </label>
            <textarea
              id="dataset-description-input"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional notes about this dataset"
              maxLength={2000}
              rows={2}
              disabled={isSubmitting}
              className="w-full resize-none rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none disabled:opacity-50"
            />
          </div>

          {progress !== null && isSubmitting && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[12px] text-[var(--text-secondary)]">
                <span>
                  {progress < 100 ? "Uploading" : "Processing file"}
                </span>
                <span className="font-mono tabular-nums">{progress}%</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-raised)]">
                <div
                  className="h-full bg-[var(--accent-primary)] transition-[width] duration-150"
                  style={{ width: `${progress}%` }}
                />
              </div>
            </div>
          )}

          {validationMessage && (
            <p className="text-[13px] text-[var(--status-critical)]" role="alert">
              {validationMessage}
            </p>
          )}

          {Boolean(uploadError) && (
            <ErrorBanner error={uploadError} title="Upload failed" />
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              disabled={isSubmitting}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={isSubmitting || !file}>
              {isSubmitting ? "Uploading..." : "Upload dataset"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

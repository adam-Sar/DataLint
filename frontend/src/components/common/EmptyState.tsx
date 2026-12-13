import type { LucideIcon } from "lucide-react";
import {
  SpotArtwork,
  type SpotArtworkVariant,
} from "@/components/common/SpotArtwork";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface EmptyStateProps {
  icon: LucideIcon;
  illustration?: SpotArtworkVariant;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
  actionDisabled?: boolean;
  secondaryLabel?: string;
  onSecondaryAction?: () => void;
  className?: string;
}

export function EmptyState({
  icon: Icon,
  illustration,
  title,
  description,
  actionLabel,
  onAction,
  actionDisabled,
  secondaryLabel,
  onSecondaryAction,
  className,
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center rounded-[var(--radius-card)] border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)] px-6 py-12 text-center",
        className,
      )}
    >
      {illustration ? (
        <div className="mb-3 flex items-center justify-center">
          <SpotArtwork
            variant={illustration}
            scale={1}
            className={illustration === "animated-tray" ? undefined : "h-28 w-28"}
          />
        </div>
      ) : (
        <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-[var(--radius-control)] border border-[var(--border-hairline)] bg-[var(--bg-raised)] text-[var(--text-secondary)]">
          <Icon className="h-5 w-5" strokeWidth={1.5} aria-hidden="true" />
        </div>
      )}
      <h3 className="text-[15px] font-medium text-[var(--text-primary)]">{title}</h3>
      <p className="mt-1 max-w-md text-[13px] text-[var(--text-secondary)]">
        {description}
      </p>
      {(actionLabel || secondaryLabel) && (
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
          {actionLabel && onAction && (
            <Button onClick={onAction} disabled={actionDisabled}>
              {actionLabel}
            </Button>
          )}
          {secondaryLabel && onSecondaryAction && (
            <Button variant="secondary" onClick={onSecondaryAction}>
              {secondaryLabel}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

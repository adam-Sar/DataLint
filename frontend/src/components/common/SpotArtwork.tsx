import { AnimatedTraySprite } from "@/components/common/AnimatedTraySprite";
import {
  DraftingBlueprintRuleSvg,
  DraftingChronographSvg,
  DraftingCleanSealSvg,
  DraftingFolioLoupeSvg,
  DraftingGaugeSvg,
  DraftingIntakeHopperSvg,
  DraftingTrayCaliperSvg,
} from "@/components/common/DraftingAnimations";

export type SpotArtworkVariant =
  | "animated-tray"
  | "drafting-tray"
  | "drafting-intake"
  | "drafting-gauge"
  | "drafting-clean"
  | "drafting-folio"
  | "drafting-chronograph"
  | "drafting-blueprint";

interface SpotArtworkProps {
  variant: SpotArtworkVariant;
  scale?: 1 | 2;
  className?: string;
}

/**
 * Renders DataLint's animated artwork spots (pixel tray on auth, animated Swiss drafting SVGs in-app).
 */
export function SpotArtwork({
  variant,
  scale = 1,
  className,
}: SpotArtworkProps) {
  switch (variant) {
    case "animated-tray":
      return <AnimatedTraySprite scale={scale} className={className} />;
    case "drafting-tray":
      return <DraftingTrayCaliperSvg className={className} />;
    case "drafting-intake":
      return <DraftingIntakeHopperSvg className={className} />;
    case "drafting-gauge":
      return <DraftingGaugeSvg className={className} />;
    case "drafting-clean":
      return <DraftingCleanSealSvg className={className} />;
    case "drafting-folio":
      return <DraftingFolioLoupeSvg className={className} />;
    case "drafting-chronograph":
      return <DraftingChronographSvg className={className} />;
    case "drafting-blueprint":
      return <DraftingBlueprintRuleSvg className={className} />;
  }
}

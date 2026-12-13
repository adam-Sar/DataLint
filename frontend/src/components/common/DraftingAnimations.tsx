import { useEffect, useRef, type RefObject } from "react";
import { cn } from "@/lib/utils";

interface SvgProps {
  className?: string;
}

/**
 * Drives smooth 60fps SVG <g> animations via requestAnimationFrame (with IntersectionObserver
 * pause when off-screen), bypassing CSS @keyframes pauses while keeping zero React re-renders.
 */
function useSvgRaf(
  svgRef: RefObject<SVGSVGElement | null>,
  onFrame: (elapsedSec: number) => void,
) {
  const cbRef = useRef(onFrame);
  cbRef.current = onFrame;

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;

    let rafId = 0;
    let visible = true;
    const start = performance.now();

    const observer =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(([entry]) => {
            visible = entry?.isIntersecting ?? true;
          })
        : null;
    observer?.observe(svg);

    const tick = (now: number) => {
      rafId = requestAnimationFrame(tick);
      if (!visible) return;
      cbRef.current((now - start) / 1000);
    };
    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      observer?.disconnect();
    };
  }, [svgRef]);
}

/** DatasetsCatalogPage empty state: caliper sliding across archival ledger cards. */
export function DraftingTrayCaliperSvg({ className }: SvgProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const caliperRef = useRef<SVGGElement | null>(null);

  useSvgRaf(svgRef, (t) => {
    const s = (1 - Math.cos(t * 2.1)) * 0.5; // 0..1 smooth oscillation
    const dx = -4 + s * 14;
    const dy = dx * 0.57;
    caliperRef.current?.setAttribute("transform", `translate(${dx.toFixed(2)}, ${dy.toFixed(2)})`);
  });

  return (
    <svg
      ref={svgRef}
      viewBox="0 0 160 160"
      width={128}
      height={128}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label="Animated isometric drafting illustration of an archival dataset card tray with a sliding cobalt caliper"
      className={cn("h-28 w-28 shrink-0 select-none", className)}
    >
      <polygon points="18,76 88,36 88,52 18,92" fill="#E2E8F0" stroke="#0F172A" strokeWidth="1.75" strokeLinejoin="round" />
      <polygon points="88,36 144,68 144,84 88,52" fill="#CBD5E1" stroke="#0F172A" strokeWidth="1.75" strokeLinejoin="round" />
      <polygon points="18,92 88,52 144,84 74,124" fill="#CBD5E1" stroke="#0F172A" strokeWidth="1.5" strokeLinejoin="round" />

      <polygon points="32,87 86,56 128,80 74,111" fill="#E2E8F0" stroke="#0F172A" strokeWidth="1.5" strokeLinejoin="round" />
      <polygon points="32,82 86,51 128,75 74,106" fill="#E2E8F0" stroke="#0F172A" strokeWidth="1.5" strokeLinejoin="round" />
      <polygon points="32,77 86,46 128,70 74,101" fill="#FFFFFF" stroke="#0F172A" strokeWidth="1.7" strokeLinejoin="round" />
      <line x1="42" y1="79" x2="88" y2="53" stroke="#94A3B8" strokeWidth="1.1" strokeLinecap="round" />
      <line x1="48" y1="82.5" x2="94" y2="56.5" stroke="#94A3B8" strokeWidth="1.1" strokeLinecap="round" />
      <line x1="54" y1="86" x2="100" y2="60" stroke="#94A3B8" strokeWidth="1.1" strokeLinecap="round" />
      <line x1="60" y1="89.5" x2="106" y2="63.5" stroke="#94A3B8" strokeWidth="1.1" strokeLinecap="round" />
      <line x1="66" y1="93" x2="112" y2="67" stroke="#94A3B8" strokeWidth="1.1" strokeLinecap="round" />
      <line x1="56" y1="64" x2="92" y2="85" stroke="#CBD5E1" strokeWidth="1.1" />

      <g ref={caliperRef}>
        <polygon points="50,55 62,48 68,54 55,61" fill="#E2E8F0" stroke="#0F172A" strokeWidth="1.5" strokeLinejoin="round" />
        <polygon points="48,58 55,54 132,98 125,102" fill="#1D4ED8" stroke="#0F172A" strokeWidth="1.6" strokeLinejoin="round" />
        <polygon points="48,58 125,102 125,105 48,61" fill="#1E40AF" stroke="#0F172A" strokeWidth="1.3" strokeLinejoin="round" />
        <polygon points="82,73 95,66 105,72 92,79" fill="#CBD5E1" stroke="#0F172A" strokeWidth="1.5" strokeLinejoin="round" />
        <polygon points="75,78 88,71 94,75 81,82" fill="#E2E8F0" stroke="#0F172A" strokeWidth="1.4" strokeLinejoin="round" />
        <circle cx="98" cy="75" r="2.2" fill="#94A3B8" stroke="#0F172A" strokeWidth="1.1" />
      </g>

      <polygon points="18,76 74,108 74,124 18,92" fill="#E2E8F0" stroke="#0F172A" strokeWidth="1.75" strokeLinejoin="round" />
      <polygon points="74,108 144,68 144,84 74,124" fill="#CBD5E1" stroke="#0F172A" strokeWidth="1.75" strokeLinejoin="round" />
    </svg>
  );
}

/** UploadDatasetModal dropzone: incoming CSV/Parquet sheet gliding smoothly into archival tray. */
export function DraftingIntakeHopperSvg({ className }: SvgProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const sheetRef = useRef<SVGGElement | null>(null);
  const arrowRef = useRef<SVGGElement | null>(null);

  useSvgRaf(svgRef, (t) => {
    const s = (1 - Math.cos(t * 2.5)) * 0.5;
    sheetRef.current?.setAttribute("transform", `translate(0, ${(s * 8).toFixed(2)})`);
    const arrowY = Math.sin(t * 3.8) * 3;
    arrowRef.current?.setAttribute("transform", `translate(0, ${arrowY.toFixed(2)})`);
  });

  return (
    <svg
      ref={svgRef}
      viewBox="0 0 160 160"
      width={128}
      height={128}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label="Animated isometric drafting illustration of ruled CSV and Parquet sheets entering an archival intake tray"
      className={cn("h-28 w-28 shrink-0 select-none", className)}
    >
      <polygon points="24,96 80,64 136,96 80,128" fill="#E2E8F0" stroke="#0F172A" strokeWidth="1.75" strokeLinejoin="round" />
      <polygon points="34,96 80,70 126,96 80,122" fill="#CBD5E1" stroke="#0F172A" strokeWidth="1.4" strokeLinejoin="round" />
      <polygon points="24,84 80,52 80,64 24,96" fill="#E2E8F0" stroke="#0F172A" strokeWidth="1.75" strokeLinejoin="round" />
      <polygon points="80,52 136,84 136,96 80,64" fill="#CBD5E1" stroke="#0F172A" strokeWidth="1.75" strokeLinejoin="round" />
      <polygon points="38,94 80,70 122,94 80,118" fill="#FFFFFF" stroke="#0F172A" strokeWidth="1.4" strokeLinejoin="round" />
      <polygon points="38,90 80,66 122,90 80,114" fill="#FFFFFF" stroke="#0F172A" strokeWidth="1.5" strokeLinejoin="round" />

      <g ref={sheetRef}>
        <polygon points="44,44 92,24 128,48 80,72" fill="#E2E8F0" stroke="#0F172A" strokeWidth="1.5" strokeLinejoin="round" />
        <polygon points="42,39 90,19 126,43 78,67" fill="#FFFFFF" stroke="#0F172A" strokeWidth="1.75" strokeLinejoin="round" />
        <polygon points="56,33 74,25.5 79,29 61,36.5" fill="#1D4ED8" stroke="#0F172A" strokeWidth="1.4" strokeLinejoin="round" />
        <line x1="54" y1="43" x2="92" y2="27" stroke="#94A3B8" strokeWidth="1.15" strokeLinecap="round" />
        <line x1="60" y1="47" x2="98" y2="31" stroke="#94A3B8" strokeWidth="1.15" strokeLinecap="round" />
        <line x1="66" y1="51" x2="104" y2="35" stroke="#94A3B8" strokeWidth="1.15" strokeLinecap="round" />
        <line x1="72" y1="55" x2="110" y2="39" stroke="#94A3B8" strokeWidth="1.15" strokeLinecap="round" />
        <line x1="78" y1="59" x2="116" y2="43" stroke="#94A3B8" strokeWidth="1.15" strokeLinecap="round" />
        <line x1="70" y1="34" x2="96" y2="51" stroke="#CBD5E1" strokeWidth="1.15" />
      </g>

      <g ref={arrowRef}>
        <line x1="42" y1="57" x2="42" y2="70" stroke="#1D4ED8" strokeWidth="1.75" strokeLinecap="round" />
        <polyline points="38.5,66.5 42,70.5 45.5,66.5" fill="none" stroke="#1D4ED8" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
      </g>

      <polygon points="24,84 80,116 80,128 24,96" fill="#E2E8F0" stroke="#0F172A" strokeWidth="1.75" strokeLinejoin="round" />
      <polygon points="80,116 136,84 136,96 80,128" fill="#CBD5E1" stroke="#0F172A" strokeWidth="1.75" strokeLinejoin="round" />
      <polygon points="44,95.5 60,104.5 60,111 44,102" fill="#94A3B8" stroke="#0F172A" strokeWidth="1.4" strokeLinejoin="round" />
    </svg>
  );
}

/** AgentChatPanel & AIReasoningTab: optical inspection loupe scanning across a highlighted folio row. */
export function DraftingFolioLoupeSvg({ className }: SvgProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const loupeRef = useRef<SVGGElement | null>(null);

  useSvgRaf(svgRef, (t) => {
    const s = Math.sin(t * 1.9);
    const dx = s * 10;
    const dy = -dx * 0.57;
    loupeRef.current?.setAttribute("transform", `translate(${dx.toFixed(2)}, ${dy.toFixed(2)})`);
  });

  return (
    <svg
      ref={svgRef}
      viewBox="0 0 160 160"
      width={128}
      height={128}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label="Animated isometric drafting illustration of an open tabular ledger folio with a scanning optical inspection loupe"
      className={cn("h-28 w-28 shrink-0 select-none", className)}
    >
      <polygon points="16,88 76,54 140,90 80,124" fill="#CBD5E1" stroke="#0F172A" strokeWidth="1.75" strokeLinejoin="round" />
      <polygon points="16,88 80,124 80,130 16,94" fill="#94A3B8" stroke="#0F172A" strokeWidth="1.75" strokeLinejoin="round" />
      <polygon points="80,124 140,90 140,96 80,130" fill="#64748B" stroke="#0F172A" strokeWidth="1.75" strokeLinejoin="round" />

      <polygon points="21,87 75,56 102,71 48,102" fill="#E2E8F0" stroke="#0F172A" strokeWidth="1.5" strokeLinejoin="round" />
      <polygon points="21,83 75,52 102,67 48,98" fill="#FFFFFF" stroke="#0F172A" strokeWidth="1.65" strokeLinejoin="round" />
      <line x1="29" y1="84" x2="75" y2="58" stroke="#94A3B8" strokeWidth="1.15" strokeLinecap="round" />
      <line x1="35" y1="87.5" x2="81" y2="61.5" stroke="#94A3B8" strokeWidth="1.15" strokeLinecap="round" />
      <line x1="41" y1="91" x2="87" y2="65" stroke="#94A3B8" strokeWidth="1.15" strokeLinecap="round" />
      <line x1="47" y1="94.5" x2="93" y2="68.5" stroke="#94A3B8" strokeWidth="1.15" strokeLinecap="round" />
      <line x1="47" y1="68" x2="72" y2="82" stroke="#CBD5E1" strokeWidth="1.15" />

      <polygon points="51,104 105,73 135,90 81,121" fill="#E2E8F0" stroke="#0F172A" strokeWidth="1.5" strokeLinejoin="round" />
      <polygon points="48,99 102,68 134,86 80,117" fill="#FFFFFF" stroke="#0F172A" strokeWidth="1.65" strokeLinejoin="round" />
      <line x1="48" y1="98" x2="102" y2="67" stroke="#0F172A" strokeWidth="1.8" strokeLinecap="round" />

      <polygon points="58,98 106,71 112,74.5 64,101.5" fill="#1D4ED8" stroke="#0F172A" strokeWidth="1.2" strokeLinejoin="round" />
      <line x1="68" y1="104" x2="116" y2="77" stroke="#94A3B8" strokeWidth="1.15" strokeLinecap="round" />
      <line x1="74" y1="107.5" x2="122" y2="80.5" stroke="#94A3B8" strokeWidth="1.15" strokeLinecap="round" />
      <line x1="80" y1="111" x2="128" y2="84" stroke="#94A3B8" strokeWidth="1.15" strokeLinecap="round" />

      <g ref={loupeRef}>
        <path d="M84,58 L84,74 A18,10.5 0 0,0 120,74 L120,58 Z" fill="#E2E8F0" stroke="#0F172A" strokeWidth="1.75" strokeLinejoin="round" />
        <path d="M108,66.5 L108,81.5 A18,10.5 0 0,0 120,74 L120,58 A18,10.5 0 0,1 108,66.5 Z" fill="#CBD5E1" />
        <path d="M84,58 L84,74 A18,10.5 0 0,0 120,74 L120,58" fill="none" stroke="#0F172A" strokeWidth="1.75" strokeLinejoin="round" />
        <path d="M82,51 L82,58 A20,11.5 0 0,0 122,58 L122,51 Z" fill="#CBD5E1" stroke="#0F172A" strokeWidth="1.75" strokeLinejoin="round" />
        <ellipse cx="102" cy="51" rx="20" ry="11.5" fill="#E2E8F0" stroke="#0F172A" strokeWidth="1.75" />
        <line x1="88" y1="59" x2="88" y2="63" stroke="#64748B" strokeWidth="1.1" />
        <line x1="93" y1="61" x2="93" y2="65" stroke="#64748B" strokeWidth="1.1" />
        <line x1="98" y1="62" x2="98" y2="66" stroke="#64748B" strokeWidth="1.1" />
        <line x1="103" y1="62.5" x2="103" y2="66.5" stroke="#64748B" strokeWidth="1.1" />
        <line x1="108" y1="62" x2="108" y2="66" stroke="#64748B" strokeWidth="1.1" />
        <line x1="113" y1="61" x2="113" y2="65" stroke="#64748B" strokeWidth="1.1" />
        <line x1="118" y1="59" x2="118" y2="63" stroke="#64748B" strokeWidth="1.1" />
        <ellipse cx="102" cy="51" rx="14.5" ry="8" fill="#FFFFFF" stroke="#0F172A" strokeWidth="1.5" />
        <ellipse cx="102" cy="52" rx="11" ry="5.5" fill="#EFF6FF" stroke="#94A3B8" strokeWidth="1" />
        <path d="M94,50.5 A9,4 0 0,1 106,48.5" stroke="#1D4ED8" strokeWidth="1.75" strokeLinecap="round" />
      </g>
    </svg>
  );
}

/** JobsPage: mechanical benchtop chronograph with rotating cobalt sweep hand & plunger. */
export function DraftingChronographSvg({ className }: SvgProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const handRef = useRef<SVGGElement | null>(null);
  const plungerRef = useRef<SVGGElement | null>(null);
  const ledRef = useRef<SVGCircleElement | null>(null);

  useSvgRaf(svgRef, (t) => {
    const stepIdx = Math.floor(t * 3) % 12;
    const deg = stepIdx * 30;
    handRef.current?.setAttribute("transform", `rotate(${deg} 86 89)`);
    const press = stepIdx === 0 ? 3 : 0;
    plungerRef.current?.setAttribute("transform", `translate(0, ${press})`);
    ledRef.current?.setAttribute("fill", stepIdx % 2 === 0 ? "#3B82F6" : "#1D4ED8");
  });

  return (
    <svg
      ref={svgRef}
      viewBox="0 0 160 160"
      width={128}
      height={128}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label="Animated isometric drafting illustration of a mechanical laboratory chronograph with rotating sweep hand"
      className={cn("h-28 w-28 shrink-0 select-none", className)}
    >
      <ellipse cx="46" cy="88" rx="18" ry="26" fill="#CBD5E1" stroke="#0F172A" strokeWidth="1.75" />
      <ellipse cx="52" cy="88" rx="18" ry="26" fill="#E2E8F0" stroke="#0F172A" strokeWidth="1.75" />
      <ellipse cx="52" cy="88" rx="7" ry="10" fill="#FFFFFF" stroke="#0F172A" strokeWidth="1.5" />

      <polygon points="34,111 58,125 84,110 60,96" fill="#FFFFFF" stroke="#0F172A" strokeWidth="1.5" strokeLinejoin="round" />
      <circle cx="48" cy="112" r="1.4" fill="#64748B" />
      <circle cx="55" cy="116" r="1.4" fill="#64748B" />
      <circle cx="62" cy="112" r="1.4" fill="#64748B" />
      <circle cx="69" cy="108" r="1.4" fill="#64748B" />

      <polygon points="62,102 102,79 138,100 98,123" fill="#CBD5E1" stroke="#0F172A" strokeWidth="1.75" strokeLinejoin="round" />
      <polygon points="62,102 74,56 110,77 98,123" fill="#E2E8F0" stroke="#0F172A" strokeWidth="1.75" strokeLinejoin="round" />
      <polygon points="74,56 102,40 138,61 110,77" fill="#F1F5F9" stroke="#0F172A" strokeWidth="1.75" strokeLinejoin="round" />
      <polygon points="98,123 110,77 138,61 138,100" fill="#CBD5E1" stroke="#0F172A" strokeWidth="1.75" strokeLinejoin="round" />
      <polygon points="62,102 98,123 98,129 62,108" fill="#94A3B8" stroke="#0F172A" strokeWidth="1.75" strokeLinejoin="round" />
      <polygon points="98,123 138,100 138,106 98,129" fill="#64748B" stroke="#0F172A" strokeWidth="1.75" strokeLinejoin="round" />

      <g ref={plungerRef}>
        <rect x="97" y="42" width="12" height="8" rx="2" fill="#1D4ED8" stroke="#0F172A" strokeWidth="1.6" />
        <line x1="103" y1="50" x2="103" y2="56" stroke="#0F172A" strokeWidth="1.75" />
      </g>

      <ellipse cx="126" cy="91" rx="6" ry="8.5" fill="#94A3B8" stroke="#0F172A" strokeWidth="1.5" />
      <ellipse cx="129" cy="91" rx="5" ry="7.5" fill="#CBD5E1" stroke="#0F172A" strokeWidth="1.5" />

      <ellipse cx="86" cy="89" rx="14.5" ry="18" transform="rotate(-14 86 89)" fill="#FFFFFF" stroke="#0F172A" strokeWidth="1.75" />
      <line x1="86" y1="73.5" x2="86" y2="77" stroke="#0F172A" strokeWidth="1.4" strokeLinecap="round" />
      <line x1="86" y1="101" x2="86" y2="104.5" stroke="#0F172A" strokeWidth="1.4" strokeLinecap="round" />
      <line x1="73" y1="89" x2="76.5" y2="89" stroke="#0F172A" strokeWidth="1.4" strokeLinecap="round" />
      <line x1="95.5" y1="89" x2="99" y2="89" stroke="#0F172A" strokeWidth="1.4" strokeLinecap="round" />
      <line x1="93" y1="78" x2="91" y2="81" stroke="#64748B" strokeWidth="1.2" strokeLinecap="round" />
      <line x1="79" y1="78" x2="81" y2="81" stroke="#64748B" strokeWidth="1.2" strokeLinecap="round" />

      <line x1="86" y1="89" x2="79" y2="83" stroke="#0F172A" strokeWidth="1.75" strokeLinecap="round" />
      <g ref={handRef}>
        <line x1="86" y1="89" x2="86" y2="75" stroke="#1D4ED8" strokeWidth="2" strokeLinecap="round" />
      </g>
      <circle cx="86" cy="89" r="2.2" fill="#0F172A" />
      <circle ref={ledRef} cx="84" cy="112" r="2.5" fill="#1D4ED8" stroke="#0F172A" strokeWidth="1.2" />
    </svg>
  );
}

/** QualityScoreTab: analog calibration dial needle sweeping over ledger stack. */
export function DraftingGaugeSvg({ className }: SvgProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const needleRef = useRef<SVGGElement | null>(null);

  useSvgRaf(svgRef, (t) => {
    const deg = Math.sin(t * 2.2) * 52 + 12;
    needleRef.current?.setAttribute("transform", `rotate(${deg.toFixed(1)} 55 72)`);
  });

  return (
    <svg
      ref={svgRef}
      viewBox="0 0 160 160"
      width={128}
      height={128}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label="Animated isometric drafting illustration of an analog calibration gauge sweeping beside ruled ledger cards"
      className={cn("h-28 w-28 shrink-0 select-none", className)}
    >
      <polygon points="56,74 96,51 142,77 102,100" fill="#CBD5E1" stroke="#0F172A" strokeWidth="1.6" strokeLinejoin="round" />
      <polygon points="56,74 102,100 102,115 56,89" fill="#E2E8F0" stroke="#0F172A" strokeWidth="1.6" strokeLinejoin="round" />
      <polygon points="102,100 142,77 142,92 102,115" fill="#CBD5E1" stroke="#0F172A" strokeWidth="1.6" strokeLinejoin="round" />
      <line x1="56" y1="79" x2="102" y2="105" stroke="#94A3B8" strokeWidth="1" />
      <line x1="56" y1="84" x2="102" y2="110" stroke="#94A3B8" strokeWidth="1" />
      <line x1="102" y1="105" x2="142" y2="82" stroke="#94A3B8" strokeWidth="1" />
      <line x1="102" y1="110" x2="142" y2="87" stroke="#94A3B8" strokeWidth="1" />
      <polygon points="56,74 96,51 142,77 102,100" fill="#FFFFFF" stroke="#0F172A" strokeWidth="1.65" strokeLinejoin="round" />
      <line x1="65" y1="73" x2="105" y2="95.5" stroke="#94A3B8" strokeWidth="1.1" />
      <line x1="72" y1="69" x2="112" y2="91.5" stroke="#94A3B8" strokeWidth="1.1" />
      <line x1="79" y1="65" x2="119" y2="87.5" stroke="#94A3B8" strokeWidth="1.1" />
      <line x1="86" y1="61" x2="126" y2="83.5" stroke="#94A3B8" strokeWidth="1.1" />

      <rect x="44" y="103" width="12" height="12" rx="1.5" fill="#CBD5E1" stroke="#0F172A" strokeWidth="1.6" />
      <polygon points="41,97 59,97 57,104 43,104" fill="#E2E8F0" stroke="#0F172A" strokeWidth="1.6" strokeLinejoin="round" />

      <ellipse cx="47" cy="72" rx="25" ry="30" fill="#CBD5E1" stroke="#0F172A" strokeWidth="1.75" />
      <ellipse cx="54" cy="72" rx="25" ry="30" fill="#E2E8F0" stroke="#0F172A" strokeWidth="1.75" />
      <ellipse cx="55" cy="72" rx="20" ry="24.5" fill="#FFFFFF" stroke="#0F172A" strokeWidth="1.65" />

      <line x1="55" y1="50" x2="55" y2="54" stroke="#0F172A" strokeWidth="1.5" strokeLinecap="round" />
      <line x1="42" y1="56" x2="44.5" y2="59.5" stroke="#0F172A" strokeWidth="1.35" strokeLinecap="round" />
      <line x1="68" y1="56" x2="65.5" y2="59.5" stroke="#1D4ED8" strokeWidth="1.5" strokeLinecap="round" />
      <line x1="37" y1="72" x2="41" y2="72" stroke="#0F172A" strokeWidth="1.35" strokeLinecap="round" />
      <line x1="73" y1="72" x2="69" y2="72" stroke="#1D4ED8" strokeWidth="1.5" strokeLinecap="round" />
      <line x1="43" y1="87" x2="46" y2="84" stroke="#64748B" strokeWidth="1.3" strokeLinecap="round" />
      <line x1="67" y1="87" x2="64" y2="84" stroke="#1D4ED8" strokeWidth="1.5" strokeLinecap="round" />

      <g ref={needleRef}>
        <line x1="55" y1="76" x2="55" y2="52" stroke="#1D4ED8" strokeWidth="2.2" strokeLinecap="round" />
      </g>
      <circle cx="55" cy="72" r="3" fill="#0F172A" />
    </svg>
  );
}

/** RecommendationsTab: set-square triangle & ruling pen gliding smoothly along cobalt revision bar. */
export function DraftingBlueprintRuleSvg({ className }: SvgProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const ruleRef = useRef<SVGGElement | null>(null);

  useSvgRaf(svgRef, (t) => {
    const s = Math.sin(t * 2.0);
    const dx = s * 9;
    const dy = -dx * 0.57;
    ruleRef.current?.setAttribute("transform", `translate(${dx.toFixed(2)}, ${dy.toFixed(2)})`);
  });

  return (
    <svg
      ref={svgRef}
      viewBox="0 0 160 160"
      width={128}
      height={128}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label="Animated isometric drafting illustration of a set-square triangle and technical pen gliding over a ruled ledger sheet"
      className={cn("h-28 w-28 shrink-0 select-none", className)}
    >
      <polygon points="16,74 74,40 144,80 86,114" fill="#FFFFFF" stroke="#0F172A" strokeWidth="1.75" strokeLinejoin="round" />
      <polygon points="28,72 44,62.5 48,65 32,74.5" fill="#E2E8F0" stroke="#0F172A" strokeWidth="1.2" strokeLinejoin="round" />
      <polygon points="62,52 75,44.5 82,48.5 69,56" fill="#FFFFFF" stroke="#0F172A" strokeWidth="1.2" strokeLinejoin="round" />
      <polygon points="34,84 92,50 97,53 39,87" fill="#1D4ED8" stroke="#0F172A" strokeWidth="1.35" strokeLinejoin="round" />
      <line x1="43" y1="90" x2="101" y2="56" stroke="#94A3B8" strokeWidth="1.15" />
      <line x1="50" y1="94" x2="108" y2="60" stroke="#94A3B8" strokeWidth="1.15" />
      <line x1="57" y1="98" x2="115" y2="64" stroke="#94A3B8" strokeWidth="1.15" />
      <line x1="64" y1="102" x2="122" y2="68" stroke="#94A3B8" strokeWidth="1.15" />
      <line x1="71" y1="106" x2="129" y2="72" stroke="#94A3B8" strokeWidth="1.15" />
      <line x1="78" y1="110" x2="136" y2="76" stroke="#94A3B8" strokeWidth="1.15" />

      <g ref={ruleRef}>
        <path
          d="M72,58 L112,81 L72,88 Z M80,68 L80,82 L97,79 Z"
          fill="#E2E8F0"
          fillRule="evenodd"
          stroke="#0F172A"
          strokeWidth="1.65"
          strokeLinejoin="round"
        />
        <line x1="80" y1="62.5" x2="78" y2="65" stroke="#64748B" strokeWidth="1.1" />
        <line x1="88" y1="67" x2="86" y2="69.5" stroke="#64748B" strokeWidth="1.1" />
        <line x1="96" y1="71.5" x2="94" y2="74" stroke="#64748B" strokeWidth="1.1" />
        <line x1="104" y1="76" x2="102" y2="78.5" stroke="#64748B" strokeWidth="1.1" />

        <polygon points="94,58 98,59 124,74 121,78 95,63" fill="#FFFFFF" stroke="#0F172A" strokeWidth="1.5" strokeLinejoin="round" />
        <polygon points="90,56.5 94,58 95,63" fill="#1D4ED8" stroke="#0F172A" strokeWidth="1.2" strokeLinejoin="round" />
        <line x1="105" y1="64" x2="103" y2="67" stroke="#0F172A" strokeWidth="1.2" />
      </g>
    </svg>
  );
}

/** FindingsTab: bound ledger stack topped with hovering & pulsing emerald inspection seal. */
export function DraftingCleanSealSvg({ className }: SvgProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const sealRef = useRef<SVGGElement | null>(null);
  const discRef = useRef<SVGEllipseElement | null>(null);

  useSvgRaf(svgRef, (t) => {
    const hover = Math.sin(t * 2.4) * 3;
    sealRef.current?.setAttribute("transform", `translate(0, ${hover.toFixed(2)})`);
    const lit = Math.sin(t * 2.4) > 0;
    discRef.current?.setAttribute("fill", lit ? "#22C55E" : "#16A34A");
  });

  return (
    <svg
      ref={svgRef}
      viewBox="0 0 160 160"
      width={128}
      height={128}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label="Animated isometric drafting illustration of a verified archival ledger stack with an emerald inspection seal"
      className={cn("h-28 w-28 shrink-0 select-none", className)}
    >
      <polygon points="22,82 82,47 138,79 78,114" fill="#FFFFFF" stroke="#0F172A" strokeWidth="1.65" strokeLinejoin="round" />
      <polygon points="22,82 78,114 78,124 22,92" fill="#334155" stroke="#0F172A" strokeWidth="1.65" strokeLinejoin="round" />
      <polygon points="78,114 138,79 138,89 78,124" fill="#E2E8F0" stroke="#0F172A" strokeWidth="1.65" strokeLinejoin="round" />
      <line x1="78" y1="119" x2="138" y2="84" stroke="#94A3B8" strokeWidth="1.1" />
      <line x1="34" y1="86" x2="34" y2="96" stroke="#CBD5E1" strokeWidth="1.75" strokeLinecap="round" />
      <line x1="65" y1="104" x2="65" y2="114" stroke="#CBD5E1" strokeWidth="1.75" strokeLinecap="round" />

      <line x1="34" y1="79" x2="88" y2="110" stroke="#94A3B8" strokeWidth="1.1" />
      <line x1="44" y1="73" x2="98" y2="104" stroke="#94A3B8" strokeWidth="1.1" />
      <line x1="54" y1="67" x2="108" y2="98" stroke="#94A3B8" strokeWidth="1.1" />
      <line x1="64" y1="61" x2="118" y2="92" stroke="#94A3B8" strokeWidth="1.1" />
      <line x1="74" y1="55" x2="128" y2="86" stroke="#94A3B8" strokeWidth="1.1" />
      <line x1="46" y1="93" x2="98" y2="63" stroke="#CBD5E1" strokeWidth="1.1" />
      <line x1="60" y1="101" x2="112" y2="71" stroke="#CBD5E1" strokeWidth="1.1" />

      <g ref={sealRef}>
        <ellipse cx="80" cy="82" rx="22" ry="15" fill="#CBD5E1" stroke="#0F172A" strokeWidth="1.65" />
        <ellipse cx="80" cy="78" rx="22" ry="15" fill="#E2E8F0" stroke="#0F172A" strokeWidth="1.65" />
        <ellipse cx="80" cy="78" rx="16.5" ry="11.2" fill="#FFFFFF" stroke="#0F172A" strokeWidth="1.35" />
        <ellipse ref={discRef} cx="80" cy="78" rx="13" ry="8.8" fill="#16A34A" stroke="#0F172A" strokeWidth="1.35" />
        <polyline
          points="74.5,78 78.5,81.5 86,74.5"
          fill="none"
          stroke="#FFFFFF"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>
    </svg>
  );
}

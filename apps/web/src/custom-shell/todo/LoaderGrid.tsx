import "./loaderGrid.css";

import { cn } from "../../lib/utils";

interface LoaderCell {
  readonly id: string;
  readonly delay: number | null;
}

const chevron: ReadonlyArray<LoaderCell> = Array.from({ length: 9 }, (_, i) => {
  const r = Math.floor(i / 3);
  const c = i % 3;
  return { id: `cell-${r}-${c}`, delay: (c + Math.abs(r - 1)) * 90 };
});

const ORBIT_ORDER = [0, 1, 2, 5, 8, 7, 6, 3];

const orbit: ReadonlyArray<LoaderCell> = Array.from({ length: 9 }, (_, i) => {
  const r = Math.floor(i / 3);
  const c = i % 3;
  const k = ORBIT_ORDER.indexOf(i);
  return { id: `cell-${r}-${c}`, delay: k === -1 ? null : k * 110 };
});

const VARIANTS = {
  dots: { cells: chevron, dur: 650, round: true },
  drive: { cells: chevron, dur: 650, round: false },
  orbit: { cells: orbit, dur: 950, round: false },
} as const satisfies Record<
  string,
  {
    readonly cells: ReadonlyArray<LoaderCell>;
    readonly dur: number;
    readonly round: boolean;
  }
>;

type LoaderGridVariant = keyof typeof VARIANTS;

export function LoaderGrid({
  variant = "dots",
  className,
}: {
  readonly variant?: LoaderGridVariant;
  readonly className?: string;
}) {
  const config = VARIANTS[variant];

  return (
    <span aria-hidden="true" data-loader-grid={variant} className={cn("shrink-0", className)}>
      {config.cells.map((cell) => (
        <span
          key={cell.id}
          className={cn("bg-foreground", config.round ? "rounded-full" : undefined)}
          style={
            cell.delay === null
              ? undefined
              : {
                  animation: `t3-custom-pixel-on ${config.dur}ms ease-in-out ${cell.delay}ms infinite`,
                }
          }
        />
      ))}
    </span>
  );
}

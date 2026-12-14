import { useId } from 'react';

const W = 250;
const H = 65;

// A small decorative trend line with a soft fill, drawn at the bottom of a stat card. The card
// itself states the numbers, so the drawing is hidden from screen readers.
export function Sparkline({ values, color }: { values: number[]; color: string }) {
  const id = `spark${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  if (values.length < 2) return null;
  const max = Math.max(1, ...values);
  const pts = values.map((v, i) => [(i / (values.length - 1)) * W, H - 8 - (Math.max(0, v) / max) * (H - 20)] as const);
  // Quadratic curves through the midpoints keep the line smooth without overshooting.
  let d = `M${pts[0][0]} ${pts[0][1]}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [x, y] = pts[i];
    const [nx, ny] = pts[i + 1];
    d += `Q${x} ${y} ${(x + nx) / 2} ${(y + ny) / 2}`;
  }
  const last = pts[pts.length - 1];
  d += `L${last[0]} ${last[1]}`;
  return (
    <svg className="spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={id} x2="0" y2="1">
          <stop style={{ stopColor: color }} stopOpacity=".32" />
          <stop offset="1" style={{ stopColor: color }} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${d}V${H}H0Z`} fill={`url(#${id})`} />
      <path d={d} style={{ stroke: color }} strokeWidth="2.6" fill="none" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

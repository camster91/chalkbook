import { initials, tileColour } from '../labels';

export function Tile({ name }: { name: string }) {
  return (
    <span className="tile" aria-hidden="true" style={{ background: tileColour(name) }}>
      {initials(name)}
    </span>
  );
}

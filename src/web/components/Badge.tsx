import { Icon, type IconName } from './Icon';

// Status always has a text label; the colour only repeats it.
type Tone = 'positive' | 'warning' | 'negative' | 'info' | 'neutral';

const STATUS: Record<string, [Tone, IconName]> = {
  Paid: ['positive', 'check'],
  Pending: ['warning', 'clock'],
  'Part paid': ['warning', 'clock'],
  Overdue: ['negative', 'circle-alert'],
  Draft: ['info', 'pencil'],
  Void: ['neutral', 'minus'],
  Sent: ['warning', 'clock'],
  Accepted: ['positive', 'check'],
  Declined: ['negative', 'x'],
};

export function Badge({ label, tone, icon }: { label: string; tone?: Tone; icon?: IconName }) {
  return (
    <span className={`sp-badge${tone && tone !== 'neutral' ? ` sp-${tone}` : ''}`}>
      {icon && <Icon name={icon} />}
      {label}
    </span>
  );
}

/** An invoice or quote displayStatus from the API. */
export function StatusBadge({ status }: { status: string }) {
  const [tone, icon] = STATUS[status] ?? (['neutral', 'info'] as const);
  return <Badge label={status} tone={tone} icon={icon} />;
}

/** Shown on any row the AI added that no person has confirmed yet. */
export function AiBadge() {
  return <Badge label="Added by AI" tone="info" icon="sparkles" />;
}

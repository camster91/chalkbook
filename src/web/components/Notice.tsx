import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

type Tone = 'positive' | 'warning' | 'negative' | 'info';
const ICON: Record<Tone, IconName> = { positive: 'circle-check', warning: 'triangle-alert', negative: 'circle-alert', info: 'info' };

// An inline sp-notice. Use role="alert" (alert) only for a new, urgent failure.
export function Notice({ tone = 'info', children, alert }: { tone?: Tone; children: ReactNode; alert?: boolean }) {
  return (
    <div className={`sp-notice sp-${tone}`} role={alert ? 'alert' : undefined}>
      <Icon name={ICON[tone]} />
      <div>{children}</div>
    </div>
  );
}

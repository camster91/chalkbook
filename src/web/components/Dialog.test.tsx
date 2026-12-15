import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Dialog } from './Dialog';

afterEach(cleanup);

function Nested({ outerClose }: { outerClose: () => void }) {
  const [inner, setInner] = useState(false);
  return (
    <Dialog open title="Outer" onClose={outerClose}>
      <input aria-label="Total" defaultValue="45.20" />
      <button type="button" onClick={() => setInner(true)}>
        Remove
      </button>
      <Dialog open={inner} title="Inner" onClose={() => setInner(false)}>
        <p>Sure?</p>
      </Dialog>
    </Dialog>
  );
}

describe('Dialog', () => {
  it('Escape (cancel) in a nested dialog closes only that dialog and returns focus to its opener', () => {
    const outerClose = vi.fn();
    render(<Nested outerClose={outerClose} />);
    const remove = screen.getByRole('button', { name: 'Remove' });
    remove.focus();
    fireEvent.click(remove);
    const inner = screen.getByText('Sure?').closest('dialog')!;
    fireEvent(inner, new Event('cancel', { cancelable: true }));
    expect(screen.queryByText('Sure?')).toBeNull();
    expect(outerClose).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Outer' })).toBeTruthy();
    expect(document.activeElement).toBe(remove);
  });

  it('a backdrop click on a nested dialog closes only that dialog', () => {
    const outerClose = vi.fn();
    render(<Nested outerClose={outerClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    fireEvent.click(screen.getByText('Sure?').closest('dialog')!);
    expect(screen.queryByText('Sure?')).toBeNull();
    expect(outerClose).not.toHaveBeenCalled();
  });
});

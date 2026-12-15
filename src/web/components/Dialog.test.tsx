import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Dialog, useDialogClose, useFormChanges } from './Dialog';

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
    backdropClick(screen.getByText('Sure?').closest('dialog')!);
    expect(screen.queryByText('Sure?')).toBeNull();
    expect(outerClose).not.toHaveBeenCalled();
  });

  it('a click inside the box (its padding included) never closes it; only a click outside it does', () => {
    const onClose = vi.fn();
    render(
      <Dialog open title="Help" onClose={onClose}>
        <p>Text</p>
      </Dialog>,
    );
    const box = screen.getByText('Text').closest('dialog')!;
    placeBox(box);
    // On the dialog element itself but inside its box: its padding, or a gap between parts.
    fireEvent.mouseDown(box, { clientX: 105, clientY: 395 });
    fireEvent.click(box, { clientX: 105, clientY: 395 });
    expect(onClose).not.toHaveBeenCalled();
    // A drag that starts inside and ends outside (selecting text) is not a backdrop click either.
    fireEvent.mouseDown(box, { clientX: 200, clientY: 200 });
    fireEvent.click(box, { clientX: 20, clientY: 20 });
    expect(onClose).not.toHaveBeenCalled();
    backdropClick(box);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

// jsdom lays nothing out: give the dialog a box from (100, 100) to (500, 400).
function placeBox(el: Element) {
  el.getBoundingClientRect = () => ({ left: 100, top: 100, right: 500, bottom: 400, width: 400, height: 300, x: 100, y: 100, toJSON() {} });
}
function backdropClick(el: Element) {
  placeBox(el);
  fireEvent.mouseDown(el, { clientX: 20, clientY: 20 });
  fireEvent.click(el, { clientX: 20, clientY: 20 });
}

function Typed({ onClose }: { onClose: () => void }) {
  const [v, setV] = useState('');
  useFormChanges([v]);
  const cancel = useDialogClose(onClose);
  return (
    <>
      <input aria-label="Km" value={v} onChange={(e) => setV(e.target.value)} />
      <button type="button" onClick={cancel}>
        Cancel
      </button>
    </>
  );
}

describe('Dialog with a form', () => {
  it('closes at once when nothing changed; asks first when the form has typed changes', () => {
    const closed = vi.fn();
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(
      <Dialog open title="Log a trip" onClose={closed}>
        <Typed onClose={closed} />
      </Dialog>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(closed).toHaveBeenCalledTimes(1);
    expect(ask).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Km'), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(ask).toHaveBeenCalledTimes(2);
    expect(closed).toHaveBeenCalledTimes(1);
    ask.mockRestore();
  });
});

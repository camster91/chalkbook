import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { createMemoryRouter, Link, RouterProvider, useNavigate } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UnsavedChangesRoot, UnsavedGuard, useGuardedClose } from './unsaved';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Form() {
  const [text, setText] = useState('');
  return (
    <>
      <UnsavedGuard when={text !== ''} />
      <label>
        Name
        <input value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <Link to="/other">Elsewhere</Link>
    </>
  );
}

const renderForm = () =>
  render(
    <RouterProvider
      router={createMemoryRouter(
        [
          { path: '/', element: <><UnsavedChangesRoot /><Form /></> },
          { path: '/other', element: <p>Other page</p> },
        ],
        { initialEntries: ['/'] },
      )}
    />,
  );

describe('unsaved changes', () => {
  it('leaves without asking when nothing was typed', async () => {
    const ask = vi.spyOn(window, 'confirm');
    renderForm();
    await act(async () => fireEvent.click(screen.getByText('Elsewhere')));
    expect(screen.getByText('Other page')).toBeTruthy();
    expect(ask).not.toHaveBeenCalled();
  });

  it('asks before leaving with typed changes; Cancel stays, OK leaves', async () => {
    const ask = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    renderForm();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ann' } });
    await act(async () => fireEvent.click(screen.getByText('Elsewhere')));
    expect(ask).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Other page')).toBeNull();
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Ann');
    await act(async () => fireEvent.click(screen.getByText('Elsewhere')));
    expect(screen.getByText('Other page')).toBeTruthy();
  });

  it('two open forms: one closing never drops the other form’s guard, whatever the order', async () => {
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
    function Two() {
      const [a, setA] = useState(true);
      const [b, setB] = useState(true);
      return (
        <>
          <UnsavedChangesRoot />
          {a && <UnsavedGuard when />}
          {b && <UnsavedGuard when />}
          <button onClick={() => setA(false)}>Close A</button>
          <button onClick={() => setB(false)}>Close B</button>
          <Link to="/other">Elsewhere</Link>
        </>
      );
    }
    render(
      <RouterProvider
        router={createMemoryRouter(
          [
            { path: '/', element: <Two /> },
            { path: '/other', element: <p>Other page</p> },
          ],
          { initialEntries: ['/'] },
        )}
      />,
    );
    fireEvent.click(screen.getByText('Close A'));
    await act(async () => fireEvent.click(screen.getByText('Elsewhere')));
    expect(ask).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Other page')).toBeNull();
    fireEvent.click(screen.getByText('Close B'));
    await act(async () => fireEvent.click(screen.getByText('Elsewhere')));
    expect(ask).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Other page')).toBeTruthy();
  });

  it('a refresh or closed tab is held back only while there are changes', () => {
    renderForm();
    const clean = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ann' } });
    const dirty = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);
  });

  it('useGuardedClose asks only when dirty', () => {
    const closed = vi.fn();
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
    function Probe({ dirty }: { dirty: boolean }) {
      const close = useGuardedClose(dirty, closed);
      return <button onClick={close}>Close</button>;
    }
    const { rerender } = render(<Probe dirty={false} />);
    fireEvent.click(screen.getByText('Close'));
    expect(closed).toHaveBeenCalledTimes(1);
    rerender(<Probe dirty />);
    fireEvent.click(screen.getByText('Close'));
    expect(ask).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledTimes(1);
  });
});

describe('closing a dirty form that then navigates', () => {
  it('asks once, not twice', async () => {
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(true);
    function Page() {
      const [text, setText] = useState('');
      const navigate = useNavigate();
      const close = useGuardedClose(text !== '', () => navigate('/other'));
      return (
        <>
          <UnsavedGuard when={text !== ''} />
          <label>
            Name
            <input value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          <button onClick={close}>Cancel</button>
        </>
      );
    }
    render(
      <RouterProvider
        router={createMemoryRouter(
          [
            { path: '/', element: <><UnsavedChangesRoot /><Page /></> },
            { path: '/other', element: <p>Other page</p> },
          ],
          { initialEntries: ['/'] },
        )}
      />,
    );
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ann' } });
    await act(async () => fireEvent.click(screen.getByText('Cancel')));
    expect(screen.getByText('Other page')).toBeTruthy();
    expect(ask).toHaveBeenCalledTimes(1);
  });
});

import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { Icon } from './Icon';

// One polite status region for short confirmations of things that can be checked elsewhere.
// Essential errors stay on screen as a Notice instead.
const ToastContext = createContext<(message: string) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const show = useCallback((m: string) => {
    clearTimeout(timer.current);
    setMessage(m);
    timer.current = setTimeout(() => setMessage(''), 4800);
  }, []);
  return (
    <ToastContext.Provider value={show}>
      {children}
      <div className="sp-toast sp-notice sp-positive" role="status">
        {message && (
          <>
            <Icon name="circle-check" />
            <span>{message}</span>
          </>
        )}
      </div>
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);

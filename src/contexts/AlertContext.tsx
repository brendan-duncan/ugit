import React, { createContext, useContext, useState, useCallback, ReactNode } from 'react';
import AlertDialog from '../components/AlertDialog';
import ConfirmDialog from '../components/ConfirmDialog';
import PromptDialog, { PromptOptions } from '../components/PromptDialog';

interface AlertState {
  message: string;
  title?: string;
}

interface ConfirmState {
  message: string;
  title?: string;
  resolve: (value: boolean) => void;
}

interface PromptState extends PromptOptions {
  message: string;
  resolve: (value: string | null) => void;
}

interface AlertContextValue {
  showAlert: (message: string, title?: string) => void;
  showConfirm: (message: string, title?: string) => Promise<boolean>;
  /** Ask for a piece of text. Resolves with null when cancelled. */
  showPrompt: (message: string, options?: PromptOptions) => Promise<string | null>;
}

const AlertContext = createContext<AlertContextValue | undefined>(undefined);

export function useAlert(): AlertContextValue {
  const context = useContext(AlertContext);
  if (context === undefined) {
    throw new Error('useAlert must be used within an AlertProvider');
  }
  return context;
}

interface AlertProviderProps {
  children: ReactNode;
}

export function AlertProvider({ children }: AlertProviderProps) {
  const [alert, setAlert] = useState<AlertState | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [prompt, setPrompt] = useState<PromptState | null>(null);

  const showAlert = useCallback((message: string, title?: string) => {
    setAlert({ message, title });
  }, []);

  const closeAlert = useCallback(() => {
    setAlert(null);
  }, []);

  const showConfirm = useCallback((message: string, title?: string): Promise<boolean> => {
    return new Promise((resolve) => {
      setConfirm({ message, title, resolve });
    });
  }, []);

  const handleConfirmChoice = useCallback((confirmed: boolean) => {
    setConfirm((prev) => {
      if (prev) {
        prev.resolve(confirmed);
        return null;
      }
      return prev;
    });
  }, []);

  const showPrompt = useCallback((message: string, options?: PromptOptions): Promise<string | null> => {
    return new Promise((resolve) => {
      setPrompt({ ...options, message, resolve });
    });
  }, []);

  const closePrompt = useCallback((value: string | null) => {
    setPrompt((prev) => {
      prev?.resolve(value);
      return null;
    });
  }, []);

  return (
    <AlertContext.Provider value={{ showAlert, showConfirm, showPrompt }}>
      {children}
      {alert && (
        <AlertDialog
          message={alert.message}
          title={alert.title}
          onClose={closeAlert}
        />
      )}
      {confirm && (
        <ConfirmDialog
          message={confirm.message}
          title={confirm.title}
          onConfirm={() => handleConfirmChoice(true)}
          onCancel={() => handleConfirmChoice(false)}
        />
      )}
      {prompt && (
        <PromptDialog
          message={prompt.message}
          title={prompt.title}
          defaultValue={prompt.defaultValue}
          placeholder={prompt.placeholder}
          multiline={prompt.multiline}
          okLabel={prompt.okLabel}
          onSubmit={closePrompt}
          onCancel={() => closePrompt(null)}
        />
      )}
    </AlertContext.Provider>
  );
}

import React, { useEffect, useState } from 'react';
import './Dialog.css';
import './AlertDialog.css';

export interface PromptOptions {
  title?: string;
  /** Initial text, selected so typing replaces it. */
  defaultValue?: string;
  placeholder?: string;
  /** Use a text area; Ctrl+Enter submits. */
  multiline?: boolean;
  okLabel?: string;
}

interface PromptDialogProps extends PromptOptions {
  message: string;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}

/** Asks for one piece of text. (Electron doesn't support window.prompt.) */
function PromptDialog({ message, title = 'ugit', defaultValue = '', placeholder, multiline = false, okLabel = 'OK', onSubmit, onCancel }: PromptDialogProps) {
  const [value, setValue] = useState(defaultValue);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onCancel]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'Enter' || (multiline && !e.ctrlKey && !e.metaKey)) return;
    e.preventDefault();
    onSubmit(value);
  };
  const field = {
    className: 'dialog-input', autoFocus: true, value, placeholder, onKeyDown,
    'aria-label': message,
    onFocus: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => e.target.select(),
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setValue(e.target.value),
  };

  return (
    <div className="dialog-overlay" onClick={onCancel}>
      <div className="dialog-content" onClick={(e) => e.stopPropagation()} style={{ minWidth: 440 }}>
        <div className="dialog-header"><h3>{title}</h3></div>
        <div className="dialog-body">
          <div className="alert-dialog-message" style={{ marginBottom: 10 }}>{message}</div>
          {multiline
            ? <textarea {...field} style={{ width: '100%', minHeight: 90, resize: 'vertical', boxSizing: 'border-box' }} />
            : <input type="text" {...field} style={{ width: '100%', boxSizing: 'border-box' }} />}
        </div>
        <div className="dialog-footer">
          <button className="button-primary" onClick={() => onSubmit(value)}>{okLabel}</button>
          <button className="button-secondary" onClick={onCancel}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

export default PromptDialog;

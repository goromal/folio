import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import styles from './EndSessionDialog.module.css';

/** Asks before ending a session. Not window.confirm: in Electron on Wayland, the app
 * ignores the keyboard after a native popup closes, until the window is switched. */
export function EndSessionDialog({ label, onCancel, onConfirm }: {
  label: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    ref.current?.showModal();
    confirmRef.current?.focus(); // showModal focuses the first button; Enter should confirm
  }, []);
  return createPortal(
    <dialog ref={ref} className={styles.dialog} aria-label="End session" onClose={onCancel}
      onClick={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div className={styles.body}>
        <p>End “{label}”? The conversation will be removed.</p>
        <div className={styles.buttons}>
          <button type="button" onClick={onCancel}>Cancel</button>
          <button type="button" ref={confirmRef} className={styles.danger} onClick={onConfirm}>End session</button>
        </div>
      </div>
    </dialog>,
    document.body,
  );
}

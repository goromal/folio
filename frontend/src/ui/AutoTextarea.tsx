import { useCallback, useEffect, useLayoutEffect, useRef, type TextareaHTMLAttributes } from 'react';

/** A textarea that is always tall enough to show all of its text. */
export function AutoTextarea(props: TextareaHTMLAttributes<HTMLTextAreaElement> & { value: string }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLTextAreaElement>(null);

  const fit = useCallback(() => {
    const wrap = wrapRef.current;
    const area = ref.current;
    if (!wrap || !area) return;
    // Hold the wrapper's height while measuring, so the panel around it does not
    // shrink for a moment and lose its scroll position on every keystroke.
    wrap.style.minHeight = `${wrap.offsetHeight}px`;
    area.style.height = 'auto';
    area.style.height = `${area.scrollHeight + area.offsetHeight - area.clientHeight}px`;
    wrap.style.minHeight = '';
  }, []);

  useLayoutEffect(fit, [fit, props.value]);

  // A new width re-wraps the text (rotation, split view, pane shown again).
  useEffect(() => {
    if (!wrapRef.current) return;
    let width = -1;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width === width) return;
      width = entry.contentRect.width;
      fit();
    });
    observer.observe(wrapRef.current);
    return () => observer.disconnect();
  }, [fit]);

  return (
    <div ref={wrapRef}>
      <textarea {...props} ref={ref} style={{ display: 'block', resize: 'none', overflow: 'hidden' }} />
    </div>
  );
}

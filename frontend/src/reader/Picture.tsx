import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Block } from '../api/client';
import styles from './Picture.module.css';

export type Image = NonNullable<Block['images']>[number];

/** A picture's box is fixed from its stored size before the file arrives, so pages don't
 * shift as pictures load. It is as wide as the book asks (or its natural width), but
 * never wider than the column or taller than the page. */
export function Picture({ image }: { image: Image }) {
  const [open, setOpen] = useState(false);
  const { src, width, height, css_width, alt, inline } = image;
  const wanted = css_width ?? `${width}px`;
  if (inline) {
    return (
      <img className={styles.inline} src={src} alt={alt} draggable={false}
        style={{ width: `min(100%, ${wanted})`, aspectRatio: `${width} / ${height}` }} />
    );
  }
  return (
    <span className={styles.figure}>
      <button type="button" className={styles.enlarge} onClick={(e) => { e.stopPropagation(); setOpen(true); }}
        aria-label={alt ? `Enlarge picture: ${alt}` : 'Enlarge picture'}
        style={{
          width: `min(100%, ${wanted}, calc(var(--picture-max-height) * ${width / height}))`,
          aspectRatio: `${width} / ${height}`,
        }}>
        <img src={src} alt="" draggable={false} />
      </button>
      {open && createPortal(<Lightbox image={image} onClose={() => setOpen(false)} />, document.body)}
    </span>
  );
}

/** The picture alone on the screen. Clicking it switches between fitting the screen and
 * a closer look that scrolls; Escape, × or the space around it closes. */
function Lightbox({ image, onClose }: { image: Image; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [zoomed, setZoomed] = useState(false);
  useEffect(() => {
    ref.current?.showModal?.(); // absent in jsdom
  }, []);

  function zoom(e: React.MouseEvent<HTMLImageElement>) {
    e.stopPropagation();
    const img = e.currentTarget;
    const box = img.getBoundingClientRect();
    const at = { x: (e.clientX - box.left) / box.width, y: (e.clientY - box.top) / box.height };
    const on = !zoomed;
    setZoomed(on);
    if (!on) return;
    requestAnimationFrame(() => { // keep the spot that was clicked in the middle
      const view = ref.current;
      if (!view) return;
      view.scrollTo(at.x * img.offsetWidth - view.clientWidth / 2,
        at.y * img.offsetHeight - view.clientHeight / 2);
    });
  }

  // React events bubble through the portal: clicks must not reach the page behind, which
  // opens a passage or turns the page.
  return (
    <dialog ref={ref} className={styles.lightbox} data-zoomed={zoomed || undefined}
      aria-label={image.alt || 'Picture'} onClose={onClose}
      onClick={(e) => { e.stopPropagation(); onClose(); }}>
      <img src={image.src} alt={image.alt} onClick={zoom}
        style={{ '--ratio': image.width / image.height } as React.CSSProperties} />
      <button type="button" className={styles.close} aria-label="Close picture">×</button>
    </dialog>
  );
}

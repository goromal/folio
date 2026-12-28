import type { Block } from '../api/client';
import type { ReactNode } from 'react';
import { Picture } from './Picture';
import styles from './BlockList.module.css';

const MARK_TAGS: Record<string, 'em' | 'strong' | 'sup' | 'sub' | 'span'> = {
  i: 'em', b: 'strong', sup: 'sup', sub: 'sub', sc: 'span',
};

/**
 * The block's text with its marks as inline elements and its in-line pictures. Marks may
 * overlap, so the text is cut at every mark boundary (and picture) and each piece wrapped
 * in all the marks covering it. The characters are exactly `text`: anchors count them,
 * whatever the elements around them.
 */
function markedText({ text, marks = [], images = [] }: Block): ReactNode {
  const known = marks.filter(([, , kind]) => kind in MARK_TAGS);
  const inline = images.filter((image) => image.inline);
  const at = (off: number) => inline.filter((image) => image.off === off)
    .map((image) => <Picture key={image.src} image={image} />);
  if (known.length === 0 && inline.length === 0) return text;
  const cuts = [...new Set([0, text.length, ...known.flatMap(([a, b]) => [a, b]),
    ...inline.map((image) => image.off)])]
    .filter((c) => c <= text.length)
    .sort((a, b) => a - b);
  const pieces = cuts.slice(0, -1).map((from, i) => {
    let piece: ReactNode = text.slice(from, cuts[i + 1]);
    for (const [a, b, kind] of known) {
      if (a > from || b <= from) continue;
      const Mark = MARK_TAGS[kind];
      piece = <Mark key={from} className={kind === 'sc' ? styles.smallCaps : undefined}>{piece}</Mark>;
    }
    return [at(from), piece];
  });
  return [pieces, at(text.length)];
}

/**
 * Renders ordered blocks as the reader DOM contract: one element per block
 * carrying data-block-id + data-block-type, whose text content is exactly the
 * block's text (offsets map directly onto stored anchors). Pictures sit inside the block
 * they hang on, so selections and page positions that land on one still resolve to a
 * block. BlockList.module.css styles each type.
 * `flashBlockId` briefly outlines a block that the agent's view-follow just
 * jumped to.
 */
export function BlockList({
  blocks,
  flashBlockId,
}: {
  blocks: Block[];
  flashBlockId?: number | null;
}) {
  return (
    <>
      {blocks.map((b) => {
        const figures = (b.images ?? []).filter((image) => !image.inline);
        const Tag = b.type === 'heading' ? 'h2' : 'p';
        return (
          <Tag
            key={b.id}
            className={styles.block}
            data-block-id={b.id}
            data-block-type={b.type}
            data-level={b.level ?? undefined}
            style={
              b.id === flashBlockId
                ? { outline: '2px solid var(--accent)', outlineOffset: '2px' }
                : undefined
            }
          >
            {figures.filter((image) => image.off === 0)
              .map((image) => <Picture key={image.src} image={image} />)}
            {markedText(b)}
            {figures.filter((image) => image.off > 0)
              .map((image) => <Picture key={image.src} image={image} />)}
          </Tag>
        );
      })}
    </>
  );
}

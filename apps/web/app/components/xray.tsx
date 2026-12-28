'use client';

import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type Ref,
  useId,
  useRef,
  useState,
} from 'react';

import type { XmlLine } from '../../lib/review/xray-map';
import styles from './xray.module.css';

// The X-ray (design.md, signature interaction 1): a handle dragged across a document. Left of it lies the paper,
// right of it the XML underneath. The review shows the XML of the current draft, a received invoice the XML that
// arrived; both use this slider and this XML listing.

/** Handle position in percent from the left edge. 100 = paper only. */
const CLOSED = 100;
const STEP = 5;
const PAGE = 25;

const clamp = (v: number): number => Math.min(CLOSED, Math.max(0, Math.round(v)));

export interface XraySliderProps {
  readonly label: string;
  readonly hint: string;
  /** Accessible name of the XML pane. */
  readonly region: string;
  /** Spoken value of the slider, given the share of XML showing in percent. */
  readonly valueText: (xmlPercent: number) => string;
  readonly onOpenChange?: (open: boolean) => void;
  readonly paneRef?: Ref<HTMLDivElement>;
  /** What lies underneath. */
  readonly pane: ReactNode;
  /** The paper. */
  readonly children: ReactNode;
}

export function XraySlider({
  label,
  hint,
  region,
  valueText,
  onOpenChange,
  paneRef,
  pane,
  children,
}: XraySliderProps) {
  const [position, setPositionState] = useState(CLOSED);
  const [dragging, setDragging] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const labelId = useId();
  const hintId = useId();
  const open = position < CLOSED;

  const setPosition = (next: number): void => {
    setPositionState(next);
    if (next < CLOSED !== open) onOpenChange?.(next < CLOSED);
  };

  const positionAt = (clientX: number): number => {
    const rect = stage.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return position;
    return clamp(((clientX - rect.left) / rect.width) * 100);
  };

  const drag = {
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      e.currentTarget.setPointerCapture(e.pointerId);
      setDragging(true);
      setPosition(positionAt(e.clientX));
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      if (dragging) setPosition(positionAt(e.clientX));
    },
    onPointerUp: () => {
      setDragging(false);
    },
    onPointerCancel: () => {
      setDragging(false);
    },
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const next: Record<string, number> = {
      ArrowLeft: position - STEP,
      ArrowDown: position - STEP,
      ArrowRight: position + STEP,
      ArrowUp: position + STEP,
      PageDown: position - PAGE,
      PageUp: position + PAGE,
      Home: 0,
      End: CLOSED,
    };
    const value = next[e.key];
    if (value === undefined) return;
    e.preventDefault();
    setPosition(clamp(value));
  };

  return (
    <div className={styles['xray']}>
      <div className={styles['xrayBar']} data-tour="xray">
        <span id={labelId} className={styles['xrayLabel']}>
          {label}
        </span>
        <div
          className={styles['xrayTrack']}
          // The accent fill runs from the left edge to the knob: how much of the paper is still showing.
          style={{ '--xray-pos': `${String(position)}%` } as CSSProperties}
          {...drag}
        >
          <div
            role="slider"
            tabIndex={0}
            aria-labelledby={labelId}
            aria-describedby={hintId}
            aria-orientation="horizontal"
            aria-valuemin={0}
            aria-valuemax={CLOSED}
            aria-valuenow={position}
            aria-valuetext={valueText(CLOSED - position)}
            className={styles['xrayThumb']}
            // Inset by the thumb's radius, so it never sticks out of the track at either end.
            style={{ left: `calc(0.625rem + (100% - 1.25rem) * ${String(position / 100)})` }}
            onKeyDown={onKeyDown}
            data-testid="xray-slider"
          />
        </div>
        <p id={hintId} className={styles['xrayHint']}>
          {hint}
        </p>
      </div>

      <div ref={stage} className={styles['xrayStage']}>
        {children}
        <div
          ref={paneRef}
          className={styles['xrayXml']}
          data-animate={dragging ? undefined : ''}
          role="region"
          aria-label={region}
          // Scrollable, so it must be reachable by keyboard; hidden when the handle rests on the right edge.
          tabIndex={open ? 0 : -1}
          hidden={!open}
          // The pane starts at the handle, so the XML lines start where the paper ends and stay readable.
          style={{ left: `${String(position)}%` }}
          data-testid="xray-xml"
        >
          {pane}
        </div>
        <div
          className={styles['xrayHandle']}
          style={{ left: `${String(position)}%` }}
          aria-hidden="true"
          {...drag}
        />
      </div>
    </div>
  );
}

/** A note or status line at the top of the XML pane. */
export function XrayNote({ status, children }: { status?: boolean; children: ReactNode }) {
  return <p className={styles[status ? 'xrayStatus' : 'xrayNote']}>{children}</p>;
}

/** One XML line in parts: tags (`<ram:ID>`) and the text between them, for the syntax colours. */
function xmlParts(text: string): { readonly tag: boolean; readonly text: string }[] {
  return text
    .split(/(<[^>]+>)/)
    .filter((part) => part !== '')
    .map((part) => ({ tag: part.startsWith('<'), text: part }));
}

export function XmlCode({
  lines,
  linked,
  onHover,
  onPick,
}: {
  readonly lines: readonly XmlLine[];
  /** Field whose line is highlighted. */
  readonly linked: string | undefined;
  readonly onHover: (path: string | undefined) => void;
  readonly onPick: (path: string) => void;
}) {
  return (
    <pre className={styles['xrayCode']}>
      <code>
        {lines.map((l, i) => {
          const path = l.paths[0];
          return (
            <span
              // The XML never changes order between renders of one document.
              key={i}
              className={styles['xrayLine']}
              // Indent by padding, not by the leading spaces: a wrapped line then breaks inside its content, and its
              // continuation stays under the tag.
              style={{ paddingInlineStart: `${String(l.depth)}ch` }}
              data-xml-path={l.paths.length > 0 ? l.paths.join(' ') : undefined}
              data-bt={l.bt}
              data-active={linked !== undefined && l.paths.includes(linked) ? '' : undefined}
              onClick={
                path === undefined
                  ? undefined
                  : () => {
                      onPick(path);
                    }
              }
              onMouseEnter={
                path === undefined
                  ? undefined
                  : () => {
                      onHover(path);
                    }
              }
              onMouseLeave={
                path === undefined
                  ? undefined
                  : () => {
                      onHover(undefined);
                    }
              }
            >
              {xmlParts(l.text.trimStart()).map((part, j) =>
                part.tag ? (
                  <span key={j} className={styles['xmlTag']}>
                    {part.text}
                  </span>
                ) : (
                  part.text
                ),
              )}
              {l.bt === undefined ? null : <span className={styles['xrayBt']}>{l.bt}</span>}
            </span>
          );
        })}
      </code>
    </pre>
  );
}

/** Scrolls the pane (not the page) so that the line of a field is in view. */
export function scrollToXmlField(pane: HTMLDivElement | null, path: string): void {
  const line = pane?.querySelector<HTMLElement>(`[data-xml-path~="${CSS.escape(path)}"]`);
  if (!pane || !line) return;
  const top = line.offsetTop - pane.clientHeight / 2 + line.offsetHeight / 2;
  pane.scrollTo({ top: Math.max(0, top) });
}

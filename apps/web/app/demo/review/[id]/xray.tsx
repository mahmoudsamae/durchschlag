'use client';

import { useTranslations } from 'next-intl';
import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';

import type { ReviewForm } from '../../../../lib/review/model';
import { annotateXml, type XmlLine } from '../../../../lib/review/xray-map';
import type { DraftXmlResult } from '../../../../lib/review/server';
import type { Denied } from './review-actions';
import styles from './review.module.css';

// The X-ray (design.md, signature interaction 1): a handle dragged across the original. Left of it lies the paper,
// right of it the carbon copy underneath: the EN 16931 XML of the CURRENT draft, generated on the server
// (@durchschlag/einvoice is Node code, ADR-0010). Loaded with next/dynamic; the XML is fetched only while the
// handle is pulled, debounced after edits.

/** Handle position in percent from the left edge of the original. 100 = paper only. */
const CLOSED = 100;
const STEP = 5;
const PAGE = 25;
const DEBOUNCE_MS = 300;

type XmlState =
  | { readonly status: 'idle' | 'loading' | 'incomplete' | 'failed' }
  | { readonly status: 'ready'; readonly lines: readonly XmlLine[] };

export interface XrayProps {
  readonly demoId: string;
  /** The server action that makes the XML of the draft (the demo's or the company's). */
  readonly load: (id: string, form: unknown) => Promise<DraftXmlResult | Denied>;
  readonly form: ReviewForm;
  /** Field the reviewer is on (focus or hover); its XML line is highlighted. */
  readonly linked: string | undefined;
  /** Hovering an XML line: the form highlights the matching field. */
  readonly onHover: (path: string | undefined) => void;
  /** Clicking an XML line: the form focuses the matching field. */
  readonly onPick: (path: string) => void;
  readonly children: ReactNode;
}

const clamp = (v: number): number => Math.min(CLOSED, Math.max(0, Math.round(v)));

/** One XML line in parts: tags (`<ram:ID>`) and the text between them, for the syntax colours. */
function xmlParts(text: string): { readonly tag: boolean; readonly text: string }[] {
  return text
    .split(/(<[^>]+>)/)
    .filter((part) => part !== '')
    .map((part) => ({ tag: part.startsWith('<'), text: part }));
}

export default function Xray({ demoId, load, form, linked, onHover, onPick, children }: XrayProps) {
  const t = useTranslations('review.xray');
  const [position, setPosition] = useState(CLOSED);
  const [dragging, setDragging] = useState(false);
  const [xml, setXml] = useState<XmlState>({ status: 'idle' });
  const stage = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const labelId = useId();
  const hintId = useId();
  const open = position < CLOSED;

  // The XML of the current draft, only while the X-ray is open.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setXml((x) => (x.status === 'ready' ? x : { status: 'loading' }));
    const timer = setTimeout(() => {
      load(demoId, form).then(
        (r) => {
          if (cancelled) return;
          if (!('ok' in r)) setXml({ status: 'failed' });
          else if (r.ok) setXml({ status: 'ready', lines: annotateXml(r.xml) });
          else setXml({ status: r.reason === 'incomplete' ? 'incomplete' : 'failed' });
        },
        () => {
          if (!cancelled) setXml({ status: 'failed' });
        },
      );
    }, DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, demoId, form, load]);

  // Keep the linked element in view inside the XML pane (not the page).
  useEffect(() => {
    const pane = overlay.current;
    if (!pane || linked === undefined || xml.status !== 'ready') return;
    const line = pane.querySelector<HTMLElement>(`[data-xml-path~="${CSS.escape(linked)}"]`);
    if (!line) return;
    const top = line.offsetTop - pane.clientHeight / 2 + line.offsetHeight / 2;
    pane.scrollTo({ top: Math.max(0, top) });
  }, [linked, xml]);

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

  const linkedSet = (l: XmlLine): boolean => linked !== undefined && l.paths.includes(linked);

  return (
    <div className={styles['xray']}>
      <div className={styles['xrayBar']}>
        <span id={labelId} className={styles['xrayLabel']}>
          {t('label')}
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
            aria-valuetext={t('valueText', { xml: CLOSED - position })}
            className={styles['xrayThumb']}
            // Inset by the thumb's radius, so it never sticks out of the track at either end.
            style={{ left: `calc(0.625rem + (100% - 1.25rem) * ${String(position / 100)})` }}
            onKeyDown={onKeyDown}
            data-testid="xray-slider"
          />
        </div>
        <p id={hintId} className={styles['xrayHint']}>
          {t('hint')}
        </p>
      </div>

      <div ref={stage} className={styles['xrayStage']}>
        {children}
        <div
          ref={overlay}
          className={styles['xrayXml']}
          data-animate={dragging ? undefined : ''}
          role="region"
          aria-label={t('region')}
          // Scrollable, so it must be reachable by keyboard; hidden when the handle rests on the right edge.
          tabIndex={open ? 0 : -1}
          hidden={!open}
          // The pane starts at the handle, so the XML lines start where the paper ends and stay readable.
          style={{ left: `${String(position)}%` }}
          data-testid="xray-xml"
        >
          {xml.status === 'ready' ? (
            <>
              <p className={styles['xrayNote']}>{t('draft')}</p>
              <pre className={styles['xrayCode']}>
                <code>
                  {xml.lines.map((l, i) => {
                    const path = l.paths[0];
                    return (
                      <span
                        // The XML never changes order between renders of one document.
                        key={i}
                        className={styles['xrayLine']}
                        // Indent by padding, not by the leading spaces: a wrapped line then breaks inside its
                        // content, and its continuation stays under the tag.
                        style={{ paddingInlineStart: `${String(l.depth)}ch` }}
                        data-xml-path={l.paths.length > 0 ? l.paths.join(' ') : undefined}
                        data-bt={l.bt}
                        data-active={linkedSet(l) ? '' : undefined}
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
                        {l.bt === undefined ? null : (
                          <span className={styles['xrayBt']}>{l.bt}</span>
                        )}
                      </span>
                    );
                  })}
                </code>
              </pre>
            </>
          ) : (
            <p className={styles['xrayStatus']}>
              {xml.status === 'incomplete'
                ? t('incomplete')
                : xml.status === 'failed'
                  ? t('failed')
                  : t('loading')}
            </p>
          )}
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

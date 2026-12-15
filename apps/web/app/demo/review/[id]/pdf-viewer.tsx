'use client';

import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist';
import { useEffect, useRef, useState } from 'react';

import type { Box, TextItem } from '../../../../lib/review/locate';
import styles from './review.module.css';

// The original, drawn by PDF.js onto canvases. Loaded with next/dynamic, and PDF.js itself is imported inside the
// effect, so no page pays for it until an original is shown. The worker is served from our origin
// (/pdfjs/pdf.worker.min.mjs, copied at build time), never from a CDN.
// Defense in depth (ADR-0010): no annotation layer and no scripting sandbox are loaded, so PDF JavaScript never runs;
// XFA is off; annotations are not drawn. The eval-based font path of CVE-2024-4367 is gone from PDF.js 6, which is why
// there is no `isEvalSupported` switch left to set (a unit test guards the shipped build).

export interface PdfViewerProps {
  readonly url: string;
  /** Field path -> box in PDF user space. */
  readonly boxes: Readonly<Record<string, Box>>;
  readonly active: string | undefined;
  /** Paths shown with a permanent marker stroke (low confidence). */
  readonly flagged: ReadonlySet<string>;
  readonly onText: (pages: TextItem[][]) => void;
  readonly onPick: (path: string) => void;
  readonly labels: {
    readonly canvas: (page: number, pages: number) => string;
    readonly loading: string;
    readonly failed: string;
  };
}

interface RenderedPage {
  readonly width: number;
  readonly height: number;
  /** PDF user space -> CSS pixels of the page box. */
  readonly toCss: (b: Box) => { left: number; top: number; width: number; height: number };
}

export default function PdfViewer({
  url,
  boxes,
  active,
  flagged,
  onText,
  onPick,
  labels,
}: PdfViewerProps) {
  const host = useRef<HTMLDivElement>(null);
  const canvases = useRef<(HTMLCanvasElement | null)[]>([]);
  const [pageCount, setPageCount] = useState(0);
  const [pages, setPages] = useState<RenderedPage[]>([]);
  const [failed, setFailed] = useState(false);
  const [width, setWidth] = useState(0);
  const onTextRef = useRef(onText);
  onTextRef.current = onText;

  // Follow the width of the pane, so pages always fit.
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const w = Math.floor(entry?.contentRect.width ?? 0);
      setWidth((prev) => (Math.abs(prev - w) > 4 ? w : prev));
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, []);

  // Load the document once, read the text of every page.
  const doc = useRef<PDFDocumentProxy | null>(null);
  useEffect(() => {
    const run = { cancelled: false };
    // A function, not a property read: TypeScript would keep the first check's narrowing across the awaits.
    const stopped = (): boolean => run.cancelled;
    let task: PDFDocumentLoadingTask | undefined;
    void (async () => {
      try {
        const pdfjs = await import('pdfjs-dist');
        pdfjs.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs';
        task = pdfjs.getDocument({ url, enableXfa: false, stopAtErrors: true });
        const pdf = await task.promise;
        if (stopped()) return;
        doc.current = pdf;
        const text: TextItem[][] = [];
        for (let n = 1; n <= pdf.numPages; n += 1) {
          const page = await pdf.getPage(n);
          const content = await page.getTextContent();
          text.push(
            content.items.flatMap((it) =>
              'str' in it
                ? [
                    {
                      str: it.str,
                      transform: it.transform as number[],
                      width: it.width,
                      height: it.height,
                      hasEOL: it.hasEOL,
                    },
                  ]
                : [],
            ),
          );
        }
        if (stopped()) return;
        setPageCount(pdf.numPages);
        onTextRef.current(text);
      } catch {
        if (!stopped()) setFailed(true);
      }
    })();
    return () => {
      run.cancelled = true;
      void task?.destroy();
      doc.current = null;
    };
  }, [url]);

  // Draw every page at the pane width.
  useEffect(() => {
    const pdf = doc.current;
    if (!pdf || pageCount === 0 || width === 0) return;
    const run = { cancelled: false };
    // A function, not a property read: TypeScript would keep the first check's narrowing across the awaits.
    const stopped = (): boolean => run.cancelled;
    const tasks: { cancel: () => void }[] = [];
    void (async () => {
      const { AnnotationMode } = await import('pdfjs-dist');
      const rendered: RenderedPage[] = [];
      for (let n = 1; n <= pageCount; n += 1) {
        const page = await pdf.getPage(n);
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: width / base.width });
        const canvas = canvases.current[n - 1];
        if (!canvas || stopped()) return;
        const ratio = window.devicePixelRatio || 1;
        canvas.width = Math.floor(viewport.width * ratio);
        canvas.height = Math.floor(viewport.height * ratio);
        canvas.style.width = `${String(Math.floor(viewport.width))}px`;
        canvas.style.height = `${String(Math.floor(viewport.height))}px`;
        const task = page.render({
          canvas,
          viewport,
          transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
          annotationMode: AnnotationMode.DISABLE,
        });
        tasks.push(task);
        try {
          await task.promise;
        } catch {
          return;
        }
        rendered.push({
          width: viewport.width,
          height: viewport.height,
          toCss: (b) => {
            const [x1 = 0, y1 = 0] = viewport.convertToViewportPoint(b.x, b.y) as number[];
            const [x2 = 0, y2 = 0] = viewport.convertToViewportPoint(
              b.x + b.width,
              b.y + b.height,
            ) as number[];
            return {
              left: Math.min(x1, x2),
              top: Math.min(y1, y2),
              width: Math.abs(x2 - x1),
              height: Math.abs(y2 - y1),
            };
          },
        });
      }
      if (!stopped()) setPages(rendered);
    })();
    return () => {
      run.cancelled = true;
      for (const t of tasks) t.cancel();
    };
  }, [pageCount, width]);

  // Bring the active field's place into view inside the pane.
  useEffect(() => {
    if (active === undefined) return;
    host.current
      ?.querySelector<HTMLElement>(`[data-path="${CSS.escape(active)}"]`)
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active, pages]);

  if (failed) return <p className={styles['pdfStatus']}>{labels.failed}</p>;

  return (
    <div
      ref={host}
      className={styles['pdfHost']}
      data-surface="sheet"
      aria-busy={pages.length === 0}
    >
      {pageCount === 0 ? <p className={styles['pdfStatus']}>{labels.loading}</p> : null}
      {Array.from({ length: pageCount }, (_, i) => {
        const page = pages[i];
        return (
          <div key={i} className={styles['pdfPage']}>
            <canvas
              ref={(el) => {
                canvases.current[i] = el;
              }}
              role="img"
              aria-label={labels.canvas(i + 1, pageCount)}
            />
            {page
              ? Object.entries(boxes)
                  .filter(([, b]) => b.page === i + 1)
                  .map(([path, b]) => {
                    const r = page.toCss(b);
                    return (
                      // Pointer shortcut only: keyboard users reach every field through the form itself.
                      <div
                        key={path}
                        data-path={path}
                        aria-hidden="true"
                        className={styles['pdfBox']}
                        data-active={path === active ? '' : undefined}
                        data-flagged={flagged.has(path) ? '' : undefined}
                        style={{
                          left: r.left - 2,
                          top: r.top - 2,
                          width: r.width + 4,
                          height: r.height + 4,
                        }}
                        onClick={() => {
                          onPick(path);
                        }}
                      />
                    );
                  })
              : null}
          </div>
        );
      })}
    </div>
  );
}

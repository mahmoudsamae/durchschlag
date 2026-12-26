'use client';

import { useTranslations } from 'next-intl';
import { type ReactNode, useEffect, useRef, useState } from 'react';

import type { ReviewForm } from '../../../../lib/review/model';
import { annotateXml, type XmlLine } from '../../../../lib/review/xray-map';
import type { DraftXmlResult } from '../../../../lib/review/server';
import { scrollToXmlField, XmlCode, XrayNote, XraySlider } from '../../../components/xray';
import type { Denied } from './review-actions';

// The X-ray of the review: the carbon copy underneath is the EN 16931 XML of the CURRENT draft, generated on the
// server (@durchschlag/einvoice is Node code, ADR-0010). Loaded with next/dynamic; the XML is fetched only while the
// handle is pulled, debounced after edits.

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

export default function Xray({ demoId, load, form, linked, onHover, onPick, children }: XrayProps) {
  const t = useTranslations('review.xray');
  const [open, setOpen] = useState(false);
  const [xml, setXml] = useState<XmlState>({ status: 'idle' });
  const pane = useRef<HTMLDivElement>(null);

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

  // Keep the linked element in view inside the XML pane.
  useEffect(() => {
    if (linked !== undefined && xml.status === 'ready') scrollToXmlField(pane.current, linked);
  }, [linked, xml]);

  return (
    <XraySlider
      label={t('label')}
      hint={t('hint')}
      region={t('region')}
      valueText={(share) => t('valueText', { xml: share })}
      onOpenChange={setOpen}
      paneRef={pane}
      pane={
        xml.status === 'ready' ? (
          <>
            <XrayNote>{t('draft')}</XrayNote>
            <XmlCode lines={xml.lines} linked={linked} onHover={onHover} onPick={onPick} />
          </>
        ) : (
          <XrayNote status>
            {xml.status === 'incomplete'
              ? t('incomplete')
              : xml.status === 'failed'
                ? t('failed')
                : t('loading')}
          </XrayNote>
        )
      }
    >
      {children}
    </XraySlider>
  );
}

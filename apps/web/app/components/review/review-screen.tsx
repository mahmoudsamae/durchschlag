'use client';

import {
  type Cents,
  formatCents,
  formatCentsDe,
  type InvoiceState,
  skontoSentence,
  type SimpleEventType,
  transition,
  wantsXrechnung,
  xrechnungOffer,
  ZERO_CENTS,
  VAT_CATEGORIES,
  VAT_CATEGORY_CODES,
  type VatCategoryCode,
} from '@durchschlag/core';
import {
  AnimatedMoney,
  Badge,
  Button,
  Card,
  Checkbox,
  type Command,
  DateInput,
  Field,
  Icon,
  MarginNote,
  NumberInput,
  Seal,
  Select,
  TextInput,
  useToast,
} from '@durchschlag/ui';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import {
  createContext,
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import type { LegalNoteId } from '../../../content/legal-notes';
import { locateFields } from '../../../lib/review/anchors';
import { type CustomerChoice, type ProposalPath, valueAt } from '../../../lib/review/customer';
import type { ReviewSubject } from '../../../lib/review/demo';
import type { Box, TextItem } from '../../../lib/review/locate';
import {
  type AdjustmentForm,
  confidences,
  type Evaluation,
  evaluate,
  fieldId,
  formFromDemo,
  type LineForm,
  LOW_CONFIDENCE,
  notOnOriginal,
  type PrintedKey,
  type ReviewForm,
} from '../../../lib/review/model';
import styles from './review.module.css';
import type { ValidationResult } from '../../../lib/review/validate';
import { CustomerPanel } from './customer-panel';
import { isDenied, type ReviewActions } from './review-actions';
import { usePageCommands } from '../shell/page-commands';
import { useTourPane } from '../tour/tour';
import { StateTrack } from '../state-track';
import { SkontoHint } from './skonto-hint';
import { InfoRow, useWhy } from './why-note';

// Only this route loads the viewer, and only in the browser: PDF.js stays out of every other page's bundle.
const PdfViewer = dynamic(() => import('./pdf-viewer'), { ssr: false });
// The X-ray (slider and XML pane) is lazy too: its XML comes from a server action, only while it is open.
const Xray = dynamic(() => import('./xray'), { ssr: false });

/** Field <-> XML link: the path hovered in the XML, and the setter for the field the pointer is on. */
const LinkContext = createContext<{
  readonly fromXml: string | undefined;
  readonly hoverField: (path: string | undefined) => void;
}>({ fromXml: undefined, hoverField: () => undefined });

/**
 * Provenance marks of an upload (ADR-0014): where a pre-filled value came from, and the record that a person looked
 * at a low-confidence field (focus counts as looking). Demos have no provenance and keep their own flag.
 */
const MarksContext = createContext<{
  readonly sourceOf: (path: string) => string | undefined;
  /** `ai` for a value a model read (the sparkle mark), `look` for any other flagged value (the plain mark). */
  readonly kindOf: (path: string) => 'ai' | 'look';
  readonly look: (path: string) => void;
}>({ sourceOf: () => undefined, kindOf: () => 'look', look: () => undefined });

const UNIT_CODES = ['H87', 'C62', 'HUR', 'DAY', 'MTK', 'MTR', 'KGM', 'LTR'] as const;
/** Checks run this long after the last keystroke. */
const DEBOUNCE_MS = 200;

const NARROW = '(max-width: 63.99rem)';
const subscribeNarrow = (cb: () => void) => {
  const mq = window.matchMedia(NARROW);
  mq.addEventListener('change', cb);
  return () => {
    mq.removeEventListener('change', cb);
  };
};
const useNarrow = (): boolean =>
  useSyncExternalStore(
    subscribeNarrow,
    () => window.matchMedia(NARROW).matches,
    () => false,
  );

interface ReviewFieldProps {
  readonly path: string;
  readonly label: string;
  readonly flag: string | undefined;
  readonly error: ReactNode;
  readonly why?: LegalNoteId | undefined;
  readonly children: ReactNode;
}

/** A form field with marker flag, red-pen error and an optional "Warum?" note. */
function ReviewField({ path, label, flag, error, why, children }: ReviewFieldProps) {
  const w = useWhy(why ?? 'issue-date', label);
  const link = useContext(LinkContext);
  const marks = useContext(MarksContext);
  return (
    <div
      className={link.fromXml === path ? styles['linked'] : undefined}
      onFocus={() => {
        marks.look(path);
      }}
      onMouseEnter={() => {
        link.hoverField(path);
      }}
      onMouseLeave={() => {
        link.hoverField(undefined);
      }}
    >
      <Field
        id={fieldId(path)}
        label={label}
        flag={flag}
        flagKind={marks.kindOf(path)}
        source={marks.sourceOf(path)}
        error={error}
        action={why ? w.button : undefined}
        help={why ? w.note : undefined}
      >
        {children}
      </Field>
    </div>
  );
}

export function ReviewScreen({
  demo,
  actions: act,
}: {
  readonly demo: ReviewSubject;
  /** Those of the session's company, or of the test fixtures (ADR-0017). */
  readonly actions: ReviewActions;
}) {
  const router = useRouter();
  const t = useTranslations('review');
  const tStatus = useTranslations('status');
  const tTrack = useTranslations('track');
  const tShell = useTranslations('shell');
  const toast = useToast();
  const formRef = useRef<HTMLFormElement>(null);
  const locale = useLocale() === 'en' ? 'en' : 'de';
  const [form, setForm] = useState<ReviewForm>(() => formFromDemo(demo));
  // The invoice's place in the core state machine. The demo starts in review; every move is a core transition.
  const [machine, setMachine] = useState<{
    readonly state: InvoiceState;
    readonly previous?: InvoiceState;
  }>({ state: 'in_review' });
  const machineRef = useRef(machine);
  /** Applies core events in order; an illegal one stops there and leaves the state as it is. */
  const apply = (...events: SimpleEventType[]): void => {
    let m = machineRef.current;
    for (const type of events) {
      const next = transition(m.state, { type });
      if (!next.ok) break;
      m = { state: next.value, previous: m.state };
    }
    machineRef.current = m;
    setMachine(m);
  };
  /** Every edit of the draft. After a rejection, the first edit returns the invoice to review. */
  const edit = (change: (f: ReviewForm) => ReviewForm): void => {
    setForm(change);
    if (machineRef.current.state === 'validation_failed') apply('return_to_review');
  };
  // A document titled "Gutschrift" is self-billing in German VAT law (§ 14 Abs. 2 Satz 5 UStG): the type is not guessed,
  // the reviewer chooses it, and "Prüfen" waits for that choice (ADR-0017).
  const [typeChosen, setTypeChosen] = useState(demo.provenance?.selfBillingTitle !== true);
  const [confirming, setConfirming] = useState<'idle' | 'saving'>('idle');
  const [confirmError, setConfirmError] = useState<string>();
  // XRechnung next to the ZUGFeRD PDF: required for a Leitweg-ID, offered with a buyer reference and an email.
  const xrechnungState = xrechnungOffer({
    buyerReference: form.buyerReference,
    buyerEmail: form.buyer.email,
  });
  const [result, setResult] = useState<Evaluation>(() => evaluate(formFromDemo(demo), demo));
  const [active, setActive] = useState<string>();
  const [fieldHover, setFieldHover] = useState<string>();
  const [xmlHover, setXmlHover] = useState<string>();
  const [checking, setChecking] = useState(false);
  const [verdict, setVerdict] = useState<{
    readonly form: ReviewForm;
    readonly result: ValidationResult;
    readonly key: number;
  }>();
  const verdictCount = useRef(0);
  const link = useMemo(() => ({ fromXml: xmlHover, hoverField: setFieldHover }), [xmlHover]);
  const [boxes, setBoxes] = useState<Record<string, Box>>({});
  const [chosenTab, setTab] = useState<'original' | 'fields'>('fields');
  // While the guided tour points at a pane, that pane is open; afterwards the chosen one is back.
  const tab = useTourPane() ?? chosenTab;
  const [announcement, setAnnouncement] = useState('');
  const narrow = useNarrow();
  const summaryHeading = useRef<HTMLHeadingElement>(null);
  const tabsId = useId();
  // In the command palette: the same path as the button (a form submit), so the same guards apply.
  const commands = useMemo<Command[]>(
    () => [
      {
        id: 'review:check',
        label: t('commands.check'),
        group: tShell('groupPage'),
        keywords: 'prüfen check validate kosit',
        icon: <Icon name="check" size="sm" />,
        onSelect: () => {
          formRef.current?.requestSubmit();
        },
      },
    ],
    [t, tShell],
  );
  usePageCommands(commands);

  // Live checks: debounced on every change.
  useEffect(() => {
    const timer = setTimeout(() => {
      setResult(evaluate(form, demo));
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [form, demo]);

  // The customer register (ADR-0020). A value the person took from it counts as looked at, for as long as the field
  // still holds it.
  const [linked, setLinked] = useState<CustomerChoice | undefined>(demo.tenant?.linked);
  const [taken, setTaken] = useState<ReadonlyMap<string, string>>(() => new Map());
  const fromRegister = useCallback(
    (path: string): boolean => {
      const value = taken.get(path);
      return value !== undefined && valueAt(form, path as ProposalPath) === value;
    },
    [taken, form],
  );
  const applyFromRegister = (
    next: ReviewForm,
    customer: CustomerChoice,
    take: ReadonlySet<ProposalPath>,
  ): void => {
    edit(() => next);
    setLinked(customer);
    setTaken((prev) => {
      const map = new Map(prev);
      for (const path of take) map.set(path, valueAt(next, path));
      return map;
    });
  };
  const linkCustomer = (customer: CustomerChoice | undefined): void => {
    setLinked(customer);
    edit((f) => ({ ...f, customerId: customer?.id ?? '' }));
  };
  const [saving, setSaving] = useState<'idle' | 'saving' | 'created' | 'exists' | 'failed'>('idle');
  const [existing, setExisting] = useState<CustomerChoice>();
  const [invalidFields, setInvalidFields] = useState<readonly string[]>([]);
  const saveBuyer = (): void => {
    if (!act.customers) return;
    setSaving('saving');
    setInvalidFields([]);
    act.customers.saveBuyer(demo.id, form).then(
      (r) => {
        if (r.status === 'created') {
          linkCustomer(r.customer);
          setSaving('created');
        } else if (r.status === 'exists') {
          setExisting(r.customer);
          setSaving('exists');
        } else {
          setInvalidFields(r.status === 'invalid' ? r.paths : []);
          setSaving('failed');
        }
      },
      () => {
        setSaving('failed');
      },
    );
  };

  // Every value a model read must be looked at, whatever its confidence (EU AI Act Art. 50, ADR-0015); every other
  // value only when its confidence is low.
  const aiPaths = useMemo(
    () =>
      new Set(
        Object.entries(demo.provenance?.fields ?? {})
          .filter(([, source]) => source === 'ai')
          .map(([p]) => p),
      ),
    [demo],
  );
  const flaggedPaths = useMemo(
    () =>
      new Set([
        ...Object.entries(confidences(demo))
          .filter(([, c]) => c < LOW_CONFIDENCE)
          .map(([p]) => p),
        ...aiPaths,
      ]),
    [demo, aiPaths],
  );
  // Uploads: a low-confidence field stays highlighted until a person has looked at it (focused it); every
  // pre-filled field names its source ("Per Regel erkannt", "Aus Vorlage"). Nothing is accepted automatically.
  const sources = demo.provenance?.fields;
  const [looked, setLooked] = useState<ReadonlySet<string>>(() => new Set());
  const marks = useMemo(
    () => ({
      sourceOf: (path: string) => {
        if (fromRegister(path)) return t('customer.source');
        const source = sources?.[path];
        return source ? t(`source.${source}`) : undefined;
      },
      // Without provenance (the fixture demos) a flag keeps the original mark; with it, only a model's value is AI-marked.
      kindOf: (path: string) =>
        !fromRegister(path) && (!sources || aiPaths.has(path))
          ? ('ai' as const)
          : ('look' as const),
      look: (path: string) => {
        if (!sources || !flaggedPaths.has(path)) return;
        setLooked((prev) => (prev.has(path) ? prev : new Set(prev).add(path)));
      },
    }),
    [sources, flaggedPaths, aiPaths, fromRegister, t],
  );
  const unseen = (p: string): boolean => !looked.has(p) && !fromRegister(p);
  const toLook = sources ? [...flaggedPaths].filter(unseen).length : 0;
  /** Model values nobody has looked at yet: the check does not count as done before they are. */
  const aiToLook = [...aiPaths].filter(unseen);
  const flag = (path: string): string | undefined => {
    if (!flaggedPaths.has(path) || fromRegister(path)) return undefined;
    if (!sources) return t('flag');
    if (looked.has(path)) return undefined;
    const source = sources[path];
    return source ? t(`sourceFlag.${source}`) : t('flag');
  };

  // "Als Vorlage merken": offered after a passed check of an upload whose layout has a fingerprint.
  const [remember, setRemember] = useState<'idle' | 'saving' | 'saved' | 'nothing' | 'failed'>(
    'idle',
  );
  const rememberLayout = (): void => {
    setRemember('saving');
    act.rememberTemplate(demo.id, form).then(
      (r) => {
        setRemember(r.status === 'saved' ? 'saved' : r.status === 'nothing' ? 'nothing' : 'failed');
      },
      () => {
        setRemember('failed');
      },
    );
  };

  const money = (c: Cents): string =>
    locale === 'de' ? formatCentsDe(c) : `${formatCents(c)} EUR`;

  const problemAt = new Map(result.problems.map((p) => [p.path, p.problem]));
  const findingAt = new Map<string, Evaluation['findings'][number]>();
  for (const f of result.findings) {
    if (f.target !== undefined && !findingAt.has(f.target)) findingAt.set(f.target, f);
  }
  const errorFor = (path: string): ReactNode => {
    const problem = problemAt.get(path);
    if (problem) return t(`problems.${problem}`);
    const finding = findingAt.get(path);
    if (!finding) return undefined;
    return (
      <>
        <span className={styles['ruleRef']}>{finding.ruleId}</span> {finding.message[locale]}
      </>
    );
  };

  const goTo = useCallback(
    (path: string) => {
      setActive(path);
      if (narrow) setTab('fields');
      // After a tab switch the field is rendered only in the next frame.
      requestAnimationFrame(() => {
        const el = document.getElementById(fieldId(path));
        el?.scrollIntoView({ block: 'center' });
        el?.focus({ preventScroll: true });
      });
    },
    [narrow],
  );

  /** "Bestätigen": the server checks the form again, stores the draft and queues the validation. */
  const confirmNow = (): void => {
    if (!act.confirm || confirming === 'saving') return;
    setConfirming('saving');
    setConfirmError(undefined);
    act.confirm(demo.id, form).then(
      (r) => {
        if (r.status === 'confirmed' || r.status === 'not_in_review') {
          router.push(`/invoices/${demo.id}`);
          return;
        }
        setConfirming('idle');
        setConfirmError(
          r.status === 'rejected'
            ? (r.findings[0]?.message?.[locale] ?? t('confirm.failed'))
            : t('confirm.failed'),
        );
      },
      () => {
        setConfirming('idle');
        setConfirmError(t('confirm.failed'));
      },
    );
  };

  /** "Prüfen": the real pipeline on the server. The verdict belongs to the form it was given for. */
  const runCheck = (): void => {
    if (locked) return;
    if (!typeChosen) {
      setAnnouncement(t('selfBilling.choose'));
      goTo('documentType');
      return;
    }
    // Values read by a model are checked by a person first: jump to the first one, say why, and do not check yet.
    const firstAi = aiToLook[0];
    if (firstAi !== undefined) {
      setAnnouncement(t('aiLookFirst', { count: aiToLook.length }));
      goTo(firstAi);
      return;
    }
    const now = evaluate(form, demo);
    setResult(now);
    summaryHeading.current?.focus();
    const sent = form;
    if (now.problems.length > 0) {
      verdictCount.current += 1;
      setVerdict({ form: sent, result: { status: 'incomplete' }, key: verdictCount.current });
      setAnnouncement(t('verdict.incomplete'));
      return;
    }
    // To "reviewed" first: from review, after a rejection, or as the retry after a service failure.
    const start: Partial<Record<InvoiceState, SimpleEventType[]>> = {
      in_review: ['approve'],
      validation_failed: ['return_to_review', 'approve'],
      failed: ['retry_validation'],
    };
    apply(...(start[machineRef.current.state] ?? []));
    setChecking(true);
    setAnnouncement(t('verdict.checking'));
    const settle = (r: ValidationResult): void => {
      apply(
        r.status === 'passed'
          ? 'validation_passed'
          : r.status === 'rejected' || r.status === 'incomplete'
            ? 'validation_rejected'
            : 'validation_errored',
      );
      verdictCount.current += 1;
      setVerdict({ form: sent, result: r, key: verdictCount.current });
      setAnnouncement(verdictAnnouncement(r));
      setChecking(false);
      // Visual only: the live region above already says the same to screen readers.
      if (r.status === 'passed')
        toast.show({ title: t('verdict.toastPassed'), tone: 'success', silent: true });
      if (r.status === 'rejected')
        toast.show({
          title: t('verdict.toastRejected', { rule: r.ruleId }),
          tone: 'danger',
          silent: true,
        });
    };
    act.checkDraft(demo.id, sent).then(
      (r) => {
        settle(isDenied(r) ? { status: 'unavailable' } : r);
      },
      () => {
        settle({ status: 'unavailable' });
      },
    );
  };

  /** The sentence under the stamp. The stamp itself shows the rule id, so the sentence does not repeat it. */
  const verdictText = (r: ValidationResult): string => t(`verdict.${r.status}`);
  /** The status announcement: the stamp image is not announced, so here the rejection names its rule. */
  const verdictAnnouncement = (r: ValidationResult): string =>
    r.status === 'rejected'
      ? `${t('verdict.rejectedStamp')} ${r.ruleId}. ${t('verdict.rejected')}`
      : verdictText(r);

  /** Validated drafts are final in this demo (no validated -> in_review transition yet, ADR-0010). */
  const validated = machine.state === 'validated';
  const locked = validated || checking;

  /** The verdict, as long as the form is still the one that was checked. */
  const current = verdict?.form === form ? verdict.result : undefined;

  const onKeyDown = (e: KeyboardEvent<HTMLFormElement>): void => {
    if (e.key !== 'Enter') return;
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      runCheck();
      return;
    }
    // Enter moves on, like a paper form; it never submits half a review.
    if (!(e.target instanceof HTMLInputElement)) return;
    e.preventDefault();
    const controls = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-field]')];
    controls[controls.indexOf(e.target) + 1]?.focus();
  };

  const onText = useCallback(
    (pages: TextItem[][]) => {
      setBoxes(locateFields(pages, demo));
    },
    [demo],
  );

  // ----- setters
  const set = <K extends keyof ReviewForm>(key: K, value: ReviewForm[K]): void => {
    edit((f) => ({ ...f, [key]: value }));
  };
  const setBuyer = (key: keyof ReviewForm['buyer'], value: string): void => {
    edit((f) => ({ ...f, buyer: { ...f.buyer, [key]: value } }));
  };
  const setLine = <K extends keyof LineForm>(i: number, key: K, value: LineForm[K]): void => {
    edit((f) => ({
      ...f,
      lines: f.lines.map((l, k) => (k === i ? { ...l, [key]: value } : l)),
    }));
  };
  const setSkonto = (i: number, key: 'days' | 'percent', value: string): void => {
    edit((f) => ({
      ...f,
      skonto: f.skonto.map((l, k) => (k === i ? { ...l, [key]: value } : l)),
    }));
  };
  const setAdjustment = <K extends keyof AdjustmentForm>(
    list: 'allowances' | 'charges',
    i: number,
    key: K,
    value: AdjustmentForm[K],
  ): void => {
    edit((f) => ({
      ...f,
      [list]: f[list].map((a, k) => (k === i ? { ...a, [key]: value } : a)),
    }));
  };
  const setPrinted = (key: PrintedKey, value: Cents | null): void => {
    edit((f) => ({ ...f, printed: { ...f.printed, [key]: value } }));
  };

  /** Props every editable control gets: DOM marker for Enter-to-next and the PDF link on focus. */
  const control = (path: string) => ({
    'data-field': '',
    onFocus: () => {
      setActive(path);
    },
  });

  const text = (
    path: string,
    label: string,
    value: string,
    onChange: (v: string) => void,
    options: {
      type?: 'text' | 'email';
      inputMode?: 'decimal' | 'text';
      /** Unit inside the field, e.g. "€" for a price. */
      suffix?: string;
      why?: LegalNoteId | undefined;
      autoComplete?: string;
    } = {},
  ) => (
    <ReviewField
      path={path}
      label={label}
      flag={flag(path)}
      error={errorFor(path)}
      why={options.why}
    >
      <TextInput
        type={options.type ?? 'text'}
        inputMode={options.inputMode}
        {...(options.suffix ? { suffix: options.suffix } : {})}
        autoComplete={options.autoComplete ?? 'off'}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
        }}
        {...control(path)}
      />
    </ReviewField>
  );

  /** Dates in the reader's form (14.12.2026 / 14/12/2026); the form keeps ISO, or the text if it is no date. */
  const dateField = (
    path: 'issueDate' | 'deliveryDate' | 'dueDate',
    label: string,
    why?: LegalNoteId,
  ) => (
    <ReviewField path={path} label={label} flag={flag(path)} error={errorFor(path)} why={why}>
      <DateInput
        value={form[path]}
        locale={locale}
        placeholder={t('datePlaceholder')}
        onValueChange={(iso, typed) => {
          set(path, iso ?? typed);
        }}
        {...control(path)}
      />
    </ReviewField>
  );

  const categorySelect = (
    path: string,
    value: VatCategoryCode,
    onChange: (v: VatCategoryCode) => void,
    why?: LegalNoteId,
  ) => (
    <ReviewField
      path={path}
      label={t('fields.category')}
      flag={flag(path)}
      error={errorFor(path)}
      why={why}
    >
      <Select
        value={value}
        onChange={(e) => {
          onChange(e.target.value as VatCategoryCode);
        }}
        {...control(path)}
      >
        {VAT_CATEGORY_CODES.map((code) => (
          <option key={code} value={code}>
            {code} – {VAT_CATEGORIES[code].name[locale]}
          </option>
        ))}
      </Select>
    </ReviewField>
  );

  const adjustments = (list: 'allowances' | 'charges') =>
    form[list].length === 0 ? null : (
      <fieldset className={styles['section']}>
        <legend className={styles['sectionTitle']}>{t(`sections.${list}`)}</legend>
        {form[list].map((a, i) => {
          const at = `${list}[${String(i)}]`;
          return (
            <fieldset key={at} className={styles['item']}>
              <legend className={styles['itemTitle']}>
                {t(list === 'allowances' ? 'fields.allowance' : 'fields.charge', { n: i + 1 })}
              </legend>
              <div className={styles['grid']}>
                <div className={styles['wide']}>
                  {text(`${at}.reason`, t('fields.reason'), a.reason, (v) => {
                    setAdjustment(list, i, 'reason', v);
                  })}
                </div>
                <ReviewField
                  path={`${at}.amount`}
                  label={t('fields.amount')}
                  flag={flag(`${at}.amount`)}
                  error={errorFor(`${at}.amount`)}
                >
                  <NumberInput
                    value={a.amount}
                    suffix="€"
                    onValueChange={(v) => {
                      setAdjustment(list, i, 'amount', v);
                    }}
                    {...control(`${at}.amount`)}
                  />
                </ReviewField>
                {text(
                  `${at}.vatRate`,
                  t('fields.vatRate'),
                  a.vatRate,
                  (v) => {
                    setAdjustment(list, i, 'vatRate', v);
                  },
                  { inputMode: 'decimal' },
                )}
                {categorySelect(`${at}.category`, a.category, (v) => {
                  setAdjustment(list, i, 'category', v);
                })}
              </div>
            </fieldset>
          );
        })}
      </fieldset>
    );

  const totals = result.totals;
  const totalRows: {
    key: string;
    label: string;
    computed: Cents | undefined;
    printed?: PrintedKey;
  }[] = [
    {
      key: 'lineTotal',
      label: t('totals.lineTotal'),
      computed: totals?.lineTotal,
      printed: 'lineTotal',
    },
    ...(form.allowances.length > 0
      ? [
          {
            key: 'allowanceTotal',
            label: t('totals.allowanceTotal'),
            computed: totals?.allowanceTotal,
          },
        ]
      : []),
    ...(form.charges.length > 0
      ? [{ key: 'chargeTotal', label: t('totals.chargeTotal'), computed: totals?.chargeTotal }]
      : []),
    {
      key: 'taxExclusive',
      label: t('totals.taxExclusive'),
      computed: totals?.taxExclusive,
      printed: 'taxExclusive',
    },
    ...(totals?.vat ?? []).map((b, i) => ({
      key: `vat-${String(i)}`,
      label: t('totals.vatGroup', {
        category: b.category,
        rate: b.rate === undefined ? '' : `${b.rate.replace('.', ',')} %`,
      }),
      computed: b.tax,
    })),
    {
      key: 'taxTotal',
      label: t('totals.taxTotal'),
      computed: totals?.taxTotal,
      printed: 'taxTotal',
    },
    {
      key: 'taxInclusive',
      label: t('totals.taxInclusive'),
      computed: totals?.taxInclusive,
      printed: 'taxInclusive',
    },
    { key: 'payable', label: t('totals.payable'), computed: totals?.payable, printed: 'payable' },
  ];
  const labelOf = (key: PrintedKey): string => t(`totals.${key}`);

  const exemption = demo.exemptions[0];
  const fieldsVisible = !narrow || tab === 'fields';
  const originalVisible = !narrow || tab === 'original';

  const originalPane = (
    <Card
      as="section"
      id={`${tabsId}-original`}
      className={styles['originalPane']}
      aria-labelledby={`${tabsId}-original-title`}
      hidden={!originalVisible}
      {...(narrow ? { role: 'tabpanel' } : {})}
      title={t('original.heading')}
      titleId={`${tabsId}-original-title`}
      meta={
        demo.pdf === '' ? undefined : (
          <a
            className={styles['paneLink']}
            href={demo.pdf}
            target="_blank"
            rel="noopener noreferrer"
          >
            <Icon name="document" size="sm" />
            {t('original.open')}
          </a>
        )
      }
    >
      <Xray
        demoId={demo.id}
        load={act.xrayXml}
        form={form}
        linked={fieldHover ?? active}
        onHover={setXmlHover}
        onPick={goTo}
      >
        {demo.pdf === '' ? (
          <p className={styles['summaryLine']} data-testid="no-original">
            {t('original.none')}
          </p>
        ) : (
          <PdfViewer
            url={demo.pdf}
            boxes={boxes}
            active={active}
            flagged={flaggedPaths}
            onText={onText}
            onPick={goTo}
            labels={{
              canvas: (page, pages) => t('original.canvas', { page, pages }),
              loading: t('original.loading'),
              failed: t('original.failed'),
            }}
          />
        )}
      </Xray>
    </Card>
  );

  return (
    <MarksContext value={marks}>
      <LinkContext value={link}>
        <div className={styles['page']}>
          <header className={styles['masthead']}>
            <p className={styles['kicker']}>
              {demo.upload
                ? t.rich('uploadKicker', {
                    name: demo.upload.displayName,
                    // The file name keeps its own case; only the label is set in capitals.
                    file: (chunks) => <span className={styles['fileName']}>{chunks}</span>,
                  })
                : t('kicker')}
            </p>
            <div className={styles['titleRow']}>
              <h1 className={styles['title']}>{t('title')}</h1>
              <Badge state={machine.state} label={tStatus(machine.state)} />
            </div>
            <p className={styles['intro']}>{demo.upload ? t('uploadIntro') : t('intro')}</p>
            {demo.tenant?.correctionOf ? (
              <p className={styles['hint']} data-testid="correction-banner">
                {t('correction.banner', {
                  number: demo.tenant.correctionOf.number,
                  reason: demo.tenant.correctionOf.reason,
                })}
              </p>
            ) : null}
            {typeChosen ? null : (
              <p className={styles['hint']} role="status" data-testid="self-billing-notice">
                {t('selfBilling.notice')}
              </p>
            )}
            <p className={styles['hint']}>{t('keyboardHint')}</p>
            <StateTrack state={machine.state} previous={machine.previous} label={tTrack('label')} />
          </header>

          {narrow ? (
            <div role="tablist" aria-label={t('viewLabel')} className={styles['tabs']}>
              {(['original', 'fields'] as const).map((name) => (
                <button
                  key={name}
                  type="button"
                  role="tab"
                  id={`${tabsId}-tab-${name}`}
                  aria-selected={tab === name}
                  aria-controls={`${tabsId}-${name}`}
                  tabIndex={tab === name ? 0 : -1}
                  className={styles['tab']}
                  onClick={() => {
                    setTab(name);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                      const next = name === 'original' ? 'fields' : 'original';
                      setTab(next);
                      document.getElementById(`${tabsId}-tab-${next}`)?.focus();
                    }
                  }}
                >
                  {t(name === 'original' ? 'tabOriginal' : 'tabFields')}
                </button>
              ))}
            </div>
          ) : null}

          <div className={styles['split']}>
            {originalPane}

            <Card
              as="section"
              id={`${tabsId}-fields`}
              className={styles['fieldsPane']}
              hidden={!fieldsVisible}
              title={t('fieldsHeading')}
              titleId={`${tabsId}-fields-title`}
              meta={
                <span data-testid="fields-meta">
                  {t('fieldsMeta', { count: result.findings.length + result.problems.length })}
                </span>
              }
              {...(narrow
                ? { role: 'tabpanel', 'aria-labelledby': `${tabsId}-tab-fields` }
                : { 'aria-labelledby': `${tabsId}-fields-title` })}
            >
              <form
                ref={formRef}
                noValidate
                className={styles['form']}
                onKeyDown={onKeyDown}
                onSubmit={(e) => {
                  e.preventDefault();
                  runCheck();
                }}
              >
                <section
                  className={styles['summary']}
                  data-tour="check"
                  aria-labelledby={`${tabsId}-summary`}
                >
                  <div className={styles['summaryHead']}>
                    <h2
                      id={`${tabsId}-summary`}
                      ref={summaryHeading}
                      tabIndex={-1}
                      className={styles['sectionTitle']}
                    >
                      {t('checks.title')}
                    </h2>
                    <Button
                      type="submit"
                      size="sm"
                      icon={<Icon name="check" size="sm" />}
                      loading={checking}
                    >
                      {checking ? t('verdict.checking') : t('checks.run')}{' '}
                      <kbd className={styles['kbd']}>{t('checks.shortcut')}</kbd>
                    </Button>
                  </div>
                  {/* The live line until "Prüfen" answers; then the verdict speaks for the same form. */}
                  {current === undefined ? (
                    <p className={styles['summaryLine']} data-testid="check-summary">
                      {result.findings.length === 0
                        ? t('checks.none')
                        : t('checks.count', { count: result.findings.length })}
                      {result.problems.length > 0
                        ? ` ${t('checks.inputs', { count: result.problems.length })}`
                        : ''}
                    </p>
                  ) : null}
                  {toLook > 0 ? (
                    <p className={styles['summaryLine']} data-testid="look-remaining">
                      {t('lookRemaining', { count: toLook })}
                    </p>
                  ) : null}
                  {current !== undefined ? (
                    <div
                      className={styles['verdict']}
                      data-testid="verdict"
                      data-status={current.status}
                    >
                      {current.status === 'passed' || current.status === 'rejected' ? (
                        <Seal
                          // A new verdict is a new seal: it stamps in once.
                          key={verdict?.key}
                          label={t(
                            current.status === 'passed'
                              ? 'verdict.approved'
                              : 'verdict.rejectedStamp',
                          )}
                          detail={
                            current.status === 'passed' ? t('verdict.standard') : current.ruleId
                          }
                          ring={t('verdict.sealRing')}
                          tone={current.status === 'passed' ? 'approved' : 'rejected'}
                          landing
                        />
                      ) : null}
                      <p className={styles['verdictText']}>{verdictText(current)}</p>
                      {current.status === 'passed' && demo.provenance?.canRemember ? (
                        <div className={styles['remember']} data-testid="remember-template">
                          <p className={styles['verdictText']}>{t('template.explain')}</p>
                          {remember === 'saved' ||
                          remember === 'nothing' ||
                          remember === 'failed' ? (
                            <p className={styles['verdictText']} role="status">
                              {t(`template.${remember}`)}
                            </p>
                          ) : (
                            <Button
                              type="button"
                              size="sm"
                              variant="secondary"
                              disabled={toLook > 0}
                              loading={remember === 'saving'}
                              onClick={rememberLayout}
                            >
                              {t('template.button')}
                            </Button>
                          )}
                          {toLook > 0 ? (
                            <p className={styles['verdictText']}>{t('template.lookFirst')}</p>
                          ) : null}
                        </div>
                      ) : null}
                      {current.status === 'passed' && demo.tenant && act.confirm ? (
                        <div className={styles['remember']} data-testid="confirm-review">
                          <p className={styles['verdictText']}>
                            {toLook > 0 ? t('confirm.lookFirst') : t('confirm.explain')}
                          </p>
                          <Button
                            type="button"
                            size="sm"
                            disabled={toLook > 0}
                            loading={confirming === 'saving'}
                            onClick={confirmNow}
                          >
                            {t('confirm.button')}
                          </Button>
                          {confirmError ? (
                            <p className={styles['verdictText']} role="alert">
                              {confirmError}
                            </p>
                          ) : null}
                        </div>
                      ) : null}
                      {current.status === 'passed' && act.customers && !linked ? (
                        <div className={styles['remember']} data-testid="save-customer">
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            disabled={toLook > 0}
                            loading={saving === 'saving'}
                            onClick={saveBuyer}
                          >
                            {t('customer.save')}
                          </Button>
                          {saving === 'exists' && existing ? (
                            <>
                              <p className={styles['verdictText']} role="status">
                                {t('customer.exists', { name: existing.name })}
                              </p>
                              <Button
                                type="button"
                                size="sm"
                                variant="quiet"
                                onClick={() => {
                                  linkCustomer(existing);
                                }}
                              >
                                {t('customer.link')}
                              </Button>
                            </>
                          ) : null}
                          {saving === 'failed' ? (
                            <p className={styles['verdictText']} role="alert">
                              {t('customer.saveFailed', { fields: invalidFields.join(', ') })}
                            </p>
                          ) : null}
                        </div>
                      ) : null}
                      {saving === 'created' ? (
                        <p className={styles['verdictText']} role="status">
                          {t('customer.saved')}
                        </p>
                      ) : null}
                      {validated && !demo.tenant ? (
                        <p className={styles['verdictText']}>
                          {t('verdict.locked')}{' '}
                          {/* A full page load: a fresh draft, back in review. */}
                          <a href={`/styleguide/review/${demo.id}`} className={styles['restart']}>
                            {t('verdict.restart')}
                          </a>
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                  {current?.status === 'rejected' && current.findings.length > 0 ? (
                    <section aria-label={t('verdict.findings')}>
                      <ul className={styles['findings']} data-testid="verdict-findings">
                        {current.findings.map((f, i) => (
                          <li key={`${f.ruleId}-${String(i)}`}>
                            <MarginNote reference={f.ruleId}>
                              {'message' in f ? (
                                f.message[locale]
                              ) : (
                                // A rule core does not know: the validator's own words, as a secondary note.
                                <span className={styles['technical']}>
                                  {t('verdict.technical')} {f.technical}
                                </span>
                              )}{' '}
                              {f.target !== undefined ? (
                                <button
                                  type="button"
                                  className={styles['jump']}
                                  onClick={() => {
                                    if (f.target !== undefined) goTo(f.target);
                                  }}
                                >
                                  {t('checks.jump')}
                                </button>
                              ) : null}
                            </MarginNote>
                          </li>
                        ))}
                      </ul>
                    </section>
                  ) : null}
                  {result.findings.length > 0 && current?.status !== 'rejected' ? (
                    <ul className={styles['findings']}>
                      {result.findings.map((f, i) => (
                        <li key={`${f.ruleId}-${String(i)}`}>
                          <MarginNote reference={f.ruleId}>
                            {f.message[locale]}{' '}
                            {f.target !== undefined ? (
                              <button
                                type="button"
                                className={styles['jump']}
                                onClick={() => {
                                  if (f.target !== undefined) goTo(f.target);
                                }}
                              >
                                {t('checks.jump')}
                              </button>
                            ) : null}
                          </MarginNote>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  <p role="status" className={styles['visuallyHidden']} data-testid="announcement">
                    {announcement}
                  </p>
                </section>

                {/* Everything the reviewer can change; locked while a check runs and once the invoice is validated. */}
                <fieldset
                  disabled={locked}
                  className={styles['lock']}
                  aria-busy={checking || undefined}
                  data-testid="draft-fields"
                >
                  <fieldset className={styles['section']}>
                    <legend className={styles['sectionTitle']}>{t('sections.document')}</legend>
                    <div className={styles['grid']}>
                      <ReviewField
                        path="documentType"
                        label={t('fields.documentType')}
                        flag={flag('documentType')}
                        error={errorFor('documentType')}
                        why="correction"
                      >
                        <Select
                          value={typeChosen ? form.documentType : ''}
                          onChange={(e) => {
                            setTypeChosen(true);
                            set('documentType', e.target.value === '381' ? '381' : '380');
                          }}
                          {...control('documentType')}
                        >
                          {typeChosen ? null : (
                            <option value="" disabled>
                              {t('selfBilling.placeholder')}
                            </option>
                          )}
                          <option value="380">{t('fields.documentType380')}</option>
                          <option value="381">{t('fields.documentType381')}</option>
                        </Select>
                      </ReviewField>
                      {dateField('issueDate', t('fields.issueDate'), 'issue-date')}
                      {form.serviceSameAsIssue ? (
                        <p className={styles['hint']} data-testid="service-same-note">
                          {t('serviceSame.note')}
                        </p>
                      ) : (
                        dateField('deliveryDate', t('fields.deliveryDate'), 'delivery-date')
                      )}
                      <div className={styles['wide']}>
                        <Checkbox
                          label={t('serviceSame.label')}
                          help={t('serviceSame.help')}
                          checked={form.serviceSameAsIssue}
                          data-testid="service-same-checkbox"
                          onChange={(e) => {
                            set('serviceSameAsIssue', e.target.checked);
                          }}
                        />
                      </div>
                      {dateField('dueDate', t('fields.dueDate'))}
                      <div className={styles['wide']}>
                        {text(
                          'buyerReference',
                          t('fields.buyerReference'),
                          form.buyerReference,
                          (v) => {
                            set('buyerReference', v);
                          },
                        )}
                      </div>
                      {demo.tenant ? (
                        <div className={styles['wide']}>
                          <Checkbox
                            label={t('format.label')}
                            help={t(`format.${xrechnungState}`)}
                            checked={wantsXrechnung(xrechnungState, form.xrechnung)}
                            disabled={xrechnungState !== 'offered'}
                            data-testid="xrechnung-checkbox"
                            onChange={(e) => {
                              set('xrechnung', e.target.checked);
                            }}
                          />
                        </div>
                      ) : null}
                    </div>
                  </fieldset>

                  {form.documentType !== '381' ||
                  form.paymentTerms !== '' ||
                  form.skonto.some((l) => l.days !== '' || l.percent !== '') ? (
                    <fieldset className={styles['section']}>
                      <legend className={styles['sectionTitle']}>{t('sections.payment')}</legend>
                      <SkontoHint
                        hint={demo.provenance?.skontoHint}
                        current={form.skonto}
                        onApply={(levels) => {
                          set('skonto', levels);
                        }}
                      />
                      <div className={styles['grid']}>
                        <div className={styles['wide']}>
                          {text(
                            'paymentTerms',
                            t('fields.paymentTerms'),
                            form.paymentTerms,
                            (v) => {
                              set('paymentTerms', v);
                            },
                          )}
                        </div>
                        {form.skonto.map((level, i) => (
                          <Fragment key={i}>
                            {text(
                              `skonto[${String(i)}].days`,
                              t('fields.skontoDays', { n: i + 1 }),
                              level.days,
                              (v) => {
                                setSkonto(i, 'days', v);
                              },
                              { inputMode: 'decimal', why: i === 0 ? 'skonto' : undefined },
                            )}
                            {text(
                              `skonto[${String(i)}].percent`,
                              t('fields.skontoPercent', { n: i + 1 }),
                              level.percent,
                              (v) => {
                                setSkonto(i, 'percent', v);
                              },
                              { inputMode: 'decimal', suffix: '%' },
                            )}
                          </Fragment>
                        ))}
                      </div>
                      {result.invoice?.skonto && result.totals ? (
                        <ul className={styles['hint']} data-testid="skonto-sentences">
                          {result.invoice.skonto.map((level, i) => (
                            <li key={i} lang="de">
                              {skontoSentence(
                                level,
                                result.invoice?.issueDate ?? '',
                                result.totals?.payable ?? ZERO_CENTS,
                              )}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </fieldset>
                  ) : null}

                  <fieldset className={styles['section']}>
                    <legend className={styles['sectionTitle']}>{t('sections.buyer')}</legend>
                    {act.customers ? (
                      <CustomerPanel
                        form={form}
                        search={act.customers.search}
                        locale={locale}
                        linked={linked}
                        suggestion={demo.tenant?.suggestion}
                        disabled={locked}
                        onApply={applyFromRegister}
                        onUnlink={() => {
                          linkCustomer(undefined);
                        }}
                      />
                    ) : null}
                    <div className={styles['grid']}>
                      <div className={styles['wide']}>
                        {text(
                          'buyer.name',
                          t('fields.name'),
                          form.buyer.name,
                          (v) => {
                            setBuyer('name', v);
                          },
                          { autoComplete: 'organization' },
                        )}
                      </div>
                      <div className={styles['wide']}>
                        {text('buyer.street', t('fields.street'), form.buyer.street, (v) => {
                          setBuyer('street', v);
                        })}
                      </div>
                      {text(
                        'buyer.postalCode',
                        t('fields.postalCode'),
                        form.buyer.postalCode,
                        (v) => {
                          setBuyer('postalCode', v);
                        },
                      )}
                      {text('buyer.city', t('fields.city'), form.buyer.city, (v) => {
                        setBuyer('city', v);
                      })}
                      {text('buyer.country', t('fields.country'), form.buyer.country, (v) => {
                        setBuyer('country', v.toUpperCase());
                      })}
                      {text(
                        'buyer.vatId',
                        t('fields.vatId'),
                        form.buyer.vatId,
                        (v) => {
                          setBuyer('vatId', v);
                        },
                        { why: 'buyer-vat-id' },
                      )}
                      <div className={styles['wide']}>
                        {text(
                          'buyer.email',
                          t('fields.email'),
                          form.buyer.email,
                          (v) => {
                            setBuyer('email', v);
                          },
                          { type: 'email' },
                        )}
                      </div>
                    </div>
                  </fieldset>

                  <fieldset className={styles['section']}>
                    <legend className={styles['sectionTitle']}>{t('sections.lines')}</legend>
                    {form.lines.map((l, i) => {
                      const at = `lines[${String(i)}]`;
                      const units: readonly string[] = UNIT_CODES.includes(
                        l.unitCode as (typeof UNIT_CODES)[number],
                      )
                        ? UNIT_CODES
                        : [...UNIT_CODES, l.unitCode];
                      return (
                        <fieldset key={at} className={styles['item']}>
                          <legend className={styles['itemTitle']}>
                            {t('fields.line', { n: i + 1 })}
                          </legend>
                          <div className={styles['grid']}>
                            <div className={styles['wide']}>
                              {text(`${at}.name`, t('fields.lineName'), l.name, (v) => {
                                setLine(i, 'name', v);
                              })}
                            </div>
                            {text(
                              `${at}.quantity`,
                              t('fields.quantity'),
                              l.quantity,
                              (v) => {
                                setLine(i, 'quantity', v);
                              },
                              { inputMode: 'decimal' },
                            )}
                            <ReviewField
                              path={`${at}.unitCode`}
                              label={t('fields.unitCode')}
                              flag={flag(`${at}.unitCode`)}
                              error={errorFor(`${at}.unitCode`)}
                            >
                              <Select
                                value={l.unitCode}
                                onChange={(e) => {
                                  setLine(i, 'unitCode', e.target.value);
                                }}
                                {...control(`${at}.unitCode`)}
                              >
                                {units.map((code) => (
                                  <option key={code} value={code}>
                                    {(UNIT_CODES as readonly string[]).includes(code)
                                      ? t(`units.${code as (typeof UNIT_CODES)[number]}`)
                                      : code}
                                  </option>
                                ))}
                              </Select>
                            </ReviewField>
                            {text(
                              `${at}.unitPrice`,
                              t('fields.unitPrice'),
                              l.unitPrice,
                              (v) => {
                                setLine(i, 'unitPrice', v);
                              },
                              { inputMode: 'decimal', suffix: '€' },
                            )}
                            {text(
                              `${at}.vatRate`,
                              t('fields.vatRate'),
                              l.vatRate,
                              (v) => {
                                setLine(i, 'vatRate', v);
                              },
                              { inputMode: 'decimal', why: i === 0 ? 'vat-rate' : undefined },
                            )}
                            <div className={styles['wide']}>
                              {categorySelect(
                                `${at}.category`,
                                l.category,
                                (v) => {
                                  setLine(i, 'category', v);
                                },
                                i === 0 && demo.regime === 'reverse-charge'
                                  ? 'reverse-charge'
                                  : undefined,
                              )}
                            </div>
                          </div>
                        </fieldset>
                      );
                    })}
                  </fieldset>

                  {adjustments('allowances')}
                  {adjustments('charges')}

                  {exemption ? (
                    <fieldset className={styles['section']}>
                      <legend className={styles['sectionTitle']}>{t('sections.tax')}</legend>
                      {text(
                        'exemptionText',
                        t('fields.exemptionText'),
                        form.exemptionText,
                        (v) => {
                          set('exemptionText', v);
                        },
                        {
                          why:
                            demo.regime === 'kleinunternehmer'
                              ? 'kleinunternehmer'
                              : 'reverse-charge',
                        },
                      )}
                    </fieldset>
                  ) : null}

                  <section className={styles['section']} aria-labelledby={`${tabsId}-totals`}>
                    <h2 id={`${tabsId}-totals`} className={styles['sectionTitle']}>
                      {t('sections.totals')}
                    </h2>
                    {totals === undefined ? (
                      <p className={styles['hint']}>{t('totals.unavailable')}</p>
                    ) : null}
                    <table className={styles['totals']}>
                      <caption className={styles['visuallyHidden']}>{t('totals.caption')}</caption>
                      <thead>
                        <tr>
                          <th scope="col">{t('totals.item')}</th>
                          <th scope="col" className={styles['num']}>
                            {t('totals.computed')}
                          </th>
                          <th scope="col" className={styles['num']}>
                            {t('totals.printed')}
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {totalRows.map((row) => {
                          const path = row.printed ? `printed.${row.printed}` : undefined;
                          const error = path ? errorFor(path) : undefined;
                          const errorId = path ? `${fieldId(path)}-error` : undefined;
                          return [
                            <tr
                              key={row.key}
                              data-total={row.key}
                              className={
                                path !== undefined && xmlHover === path
                                  ? styles['linked']
                                  : undefined
                              }
                            >
                              <th scope="row">{row.label}</th>
                              <td className={styles['num']} data-testid={`computed-${row.key}`}>
                                {row.computed === undefined ? (
                                  '–'
                                ) : (
                                  <AnimatedMoney cents={row.computed} format={money} />
                                )}
                              </td>
                              <td className={styles['num']}>
                                {row.printed && path ? (
                                  <NumberInput
                                    id={fieldId(path)}
                                    aria-label={t('totals.printedLabel', { label: row.label })}
                                    value={form.printed[row.printed]}
                                    suffix="€"
                                    onValueChange={(v) => {
                                      if (row.printed) setPrinted(row.printed, v);
                                    }}
                                    {...(error
                                      ? { 'aria-invalid': true, 'aria-describedby': errorId }
                                      : {})}
                                    {...control(path)}
                                  />
                                ) : null}
                                {row.printed &&
                                form.printed[row.printed] === null &&
                                notOnOriginal(demo, row.printed) ? (
                                  <span className={styles['notPrinted']}>
                                    {t('totals.notPrinted')}
                                  </span>
                                ) : null}
                              </td>
                            </tr>,
                            error ? (
                              <tr key={`${row.key}-error`}>
                                <td colSpan={3}>
                                  <MarginNote id={errorId}>{error}</MarginNote>
                                </td>
                              </tr>
                            ) : null,
                          ];
                        })}
                      </tbody>
                    </table>
                    {result.mismatches.length > 0 ? (
                      <div className={styles['mismatch']} role="note" data-testid="mismatch">
                        <p className={styles['mismatchTitle']}>
                          <Icon name="info" size="sm" />
                          {t('mismatch.title')}
                        </p>
                        <ul>
                          {result.mismatches.map((m) => (
                            <li key={m.key}>
                              {t('mismatch.row', {
                                label: labelOf(m.key),
                                printed: money(m.printed),
                                computed: money(m.computed),
                              })}
                            </li>
                          ))}
                        </ul>
                        <p>{t('mismatch.hint')}</p>
                      </div>
                    ) : null}
                  </section>
                </fieldset>

                <section className={styles['section']} aria-labelledby={`${tabsId}-master`}>
                  <h2 id={`${tabsId}-master`} className={styles['sectionTitle']}>
                    {t('sections.master')}
                  </h2>
                  <dl className={styles['info']}>
                    <InfoRow id={fieldId('number')} term={t('fields.number')} why="invoice-number">
                      {t('fields.numberValue')}
                    </InfoRow>
                    <InfoRow id={fieldId('seller')} term={t('fields.seller')}>
                      {demo.master.seller.name}
                    </InfoRow>
                    <InfoRow term={t('fields.sellerTaxId')} why="seller-tax-id">
                      <span className={styles['mono']}>
                        {demo.master.seller.vatId ?? demo.master.seller.taxRegistrationId ?? '–'}
                      </span>
                    </InfoRow>
                    <InfoRow term={t('fields.iban')}>
                      <span className={styles['mono']}>
                        {demo.master.payment.iban.replace(/(.{4})(?=.)/g, '$1 ')}
                      </span>
                    </InfoRow>
                  </dl>
                </section>

                <section className={styles['section']} aria-labelledby={`${tabsId}-legal`}>
                  <h2 id={`${tabsId}-legal`} className={styles['sectionTitle']}>
                    {t('sections.legal')}
                  </h2>
                  <dl className={styles['info']}>
                    <InfoRow term={t('fields.einvoice')} why="einvoice-obligation">
                      {t('fields.einvoiceValue')}
                    </InfoRow>
                    <InfoRow term={t('fields.transition')} why="einvoice-transition">
                      {t('fields.transitionValue')}
                    </InfoRow>
                    {demo.regime === 'kleinunternehmer' ? (
                      <InfoRow term={t('fields.smallBusiness')} why="kleinunternehmer-einvoice">
                        {t('fields.smallBusinessValue')}
                      </InfoRow>
                    ) : null}
                    <InfoRow term={t('fields.archive')} why="retention">
                      {t('fields.archiveValue')}
                    </InfoRow>
                  </dl>
                </section>
              </form>
            </Card>
          </div>
        </div>
      </LinkContext>
    </MarksContext>
  );
}

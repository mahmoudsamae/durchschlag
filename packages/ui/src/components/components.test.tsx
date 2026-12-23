import { cents, INVOICE_STATES, type Cents } from '@durchschlag/core';
import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import {
  Badge,
  Button,
  Checkbox,
  DateInput,
  Dialog,
  DialogContent,
  DialogTrigger,
  Field,
  Icon,
  ICON_NAMES,
  MotionProvider,
  MarginNote,
  Meter,
  NumberInput,
  PACKAGE_NAME,
  Select,
  Sheet,
  Skeleton,
  Seal,
  STATE_TONE,
  Table,
  TableCell,
  TableHeaderCell,
  TextInput,
  ToastProvider,
  useToast,
} from '../index.js';
import { formatAmountDe, parseAmountDe } from './money-text.js';

const user = userEvent.setup();

describe('package', () => {
  it('exposes its package name', () => {
    expect(PACKAGE_NAME).toBe('@durchschlag/ui');
  });
});

describe('Meter', () => {
  it('has a name, reads out its text, and stays full above the limit (after a downgrade)', () => {
    render(<Meter label="Plätze" value={7} max={3} text="7 von 3" />);
    const meter = screen.getByRole('meter', { name: 'Plätze' });
    expect(meter.getAttribute('aria-valuetext')).toBe('7 von 3');
    expect(meter.getAttribute('aria-valuenow')).toBe('3');
    expect(meter.hasAttribute('data-full')).toBe(true);
    expect((meter.firstElementChild as HTMLElement).style.inlineSize).toBe('100%');
  });
});

describe('Button', () => {
  it('is a real button of type "button" by default and reacts to Enter and Space', async () => {
    const onClick = vi.fn();
    render(
      <Button variant="danger" onClick={onClick}>
        Löschen
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Löschen' });
    expect(button).toHaveProperty('type', 'button');
    expect(button.className).toContain('danger');
    button.focus();
    await user.keyboard('{Enter}');
    await user.keyboard(' ');
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  it.each(['primary', 'secondary', 'quiet', 'danger'] as const)(
    'renders the %s variant',
    (variant) => {
      render(<Button variant={variant}>Weiter</Button>);
      expect(screen.getByRole('button').className).toContain(variant);
    },
  );
});

describe('Field + TextInput', () => {
  it('links label, help and error to the control', () => {
    render(
      <Field
        label="Rechnungsnummer"
        help="Steht oben rechts."
        error="Bitte geben Sie eine Nummer ein."
        required
      >
        <TextInput />
      </Field>,
    );
    const input = screen.getByLabelText('Rechnungsnummer');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input).toHaveProperty('required', true);
    const describedBy = (input.getAttribute('aria-describedby') ?? '').split(' ');
    const texts = describedBy.map((id) => document.getElementById(id)?.textContent);
    expect(texts).toEqual(['Bitte geben Sie eine Nummer ein.', 'Steht oben rechts.']);
  });

  it('is plain and valid without help or error', () => {
    render(
      <Field label="Name">
        <TextInput />
      </Field>,
    );
    const input = screen.getByLabelText('Name');
    expect(input.hasAttribute('aria-invalid')).toBe(false);
    expect(input.hasAttribute('aria-describedby')).toBe(false);
  });

  it('announces a flag with the control and keeps the action outside the label', () => {
    render(
      <Field
        label="Menge"
        flag="KI-gestützt erkannt · bitte prüfen"
        action={<button type="button">Warum?</button>}
      >
        <TextInput />
      </Field>,
    );
    const input = screen.getByLabelText('Menge');
    const describedBy = (input.getAttribute('aria-describedby') ?? '').split(' ');
    expect(describedBy.map((id) => document.getElementById(id)?.textContent)).toEqual([
      'KI-gestützt erkannt · bitte prüfen',
    ]);
    expect(input.closest('[data-flagged]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Warum?' }).closest('label')).toBeNull();
  });

  it('names the source of a pre-filled value quietly, and lets a flag say it instead', () => {
    const { rerender } = render(
      <Field label="Datum" source="Per Regel erkannt">
        <TextInput />
      </Field>,
    );
    const input = screen.getByLabelText('Datum');
    const ids = (input.getAttribute('aria-describedby') ?? '').split(' ');
    expect(ids.map((id) => document.getElementById(id)?.textContent)).toEqual([
      'Per Regel erkannt',
    ]);
    expect(input.closest('[data-flagged]')).toBeNull();
    rerender(
      <Field label="Datum" source="Per Regel erkannt" flag="Per Regel erkannt · bitte prüfen">
        <TextInput />
      </Field>,
    );
    expect(screen.getAllByText(/Per Regel erkannt/)).toHaveLength(1);
  });
});

describe('Field flag kinds', () => {
  it('the AI flag has the sparkle frame; a plain look flag has neither the frame nor the sparkle', () => {
    const { container, rerender } = render(
      <Field label="Menge" flag="KI-gestützt erkannt · bitte prüfen">
        <TextInput />
      </Field>,
    );
    expect(container.querySelector('[data-flag-kind="ai"]')).not.toBeNull();
    expect(container.querySelector('svg')).not.toBeNull();
    expect(container.querySelector('[class*="aiFrame"]')).not.toBeNull();
    rerender(
      <Field label="Menge" flag="Per Regel erkannt · bitte prüfen" flagKind="look">
        <TextInput />
      </Field>,
    );
    expect(container.querySelector('[data-flag-kind="look"]')).not.toBeNull();
    expect(container.querySelector('svg')).toBeNull();
    expect(container.querySelector('[class*="aiFrame"]')).toBeNull();
    // Still announced with the control.
    const input = screen.getByLabelText('Menge');
    const ids = (input.getAttribute('aria-describedby') ?? '').split(' ');
    expect(ids.map((id) => document.getElementById(id)?.textContent)).toEqual([
      'Per Regel erkannt · bitte prüfen',
    ]);
  });
});

describe('money text (de-DE)', () => {
  it.each([
    ['1.234,56', 123456],
    ['1234,5', 123450],
    ['12', 1200],
    ['12,', 1200],
    ['-0,05', -5],
    ['1.234.567,89 €', 123456789],
    [' 7,10 ', 710],
  ])('parses %j to %i cents', (text, expected) => {
    expect(parseAmountDe(text)).toBe(expected);
  });

  it.each(['', 'abc', '1,234', '12,345', '1.23,4', '1.2345', '--1', '1e3'])(
    'rejects %j',
    (text) => {
      expect(parseAmountDe(text)).toBeNull();
    },
  );

  it('formats through core without the currency sign', () => {
    expect(formatAmountDe(cents(123456789))).toBe('1.234.567,89');
    expect(formatAmountDe(cents(-5))).toBe('-0,05');
  });
});

describe('NumberInput', () => {
  function Harness({ onValue }: { onValue: (v: Cents | null) => void }) {
    const [value, setValue] = useState<Cents | null>(cents(1999));
    return (
      <Field label="Betrag">
        <NumberInput
          value={value}
          suffix="€"
          onValueChange={(v) => {
            setValue(v);
            onValue(v);
          }}
        />
      </Field>
    );
  }

  it('shows cents in German format, emits integer cents and reformats on blur', async () => {
    const onValue = vi.fn();
    render(<Harness onValue={onValue} />);
    const input = screen.getByLabelText<HTMLInputElement>('Betrag');
    expect(input.value).toBe('19,99');
    expect(input.inputMode).toBe('decimal');
    expect(input.className).toContain('input');

    await user.clear(input);
    await user.type(input, '1234,5');
    expect(onValue).toHaveBeenLastCalledWith(123450);
    await user.tab();
    expect(input.value).toBe('1.234,50');
  });

  it('marks text that is not an amount as invalid and emits null', async () => {
    const onValue = vi.fn();
    render(<Harness onValue={onValue} />);
    const input = screen.getByLabelText<HTMLInputElement>('Betrag');
    await user.clear(input);
    await user.type(input, '12,345');
    expect(onValue).toHaveBeenLastCalledWith(null);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    await user.tab();
    expect(input.value).toBe('12,345');
  });
});

describe('Select', () => {
  it('is a labelled native select operable by keyboard', async () => {
    render(
      <Field label="Steuersatz">
        <Select defaultValue="19">
          <option value="19">19 %</option>
          <option value="7">7 %</option>
        </Select>
      </Field>,
    );
    const select = screen.getByLabelText<HTMLSelectElement>('Steuersatz');
    await user.selectOptions(select, '7');
    expect(select.value).toBe('7');
  });
});

describe('Checkbox', () => {
  it('toggles with Space and describes itself with its help text', async () => {
    render(<Checkbox label="Kleinunternehmer" help="§ 19 UStG" />);
    const box = screen.getByRole('checkbox', { name: 'Kleinunternehmer' });
    expect(box.getAttribute('aria-describedby')).toBeTruthy();
    box.focus();
    await user.keyboard(' ');
    expect(box).toHaveProperty('checked', true);
  });
});

describe('Badge', () => {
  it('has a tone for every invoice state of the core state machine', () => {
    expect(Object.keys(STATE_TONE).sort()).toEqual([...INVOICE_STATES].sort());
  });

  it('renders the given label and the state', () => {
    render(<Badge state="validation_failed" label="Prüfung fehlgeschlagen" />);
    const badge = screen.getByText('Prüfung fehlgeschlagen');
    expect(badge.getAttribute('data-state')).toBe('validation_failed');
    expect(badge.className).toContain('problem');
  });
});

describe('Sheet, Table, MarginNote, Skeleton', () => {
  it('marks the sheet as a paper surface', () => {
    render(
      <Sheet as="section" aria-label="Rechnung">
        Inhalt
      </Sheet>,
    );
    expect(screen.getByRole('region', { name: 'Rechnung' }).getAttribute('data-surface')).toBe(
      'sheet',
    );
  });

  it('right-aligns numeric cells', () => {
    render(
      <Table caption="Positionen">
        <thead>
          <tr>
            <TableHeaderCell>Leistung</TableHeaderCell>
            <TableHeaderCell numeric>Betrag</TableHeaderCell>
          </tr>
        </thead>
        <tbody>
          <tr>
            <TableCell>Beratung</TableCell>
            <TableCell numeric>1.200,00</TableCell>
          </tr>
        </tbody>
      </Table>,
    );
    expect(screen.getByRole('table', { name: 'Positionen' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Betrag' }).className).toContain('numeric');
    expect(screen.getByRole('cell', { name: '1.200,00' }).className).toContain('numeric');
  });

  it('writes the margin note with its rule reference', () => {
    render(<MarginNote reference="BR-CO-15">Die Summe stimmt nicht.</MarginNote>);
    expect(screen.getByText('BR-CO-15').parentElement?.textContent).toBe(
      'BR-CO-15Die Summe stimmt nicht.',
    );
  });

  it('hides the skeleton from assistive technology', () => {
    const { container } = render(<Skeleton width="10rem" />);
    expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true');
  });
});

describe('Dialog', () => {
  it('opens from the keyboard, traps focus inside, and closes with Escape back to the trigger', async () => {
    render(
      <Dialog>
        <DialogTrigger asChild>
          <Button>Stornieren</Button>
        </DialogTrigger>
        <DialogContent
          title="Rechnung stornieren?"
          description="Es wird eine Stornorechnung erstellt."
          closeLabel="Schließen"
          actions={<Button variant="danger">Stornieren bestätigen</Button>}
        />
      </Dialog>,
    );
    const trigger = screen.getByRole('button', { name: 'Stornieren' });
    trigger.focus();
    await user.keyboard('{Enter}');
    const dialog = screen.getByRole('dialog', { name: 'Rechnung stornieren?' });
    expect(dialog.contains(document.activeElement)).toBe(true);
    await user.tab();
    await user.tab();
    expect(dialog.contains(document.activeElement)).toBe(true);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('gives focus back to the opener when it is opened by state, without a Trigger', async () => {
    function Opener() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <Button
            onClick={() => {
              setOpen(true);
            }}
          >
            Exportieren
          </Button>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent title="Export" closeLabel="Schließen" />
          </Dialog>
        </>
      );
    }
    render(<Opener />);
    const opener = screen.getByRole('button', { name: 'Exportieren' });
    opener.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('dialog', { name: 'Export' })).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});

describe('Toast', () => {
  function Trigger() {
    const toast = useToast();
    return (
      <Button
        onClick={() => {
          toast.show({ title: 'Gespeichert', tone: 'success' });
        }}
      >
        Speichern
      </Button>
    );
  }

  it('shows a toast with a labelled close button', async () => {
    render(
      <ToastProvider
        label="Hinweis"
        viewportLabel="Hinweise ({hotkey})"
        closeLabel="Hinweis schließen"
      >
        <Trigger />
      </ToastProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Speichern' }));
    expect(await screen.findByText('Gespeichert')).toBeTruthy();
    const close = screen.getByRole('button', { name: 'Hinweis schließen' });
    await user.click(close);
    expect(screen.queryByText('Gespeichert')).toBeNull();
  });

  it('refuses to work outside its provider', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => render(<Trigger />)).toThrow('useToast must be used inside <ToastProvider>');
  });
});

describe('Icon', () => {
  it.each(ICON_NAMES)('renders %s as a decorative svg by default', (name) => {
    const { container } = render(<Icon name={name} />);
    const svg = container.querySelector('svg');
    expect(svg?.getAttribute('aria-hidden')).toBe('true');
  });

  it('becomes a named image with a label', () => {
    render(<Icon name="warning" label="Warnung" weight="thin" size="lg" />);
    expect(screen.getByRole('img', { name: 'Warnung' })).toBeTruthy();
  });
});

describe('motion', () => {
  it('stamps the seal in inside the motion provider and keeps its accessible name', () => {
    render(
      <MotionProvider>
        <Seal label="GEPRÜFT" detail="EN 16931" ring="EN 16931 · KOSIT" landing />
      </MotionProvider>,
    );
    expect(screen.getByRole('img', { name: 'GEPRÜFT, EN 16931' })).toBeTruthy();
  });

  it('re-renders the badge with the new state', () => {
    const { rerender } = render(
      <MotionProvider>
        <Badge state="in_review" label="Zu prüfen" />
      </MotionProvider>,
    );
    rerender(
      <MotionProvider>
        <Badge state="validated" label="Validiert" />
      </MotionProvider>,
    );
    expect(screen.getByText('Validiert').getAttribute('data-state')).toBe('validated');
    expect(screen.queryByText('Zu prüfen')).toBeNull();
  });

  it('gives the icon-only dialog close button its accessible name', async () => {
    render(
      <MotionProvider>
        <Dialog defaultOpen>
          <DialogContent title="Titel" closeLabel="Schließen" />
        </Dialog>
      </MotionProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Schließen' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });
});

describe('DateInput', () => {
  function Harness({
    onValue,
    locale = 'de',
    initial = '2026-12-14',
  }: {
    onValue: (iso: string | null, text: string) => void;
    locale?: 'de' | 'en';
    initial?: string;
  }) {
    const [value, setValue] = useState(initial);
    return (
      <Field label="Rechnungsdatum">
        <DateInput
          value={value}
          locale={locale}
          onValueChange={(iso, text) => {
            setValue(iso ?? text);
            onValue(iso, text);
          }}
        />
      </Field>
    );
  }

  it('shows the German form, emits ISO and tidies on blur', async () => {
    const onValue = vi.fn();
    render(<Harness onValue={onValue} />);
    const input = screen.getByLabelText<HTMLInputElement>('Rechnungsdatum');
    expect(input.type).toBe('text');
    expect(input.value).toBe('14.12.2026');
    await user.clear(input);
    await user.type(input, '1.2.2026');
    expect(onValue).toHaveBeenLastCalledWith('2026-02-01', '1.2.2026');
    await user.tab();
    expect(input.value).toBe('01.02.2026');
  });

  it('shows the English form day first', () => {
    render(<Harness onValue={vi.fn()} locale="en" />);
    expect(screen.getByLabelText<HTMLInputElement>('Rechnungsdatum').value).toBe('14/12/2026');
  });

  it('marks a date that does not exist as invalid, emits null and keeps the text', async () => {
    const onValue = vi.fn();
    render(<Harness onValue={onValue} />);
    const input = screen.getByLabelText<HTMLInputElement>('Rechnungsdatum');
    await user.clear(input);
    await user.type(input, '29.02.2025');
    expect(onValue).toHaveBeenLastCalledWith(null, '29.02.2025');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    await user.tab();
    expect(input.value).toBe('29.02.2025');
    await user.clear(input);
    await user.type(input, '29.02.2024');
    expect(onValue).toHaveBeenLastCalledWith('2024-02-29', '29.02.2024');
    expect(input.getAttribute('aria-invalid')).toBeNull();
  });

  it('is not invalid when empty: whether it is required is up to the owner', async () => {
    render(<Harness onValue={vi.fn()} />);
    const input = screen.getByLabelText<HTMLInputElement>('Rechnungsdatum');
    await user.clear(input);
    expect(input.getAttribute('aria-invalid')).toBeNull();
  });
});

describe('TextInput as a number field', () => {
  it('right-aligns decimal and numeric input in mono, and leaves plain text alone', () => {
    render(
      <>
        <TextInput aria-label="Text" />
        <TextInput aria-label="Menge" inputMode="decimal" />
        <TextInput aria-label="Anzahl" inputMode="numeric" />
      </>,
    );
    expect(screen.getByLabelText('Text').className).not.toContain('numeric');
    expect(screen.getByLabelText('Menge').className).toContain('numeric');
    expect(screen.getByLabelText('Anzahl').className).toContain('numeric');
    expect(screen.getByLabelText('Menge').getAttribute('inputmode')).toBe('decimal');
  });

  it('shows the suffix inside the field, hidden from assistive technology, label unchanged', () => {
    render(
      <Field label="Einzelpreis netto">
        <TextInput inputMode="decimal" suffix="€" />
      </Field>,
    );
    const input = screen.getByRole('textbox', { name: 'Einzelpreis netto' });
    const suffix = screen.getByText('€');
    expect(suffix.getAttribute('aria-hidden')).toBe('true');
    expect(suffix.parentElement).toBe(input.parentElement);
    expect(input.className).toContain('withSuffix');
  });

  it('without a suffix the input is not wrapped', () => {
    const { container } = render(<TextInput aria-label="Menge" inputMode="decimal" />);
    expect(container.firstElementChild?.tagName).toBe('INPUT');
  });
});

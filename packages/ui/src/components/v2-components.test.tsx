import { cents, type Cents } from '@durchschlag/core';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import {
  AnimatedMoney,
  Button,
  Card,
  Field,
  interpolateCents,
  MotionProvider,
  TextInput,
} from '../index.js';
import { formatAmountDe } from './money-text.js';

const user = userEvent.setup();
const euro = (c: Cents) => `${formatAmountDe(c)} €`;

describe('interpolateCents', () => {
  it('is exact at both ends', () => {
    expect(interpolateCents(cents(10_000), cents(25_630), 0)).toBe(10_000);
    expect(interpolateCents(cents(10_000), cents(25_630), 1000)).toBe(25_630);
    expect(interpolateCents(cents(25_630), cents(-1), 1000)).toBe(-1);
  });

  it('returns whole cents for every step, rising and falling, and clamps the progress', () => {
    for (const [from, to] of [
      [0, 1],
      [0, 999_999_99],
      [25_630, 3],
      [-500, 500],
    ] as const) {
      let previous: number = from;
      for (let p = 0; p <= 1000; p += 7) {
        const value = interpolateCents(cents(from), cents(to), p);
        expect(Number.isSafeInteger(value)).toBe(true);
        // Monotonic: never overshoots or turns back.
        expect(to >= from ? value >= previous : value <= previous).toBe(true);
        previous = value;
      }
    }
    expect(interpolateCents(cents(0), cents(100), 2000)).toBe(100);
    expect(interpolateCents(cents(0), cents(100), -5)).toBe(0);
  });
});

describe('AnimatedMoney', () => {
  it('shows the exact value at once and tells screen readers only the final value', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    try {
      const { container, rerender } = render(
        <MotionProvider>
          <AnimatedMoney cents={cents(23_000)} format={euro} />
        </MotionProvider>,
      );
      const figures = () => container.querySelector('[aria-hidden="true"]')?.textContent;
      expect(figures()).toBe('230,00 €');
      rerender(
        <MotionProvider>
          <AnimatedMoney cents={cents(25_630)} format={euro} />
        </MotionProvider>,
      );
      expect(screen.getByText('256,30 €', { selector: '.visually-hidden' })).toBeTruthy();
      act(() => {
        vi.advanceTimersByTime(100);
      });
      const middle = figures();
      expect(middle).not.toBe('256,30 €');
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(figures()).toBe('256,30 €');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Button loading', () => {
  it('stays focusable, says it is busy and ignores clicks', async () => {
    const onClick = vi.fn();
    render(
      <Button loading onClick={onClick}>
        Prüfen
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Prüfen' });
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.hasAttribute('disabled')).toBe(false);
    await user.click(button);
    expect(onClick).not.toHaveBeenCalled();
    button.focus();
    expect(document.activeElement).toBe(button);
  });
});

describe('Card', () => {
  it('renders a titled region and records the pointer for the spotlight', () => {
    render(
      <Card title="Erkannte Felder" titleId="fields" aria-labelledby="fields" meta="0 Fehler">
        Inhalt
      </Card>,
    );
    const region = screen.getByRole('region', { name: 'Erkannte Felder' });
    expect(screen.getByRole('heading', { level: 2, name: 'Erkannte Felder' })).toBeTruthy();
    fireEvent.pointerMove(region, { clientX: 40, clientY: 12 });
    expect(region.style.getPropertyValue('--spot-x')).toBe('40px');
    expect(region.style.getPropertyValue('--spot-y')).toBe('12px');
  });
});

describe('Field flag (AI low confidence)', () => {
  it('announces the note with the control and marks it with a decorative sparkle', () => {
    render(
      <Field label="Leistungsdatum" flag="KI-gestützt erkannt · bitte prüfen">
        <TextInput defaultValue="12.12.2026" />
      </Field>,
    );
    const input = screen.getByRole('textbox', { name: 'Leistungsdatum' });
    const note = document.getElementById(input.getAttribute('aria-describedby') ?? '');
    expect(note?.textContent).toBe('KI-gestützt erkannt · bitte prüfen');
    expect(note?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });
});

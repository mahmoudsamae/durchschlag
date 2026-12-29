import { act, fireEvent, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { placeCard, TourCard } from '../index.js';

beforeAll(() => {
  // jsdom has neither.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
});

const user = userEvent.setup();

function Tour({ onClose = () => {} }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);
  const opener = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    onClose();
  };
  return (
    <>
      <button
        ref={opener}
        onClick={() => {
          setStep(0);
          setOpen(true);
        }}
      >
        Hilfe
      </button>
      <TourCard
        open={open}
        step={step}
        steps={3}
        title={`Titel ${String(step + 1)}`}
        labels={{
          progress: `Schritt ${String(step + 1)} von 3`,
          next: 'Weiter',
          back: 'Zurück',
          finish: 'Fertig',
          close: 'Rundgang beenden',
        }}
        target={null}
        onNext={() => {
          if (step === 2) close();
          else setStep(step + 1);
        }}
        onBack={() => {
          setStep(step - 1);
        }}
        onClose={close}
        returnFocus={() => opener.current}
      >
        <p>
          Text <a href="#norm">§ 14 UStG</a>
        </p>
      </TourCard>
    </>
  );
}

const open = async (onClose?: () => void) => {
  render(<Tour {...(onClose ? { onClose } : {})} />);
  await user.click(screen.getByRole('button', { name: 'Hilfe' }));
};

describe('TourCard', () => {
  it('is a dialog named by its step, starts on "Weiter" and keeps the focus there', async () => {
    await open();
    expect(screen.getByRole('dialog', { name: 'Titel 1' })).toBeTruthy();
    const next = screen.getByRole('button', { name: 'Weiter' });
    expect(document.activeElement).toBe(next);
    await user.keyboard('{Enter}');
    expect(screen.getByRole('dialog', { name: 'Titel 2' })).toBeTruthy();
    expect(document.activeElement).toBe(next);
  });

  it('announces step, title and text in one live region, and every link exists once', async () => {
    await open();
    const live = screen.getByRole('dialog').querySelector('[aria-live="polite"]');
    expect(live?.textContent).toBe('Schritt 1 von 3Titel 1Text § 14 UStG');
    expect(screen.getAllByRole('link')).toHaveLength(1);
  });

  it('moves with the arrow keys, not before the first step, and ends after the last', async () => {
    await open();
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByText('Schritt 1 von 3')).toBeTruthy();
    await user.keyboard('{ArrowRight}{ArrowRight}{ArrowLeft}');
    expect(screen.getByText('Schritt 2 von 3')).toBeTruthy();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('button', { name: 'Fertig' })).toBeTruthy();
    await user.keyboard('{ArrowRight}');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Escape ends it and gives the focus back to what opened it', async () => {
    const onClose = vi.fn();
    await open(onClose);
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Hilfe' }));
  });

  it('keeps Tab inside, and a click beside the card does not end it', async () => {
    await open();
    for (let i = 0; i < 6; i++) {
      await user.tab();
      expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
    }
    fireEvent.pointerDown(document.body);
    fireEvent.click(document.body);
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('"Zurück" on the first step does nothing and stays focusable', async () => {
    await open();
    await user.keyboard('{ArrowRight}');
    const back = screen.getByRole('button', { name: 'Zurück' });
    await user.click(back);
    expect(screen.getByText('Schritt 1 von 3')).toBeTruthy();
    expect(document.activeElement).toBe(back);
    expect(back.getAttribute('aria-disabled')).toBe('true');
    await user.click(back);
    expect(screen.getByText('Schritt 1 von 3')).toBeTruthy();
  });
});

describe('placeCard', () => {
  const view = { width: 1440, height: 900 };
  const card = { width: 384, height: 240 };
  it('stands below, above, beside, or in the corner', () => {
    expect(placeCard({ top: 100, left: 300, width: 100, height: 40 }, card, view)).toEqual({
      top: 152,
      left: 300,
    });
    expect(placeCard({ top: 800, left: 300, width: 100, height: 40 }, card, view)).toEqual({
      top: 548,
      left: 300,
    });
    expect(placeCard({ top: 50, left: 100, width: 600, height: 800 }, card, view)).toEqual({
      top: 50,
      left: 712,
    });
    expect(placeCard({ top: 0, left: 0, width: 1440, height: 900 }, card, view)).toEqual({
      top: 644,
      left: 1040,
    });
  });

  it('is always inside the window', () => {
    for (let top = -400; top <= 1200; top += 90)
      for (let left = -200; left <= 1500; left += 130) {
        const p = placeCard({ top, left, width: 200, height: 60 }, card, view);
        expect(p.top).toBeGreaterThanOrEqual(16);
        expect(p.left).toBeGreaterThanOrEqual(16);
        expect(p.top + card.height).toBeLessThanOrEqual(view.height - 16);
        expect(p.left + card.width).toBeLessThanOrEqual(view.width - 16);
      }
  });
});

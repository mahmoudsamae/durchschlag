import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { CommandPalette, Drawer, filterCommands, MotionProvider, type Command } from '../index.js';

const user = userEvent.setup();

const labels = {
  title: 'Befehle',
  placeholder: 'Befehl oder Seite suchen',
  empty: 'Nichts gefunden.',
  count: (n: number) => `${String(n)} Treffer`,
};

function commands(onSelect = vi.fn()): Command[] {
  return [
    { id: 'baeckerei', label: 'Bäckerei Muster GmbH', group: 'Seiten', onSelect },
    { id: 'styleguide', label: 'Gestaltungssystem', group: 'Seiten', onSelect },
    { id: 'dark', label: 'Darstellung: Nacht', group: 'Anzeige', keywords: 'dunkel', onSelect },
  ];
}

function Palette({ list }: { list: Command[] }) {
  const [open, setOpen] = useState(true);
  return (
    <MotionProvider>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
        }}
      >
        öffnen
      </button>
      <CommandPalette open={open} onOpenChange={setOpen} commands={list} labels={labels} />
    </MotionProvider>
  );
}

describe('filterCommands', () => {
  it('matches every word, ignores case and umlauts, and searches keywords and groups', () => {
    const list = commands();
    expect(filterCommands(list, '').map((c) => c.id)).toEqual(['baeckerei', 'styleguide', 'dark']);
    expect(filterCommands(list, 'backerei').map((c) => c.id)).toEqual(['baeckerei']);
    expect(filterCommands(list, 'DUNKEL').map((c) => c.id)).toEqual(['dark']);
    expect(filterCommands(list, 'seiten gestalt').map((c) => c.id)).toEqual(['styleguide']);
    expect(filterCommands(list, 'xyz')).toEqual([]);
  });
});

describe('CommandPalette', () => {
  it('is a dialog with a combobox that points at the active option', async () => {
    render(<Palette list={commands()} />);
    const dialog = await screen.findByRole('dialog', { name: 'Befehle' });
    const input = screen.getByRole('combobox', { name: 'Befehl oder Seite suchen' });
    expect(dialog.contains(input)).toBe(true);
    expect(document.activeElement).toBe(input);
    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(3);
    expect(input.getAttribute('aria-activedescendant')).toBe(options[0]?.id);
    expect(options[0]?.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('group', { name: 'Seiten' })).toBeTruthy();
  });

  it('moves with the arrow keys (wrapping) and runs the active command with Enter', async () => {
    const onSelect = vi.fn();
    const list = commands(onSelect);
    render(<Palette list={list} />);
    const input = await screen.findByRole('combobox');
    await user.keyboard('{ArrowUp}');
    expect(input.getAttribute('aria-activedescendant')).toBe(screen.getAllByRole('option')[2]?.id);
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}');
    expect(onSelect).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('filters while typing, announces the count and shows an empty state', async () => {
    render(<Palette list={commands()} />);
    await screen.findByRole('combobox');
    await user.keyboard('nacht');
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Darstellung: Nacht']);
    expect(screen.getByText('1 Treffer')).toBeTruthy();
    await user.keyboard('zzz');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.getByText('Nichts gefunden.')).toBeTruthy();
    expect(screen.getByRole('combobox').hasAttribute('aria-activedescendant')).toBe(false);
  });

  it('closes with Escape and returns focus to the opener', async () => {
    render(<Palette list={commands()} />);
    await screen.findByRole('combobox');
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    await user.click(screen.getByRole('button', { name: 'öffnen' }));
    expect(document.activeElement).toBe(await screen.findByRole('combobox'));
  });
});

describe('Drawer', () => {
  it('is a named dialog that traps focus and closes with its button', async () => {
    function Menu() {
      const [open, setOpen] = useState(true);
      return (
        <MotionProvider>
          <Drawer open={open} onOpenChange={setOpen} title="Menü" closeLabel="Schließen">
            <a href="/styleguide">Gestaltungssystem</a>
          </Drawer>
        </MotionProvider>
      );
    }
    render(<Menu />);
    const dialog = await screen.findByRole('dialog', { name: 'Menü' });
    expect(dialog.contains(document.activeElement)).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Schließen' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });
});

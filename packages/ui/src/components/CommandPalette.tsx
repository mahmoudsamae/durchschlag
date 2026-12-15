'use client';

import * as RadixDialog from '@radix-ui/react-dialog';
import { AnimatePresence, useReducedMotion } from 'motion/react';
import * as m from 'motion/react-m';
import { useId, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react';

import { DURATION_MS, EASE, seconds } from '../motion.js';
import styles from './CommandPalette.module.css';
import { cx } from './cx.js';
import { Icon } from './Icon.js';
import { useReturnFocus } from './return-focus.js';

// Ctrl/Cmd+K palette. Radix Dialog supplies focus trap, Escape and scroll lock; the search field is an ARIA
// combobox that keeps focus while the arrow keys move the active option (aria-activedescendant), so screen
// readers announce each option without focus leaving the input. The opener owns the keyboard shortcut.

export interface Command {
  readonly id: string;
  readonly label: string;
  /** Group heading, e.g. "Seiten". Groups appear in the order of their first command. */
  readonly group: string;
  /** Extra words that should find this command (not shown). */
  readonly keywords?: string;
  readonly icon?: ReactNode;
  readonly onSelect: () => void;
}

export interface CommandPaletteLabels {
  readonly title: string;
  readonly placeholder: string;
  readonly empty: string;
  /** Announced after each keystroke, e.g. (n) => `${n} Treffer`. */
  readonly count: (n: number) => string;
}

export interface CommandPaletteProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly commands: readonly Command[];
  readonly labels: CommandPaletteLabels;
}

const normalize = (text: string): string =>
  text
    .toLocaleLowerCase('de')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '');

/** Commands whose label or keywords contain every word of the query, in their original order. */
export function filterCommands(commands: readonly Command[], query: string): Command[] {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  return commands.filter((c) => {
    const haystack = normalize(`${c.label} ${c.group} ${c.keywords ?? ''}`);
    return words.every((w) => haystack.includes(w));
  });
}

export function CommandPalette({ open, onOpenChange, commands, labels }: CommandPaletteProps) {
  const reduce = useReducedMotion() ?? false;
  const returnFocus = useReturnFocus();
  const transition = { duration: reduce ? 0 : seconds(DURATION_MS.fast), ease: EASE.out };

  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open ? (
          <RadixDialog.Portal forceMount>
            <RadixDialog.Overlay forceMount asChild>
              <m.div
                className={styles['overlay']}
                initial={{ opacity: 0 }}
                animate={{ opacity: 0.5 }}
                exit={{ opacity: 0 }}
                transition={transition}
              />
            </RadixDialog.Overlay>
            <RadixDialog.Content forceMount asChild aria-describedby={undefined} {...returnFocus}>
              <m.div
                className={styles['panel']}
                initial={reduce ? false : { opacity: 0, scale: 0.98, y: -6 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={reduce ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0 }}
                transition={transition}
              >
                <RadixDialog.Title className="visually-hidden">{labels.title}</RadixDialog.Title>
                <PaletteBody
                  commands={commands}
                  labels={labels}
                  onDone={() => {
                    onOpenChange(false);
                  }}
                />
              </m.div>
            </RadixDialog.Content>
          </RadixDialog.Portal>
        ) : null}
      </AnimatePresence>
    </RadixDialog.Root>
  );
}

// Mounted fresh on every open, so query and active option start empty without an effect.
function PaletteBody({
  commands,
  labels,
  onDone,
}: {
  commands: readonly Command[];
  labels: CommandPaletteLabels;
  onDone: () => void;
}) {
  const id = useId();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const results = useMemo(() => filterCommands(commands, query), [commands, query]);
  const current = Math.min(active, Math.max(results.length - 1, 0));
  const optionId = (i: number) => `${id}-option-${String(i)}`;
  const groups = [...new Set(results.map((c) => c.group))];

  const run = (command: Command | undefined) => {
    if (!command) return;
    onDone();
    command.onSelect();
  };

  const move = (next: number) => {
    const count = results.length;
    if (count === 0) return;
    const index = (next + count) % count;
    setActive(index);
    document.getElementById(optionId(index))?.scrollIntoView({ block: 'nearest' });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      move(current + 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      move(current - 1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      run(results[current]);
    }
  };

  return (
    <>
      <div className={styles['search']}>
        <Icon name="search" size="sm" tone="muted" />
        <input
          className={styles['input']}
          role="combobox"
          aria-expanded={results.length > 0}
          aria-autocomplete="list"
          aria-label={labels.placeholder}
          {...(results.length > 0
            ? { 'aria-controls': `${id}-list`, 'aria-activedescendant': optionId(current) }
            : {})}
          placeholder={labels.placeholder}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
        />
      </div>
      {results.length > 0 ? (
        <div id={`${id}-list`} role="listbox" aria-label={labels.title} className={styles['list']}>
          {groups.map((group) => (
            <div
              key={group}
              role="group"
              aria-labelledby={`${id}-${group}`}
              className={styles['group']}
            >
              <div id={`${id}-${group}`} role="presentation" className={styles['groupLabel']}>
                {group}
              </div>
              {results.map((command, index) =>
                command.group === group ? (
                  <div
                    key={command.id}
                    id={optionId(index)}
                    role="option"
                    aria-selected={index === current}
                    className={cx(styles['option'], index === current && styles['active'])}
                    onMouseMove={() => {
                      if (index !== current) setActive(index);
                    }}
                    onClick={() => {
                      run(command);
                    }}
                  >
                    <span className={styles['optionIcon']}>
                      {command.icon ?? <Icon name="arrowRight" size="sm" />}
                    </span>
                    {command.label}
                  </div>
                ) : null,
              )}
            </div>
          ))}
        </div>
      ) : (
        <p className={styles['empty']}>{labels.empty}</p>
      )}
      <p className="visually-hidden" aria-live="polite">
        {labels.count(results.length)}
      </p>
    </>
  );
}

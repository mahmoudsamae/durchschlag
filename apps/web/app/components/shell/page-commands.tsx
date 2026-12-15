'use client';

import type { Command } from '@durchschlag/ui';
import { createContext, use, useEffect, useState, type ReactNode } from 'react';

// Pages add their own entries to the command palette ("Prüfen" on the review screen). The shell owns the
// palette; a page registers while it is mounted and the entries disappear with it.

type Register = (commands: readonly Command[]) => () => void;

const RegisterContext = createContext<Register>(() => () => {});
const CommandsContext = createContext<readonly Command[]>([]);

export function PageCommandsProvider({ children }: { children: ReactNode }) {
  const [commands, setCommands] = useState<readonly Command[]>([]);
  const [register] = useState<Register>(() => (next: readonly Command[]) => {
    setCommands(next);
    return () => {
      setCommands((current) => (current === next ? [] : current));
    };
  });
  return (
    <RegisterContext value={register}>
      <CommandsContext value={commands}>{children}</CommandsContext>
    </RegisterContext>
  );
}

/** Registers commands for as long as the calling component is mounted. Pass a memoized array. */
export function usePageCommands(commands: readonly Command[]): void {
  const register = use(RegisterContext);
  useEffect(() => register(commands), [register, commands]);
}

export const useRegisteredCommands = (): readonly Command[] => use(CommandsContext);

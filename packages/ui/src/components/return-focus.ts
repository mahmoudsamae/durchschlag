import { useRef } from 'react';

/**
 * Radix Dialog sends focus back to its Trigger on close. The command palette and the drawer open from a
 * shortcut or from a button that is not a Radix Trigger, so Radix would have nowhere to go: remember the
 * element that had focus when the dialog opened and return there. Spread onto Radix `Dialog.Content`.
 */
export function useReturnFocus() {
  const previous = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus: () => {
      const active = document.activeElement;
      previous.current = active instanceof HTMLElement ? active : null;
    },
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault();
      previous.current?.focus();
      previous.current = null;
    },
  };
}

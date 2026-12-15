import { INVOICE_STATES, type InvoiceState, TRANSITIONS } from '@durchschlag/core';

// The state track (design.md, signature interaction 4), derived from the core state machine only: no state, order
// or branch is written down here. The main line follows INVOICE_STATES as long as each state leads to the next one;
// every other state is a branch, attached to the states it can be reached from.

/** uploaded -> extracting -> … -> sent: each step is a transition to the next state of INVOICE_STATES. */
export function mainLine(): InvoiceState[] {
  const line: InvoiceState[] = [];
  let at: InvoiceState | undefined = INVOICE_STATES[0];
  while (at !== undefined) {
    line.push(at);
    const next: InvoiceState | undefined = INVOICE_STATES[INVOICE_STATES.indexOf(at) + 1];
    at =
      next !== undefined && TRANSITIONS.some((t) => t.from === line.at(-1) && t.to === next)
        ? next
        : undefined;
  }
  return line;
}

export interface Branch {
  readonly state: InvoiceState;
  /** Main-line state it branches off from. A state with two origins (failed) has two branches. */
  readonly from: InvoiceState;
  /** Where it can go back to on the main line, if anywhere. */
  readonly back: readonly InvoiceState[];
}

export function branches(): Branch[] {
  const main = mainLine();
  return INVOICE_STATES.filter((s) => !main.includes(s)).flatMap((state) => {
    const back = TRANSITIONS.filter((t) => t.from === state && main.includes(t.to)).map(
      (t) => t.to,
    );
    return TRANSITIONS.filter((t) => t.to === state && main.includes(t.from)).map((t) => ({
      state,
      from: t.from,
      back,
    }));
  });
}

export interface TrackPosition {
  /** Main-line states already passed: drawn as stamped. */
  readonly done: readonly InvoiceState[];
  /** The main-line state where the sheet is, or where its branch leaves the line. */
  readonly station: InvoiceState;
  /** The branch the sheet is on, if it left the main line. */
  readonly branch: Branch | undefined;
}

/**
 * Where the sheet stands. `previous` (the state before the last transition) tells a branch with two origins apart,
 * e.g. failed after extracting or after reviewed (ADR-0007); without it, the first origin is used.
 */
export function positionOf(state: InvoiceState, previous?: InvoiceState): TrackPosition {
  const main = mainLine();
  if (main.includes(state)) {
    return { done: main.slice(0, main.indexOf(state)), station: state, branch: undefined };
  }
  const options = branches().filter((b) => b.state === state);
  const branch = options.find((b) => b.from === previous) ?? options[0];
  if (!branch) throw new RangeError(`state ${state} is neither on the main line nor a branch`);
  // The origin itself was reached, so it is done as well.
  return { done: main.slice(0, main.indexOf(branch.from) + 1), station: branch.from, branch };
}

# @durchschlag/ui

Design tokens and shared components for the "paper with data inside" direction ([design.md](../../docs/design.md), [ADR-0010](../../docs/adr/0010-ui-foundation.md)). React 19 is a peer dependency.

- **Tokens:** `src/styles/tokens.css` is the only place with raw values. Apps import `@durchschlag/ui/styles.css` once (tokens + base styles).
- **Components:** Button, Field, TextInput, NumberInput (money in integer cents, de-DE), Select (native), Checkbox, Sheet, Table, MarginNote, Stamp, Badge, Dialog, Toast, Skeleton, Icon; MotionProvider wraps the app.
- **Rules checked by tests:** every text/background pair in `CONTRAST_PAIRS` meets WCAG AA (grain included), no literal colors in component CSS, motion tokens equal in CSS and TS, a Badge tone for every core invoice state.
- **New paper surface?** Give it `data-surface="sheet"`, so the role tokens resolve to their light values on the dark desk.

**Must NOT contain:** data fetching, business logic, database or AI imports, or copy hard-coded in components (all text comes in as props from the message files of the app). Only `components/Icon.tsx` imports the icon set.

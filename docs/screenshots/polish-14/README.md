# Polish 14: before and after

German UI, fictitious company "Muster Café GmbH" on the local development database. Every invoice was made through the real flow: sign-in link from Mailpit, company and master data, upload of eval fixtures (`docx-simple`, `docx-mixed-vat`, `xlsx-simple`, `xlsx-allowances`, `docx-unusual-a`), review, confirm, finalize, and one Storno (`RE-2026-0002`, corrected by `RK-2026-0001`). Nothing real.

File names: `<page>-<light|dark>-<desktop|mobile>.png`. Desktop is 1440 × 900, mobile 390 × 844.

- `before/` is `main` at 2605f09 (served by `next dev` with the dev overlay hidden). The export "dialog" of `before/` is the inline export panel, photographed as an element, because the dialog did not exist yet.
- `after/` is this branch (production build). Its export dialog is open with two rows selected.

| Page | Before | After |
|------|--------|-------|
| Invoice list | ![](before/list-light-desktop.png) | ![](after/list-light-desktop.png) |
| Export | ![](before/export-dialog-light-desktop.png) | ![](after/export-dialog-light-desktop.png) |
| Dashboard | ![](before/dashboard-light-desktop.png) | ![](after/dashboard-light-desktop.png) |
| Settings | ![](before/settings-light-desktop.png) | ![](after/settings-light-desktop.png) |

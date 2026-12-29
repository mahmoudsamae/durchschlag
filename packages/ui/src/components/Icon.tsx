import {
  AddressBookIcon,
  ArrowCounterClockwiseIcon,
  ArrowRightIcon,
  ArrowsDownUpIcon,
  BuildingsIcon,
  CaretDownIcon,
  CaretRightIcon,
  CaretUpIcon,
  CheckIcon,
  ClockIcon,
  DownloadSimpleIcon,
  ExportIcon,
  FileTextIcon,
  FunnelIcon,
  GearIcon,
  HouseIcon,
  InfoIcon,
  ListIcon,
  MagnifyingGlassIcon,
  MonitorIcon,
  MoonIcon,
  PaletteIcon,
  PenNibIcon,
  QuestionIcon,
  ReceiptIcon,
  SealCheckIcon,
  SparkleIcon,
  SunIcon,
  TranslateIcon,
  TrashIcon,
  UploadSimpleIcon,
  UsersIcon,
  WarningIcon,
  XIcon,
} from '@phosphor-icons/react/ssr';
import type { Icon as PhosphorIcon } from '@phosphor-icons/react';

import { cx } from './cx.js';
import styles from './Icon.module.css';

// The only place that knows the icon set (Phosphor, ADR-0010). Components ask for a name; swapping the set
// means changing this map. The /ssr entry needs no React context, so icons render in server components too.
const ICONS = {
  close: XIcon,
  check: CheckIcon,
  warning: WarningIcon,
  info: InfoIcon,
  caretDown: CaretDownIcon,
  arrowRight: ArrowRightIcon,
  replay: ArrowCounterClockwiseIcon,
  document: FileTextIcon,
  trash: TrashIcon,
  approved: SealCheckIcon,
  pen: PenNibIcon,
  sun: SunIcon,
  moon: MoonIcon,
  system: MonitorIcon,
  language: TranslateIcon,
  menu: ListIcon,
  search: MagnifyingGlassIcon,
  caretRight: CaretRightIcon,
  home: HouseIcon,
  invoice: ReceiptIcon,
  palette: PaletteIcon,
  sparkle: SparkleIcon,
  sortNone: ArrowsDownUpIcon,
  building: BuildingsIcon,
  caretUp: CaretUpIcon,
  clock: ClockIcon,
  download: DownloadSimpleIcon,
  export: ExportIcon,
  filter: FunnelIcon,
  settings: GearIcon,
  upload: UploadSimpleIcon,
  users: UsersIcon,
  customers: AddressBookIcon,
  help: QuestionIcon,
} as const satisfies Record<string, PhosphorIcon>;

export type IconName = keyof typeof ICONS;
export const ICON_NAMES = Object.keys(ICONS) as IconName[];

export interface IconProps {
  readonly name: IconName;
  readonly size?: 'sm' | 'md' | 'lg';
  /** Two weights only: regular for UI, thin for large decorative use. */
  readonly weight?: 'regular' | 'thin';
  readonly tone?: 'current' | 'muted' | 'danger' | 'success';
  /** Accessible name. Without it the icon is decorative and hidden from assistive technology. */
  readonly label?: string;
  readonly className?: string | undefined;
}

export function Icon({
  name,
  size = 'md',
  weight = 'regular',
  tone = 'current',
  label,
  className,
}: IconProps) {
  const Glyph = ICONS[name];
  return (
    <Glyph
      weight={weight}
      size="1em"
      className={cx(styles['icon'], styles[size], styles[tone], className)}
      {...(label
        ? { role: 'img', 'aria-label': label }
        : { 'aria-hidden': true, focusable: false })}
    />
  );
}

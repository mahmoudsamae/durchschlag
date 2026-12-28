'use client';

import { CommandPalette, Drawer, Icon, type Command } from '@durchschlag/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
  startTransition,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';

import type { Locale, Theme } from '../../../i18n/preferences';
import { setLocale, setTheme } from '../../preferences-actions';
import { useTour } from '../tour/tour';
import { HelpDialog } from './help';
import { LogoMark } from './logo-mark';
import { Breadcrumb, NavLinks, type NavGroup, type NavItem } from './nav-links';
import { useRegisteredCommands } from './page-commands';
import { LocaleSwitch, ThemeChoice } from './preference-switches';
import styles from './shell.module.css';
import { ThemeToggle } from './theme-toggle';

const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform);
const noSubscribe = () => () => {};

function post(action: (form: FormData) => Promise<void>, name: string, value: string): void {
  const form = new FormData();
  form.set(name, value);
  startTransition(async () => {
    await action(form);
  });
}

export interface TopBarProps {
  readonly groups: readonly NavGroup[];
  readonly home: NavItem;
  readonly theme: Theme;
  readonly locale: Locale;
  /** The signed-in user's account panel (server-rendered), shown in the mobile menu. */
  readonly account?: ReactNode;
}

export function TopBar({ groups, home, theme, locale, account }: TopBarProps) {
  const t = useTranslations('shell');
  const tCommon = useTranslations('common');
  const tPreferences = useTranslations('preferences');
  const router = useRouter();
  const pageCommands = useRegisteredCommands();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const { start: startTour } = useTour();
  const mac = useSyncExternalStore(noSubscribe, isMac, () => false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setMenuOpen(false);
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    // From here on Ctrl/Cmd+K works. Browser tests wait for this before using the shortcut.
    document.documentElement.dataset['shellReady'] = '';
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const commands = useMemo<Command[]>(() => {
    const pages = groups.flatMap((g) => g.items);
    const applyTheme = (value: Theme) => {
      document.documentElement.dataset['theme'] = value;
      post(setTheme, 'theme', value);
    };
    return [
      ...pageCommands,
      ...(startTour
        ? [
            {
              id: 'help:tour',
              label: t('commandTour'),
              group: t('help'),
              keywords: 'hilfe help tour rundgang',
              icon: <Icon name="help" size="sm" />,
              onSelect: startTour,
            },
          ]
        : []),
      {
        id: 'help:open',
        label: t('commandHelp'),
        group: t('help'),
        keywords: 'hilfe help tasten shortcuts',
        icon: <Icon name="help" size="sm" />,
        onSelect: () => {
          setHelpOpen(true);
        },
      },
      ...pages.map((item) => ({
        id: `page:${item.href}`,
        label: item.label,
        group: t('groupPages'),
        icon: <Icon name={item.icon} size="sm" />,
        onSelect: () => {
          router.push(item.href);
        },
      })),
      ...(
        [
          ['light', 'commandThemeLight', 'sun'],
          ['dark', 'commandThemeDark', 'moon'],
          ['system', 'commandThemeSystem', 'system'],
        ] as const
      ).map(([value, key, icon]) => ({
        id: `theme:${value}`,
        label: t(key),
        group: t('groupPreferences'),
        icon: <Icon name={icon} size="sm" />,
        onSelect: () => {
          applyTheme(value);
        },
      })),
      ...(
        [
          ['de', 'commandLocaleDe'],
          ['en', 'commandLocaleEn'],
        ] as const
      ).map(([value, key]) => ({
        id: `locale:${value}`,
        label: t(key),
        group: t('groupPreferences'),
        keywords: 'language sprache',
        icon: <Icon name="language" size="sm" />,
        onSelect: () => {
          post(setLocale, 'locale', value);
        },
      })),
    ];
  }, [groups, pageCommands, router, startTour, t]);

  return (
    <header className={styles['topbar']} data-app-header="">
      <button
        type="button"
        className={[styles['iconButton'], styles['menuButton']].join(' ')}
        aria-label={t('menu')}
        aria-expanded={menuOpen}
        data-tour-return=""
        onClick={() => {
          setMenuOpen(true);
        }}
      >
        <Icon name="menu" size="md" />
      </button>
      <Link href={home.href} className={styles['topbarLogo']}>
        <LogoMark />
        <span>Durchschlag</span>
      </Link>

      <Breadcrumb groups={groups} home={home} label={t('breadcrumb')} />

      <div className={styles['topbarActions']}>
        <button
          type="button"
          className={styles['searchButton']}
          aria-haspopup="dialog"
          aria-keyshortcuts={mac ? 'Meta+K' : 'Control+K'}
          onClick={() => {
            setPaletteOpen(true);
          }}
        >
          <Icon name="search" size="sm" />
          <span className={styles['searchText']}>{t('search')}</span>
          <kbd className={styles['kbd']} aria-hidden="true">
            {mac ? t('shortcutMac') : t('shortcut')}
          </kbd>
        </button>
        <span className={styles['desktopOnly']}>
          <LocaleSwitch locale={locale} />
        </span>
        <button
          type="button"
          className={[styles['iconButton'], styles['desktopOnly']].join(' ')}
          aria-haspopup="dialog"
          aria-label={t('help')}
          data-tour-return=""
          onClick={() => {
            setHelpOpen(true);
          }}
        >
          <Icon name="help" size="md" />
        </button>
        <ThemeToggle theme={theme} />
      </div>

      <HelpDialog
        open={helpOpen}
        onOpenChange={setHelpOpen}
        commandKey={mac ? t('shortcutMac') : t('shortcut')}
      />

      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        commands={commands}
        labels={{
          title: t('paletteTitle'),
          placeholder: t('palettePlaceholder'),
          empty: t('paletteEmpty'),
          count: (count) => t('paletteCount', { count }),
        }}
      />

      <Drawer
        open={menuOpen}
        onOpenChange={setMenuOpen}
        title={t('menuTitle')}
        closeLabel={tCommon('close')}
      >
        <NavLinks
          groups={groups}
          label={t('navLabel')}
          onNavigate={() => {
            setMenuOpen(false);
          }}
        />
        <div className={styles['drawerSection']}>
          <button
            type="button"
            className={styles['drawerButton']}
            aria-haspopup="dialog"
            onClick={() => {
              setMenuOpen(false);
              setHelpOpen(true);
            }}
          >
            <Icon name="help" size="sm" />
            {t('help')}
          </button>
        </div>
        {account ? <div className={styles['drawerSection']}>{account}</div> : null}
        <div className={styles['drawerSection']}>
          <p className={styles['navGroupLabel']} aria-hidden="true">
            {tPreferences('theme')}
          </p>
          <ThemeChoice theme={theme} />
        </div>
        <div className={styles['drawerSection']}>
          <p className={styles['navGroupLabel']} aria-hidden="true">
            {tPreferences('language')}
          </p>
          <LocaleSwitch locale={locale} tone="brand" />
        </div>
      </Drawer>
    </header>
  );
}

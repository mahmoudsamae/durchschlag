import { can } from '@durchschlag/core';
import { myTenants, pendingInvites, team, type Role } from '@durchschlag/db';
import { Button, Card, Field, Select, TextInput } from '@durchschlag/ui';
import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';

import { inTenant, requireMember } from '../../../lib/auth/context';
import { parseNotice, type Notice } from '../../../lib/auth/guard';
import styles from '../../account.module.css';
import {
  changeRoleAction,
  inviteAction,
  leaveAction,
  removeMemberAction,
  resendInviteAction,
  withdrawInviteAction,
} from './actions';

// Team and roles (ADR-0016). Everyone who may read the team sees it; only owners see the controls. The company is the
// one of the session, and every control posts to an action that checks the session and the role again.

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings.team');
  return { title: t('metaTitle'), robots: { index: false, follow: false } };
}

const WARNINGS: readonly Notice[] = [
  'step-up',
  'forbidden',
  'not-found',
  'invalid',
  'already-member',
  'too-many-invites',
  'last-owner',
];

export default async function TeamPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const t = await getTranslations('settings.team');
  const roles = await getTranslations('settings.roles');
  const notices = await getTranslations('settings.notices');
  const required = (await getTranslations('common'))('required');
  const locale = await getLocale();
  const member = await requireMember('team.read');
  const manage = can(member.role, 'team.manage');
  const notice = parseNotice((await searchParams)['notice']);

  const { members, invites, company } = await inTenant(member, async (tx) => ({
    members: await team(tx),
    invites: manage ? await pendingInvites(tx) : [],
    company: (await myTenants(tx)).find((c) => c.tenantId === member.tenantId)?.name ?? '',
  }));
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' });
  const roleOptions: readonly Role[] = ['owner', 'member', 'advisor'];

  return (
    <div className={styles['page']}>
      <header className={styles['masthead']}>
        <p className={styles['kicker']}>{t('kicker')}</p>
        <h1 className={styles['title']}>{t('title')}</h1>
        <p className={styles['intro']}>{t('intro', { company })}</p>
      </header>

      {notice ? (
        <p
          className={styles['notice']}
          role="status"
          data-tone={WARNINGS.includes(notice) ? 'warn' : 'ok'}
        >
          {notices(notice)}
        </p>
      ) : null}

      <Card title={t('members')}>
        <div className={styles['scroll']}>
          <table className={styles['table']}>
            <thead>
              <tr>
                <th scope="col">{t('colEmail')}</th>
                <th scope="col">{t('colRole')}</th>
                <th scope="col">{t('colSince')}</th>
                <th scope="col">{t('colUntil')}</th>
                {manage ? <th scope="col">{t('changeRole')}</th> : null}
              </tr>
            </thead>
            <tbody>
              {members.map((m) => {
                const self = m.userId === member.userId;
                return (
                  <tr key={m.userId}>
                    <td>
                      {m.email}{' '}
                      {self ? <span className={styles['muted']}>({t('you')})</span> : null}
                    </td>
                    <td>{roles(m.role)}</td>
                    <td>{date.format(m.since)}</td>
                    <td>{m.advisorExpiresAt ? date.format(m.advisorExpiresAt) : '–'}</td>
                    {manage ? (
                      <td>
                        <form action={changeRoleAction} className={styles['rowForm']}>
                          <input type="hidden" name="userId" value={m.userId} />
                          <Select name="role" defaultValue={m.role} aria-label={t('roleLabel')}>
                            {roleOptions.map((r) => (
                              <option key={r} value={r}>
                                {roles(r)}
                              </option>
                            ))}
                          </Select>
                          <TextInput
                            name="days"
                            inputMode="numeric"
                            defaultValue="30"
                            className={styles['smallInput']}
                            aria-label={t('daysLabel')}
                          />
                          <Button type="submit" variant="secondary" size="sm">
                            {t('apply')}
                          </Button>
                        </form>
                        {!self ? (
                          <form action={removeMemberAction} className={styles['rowForm']}>
                            <input type="hidden" name="userId" value={m.userId} />
                            <Button type="submit" variant="danger" size="sm">
                              {t('remove')}
                            </Button>
                          </form>
                        ) : null}
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <form action={leaveAction} className={styles['stack']}>
          <p className={styles['muted']}>{t('leaveHelp')}</p>
          <div className={styles['actions']}>
            <Button type="submit" variant="secondary" size="sm">
              {t('leave')}
            </Button>
          </div>
        </form>
      </Card>

      {manage ? (
        <>
          <Card title={t('inviteTitle')}>
            <form action={inviteAction} className={styles['form']}>
              <p className={styles['muted']}>{t('inviteHelp')}</p>
              <div className={styles['grid']}>
                <Field label={t('emailLabel')} required requiredLabel={required}>
                  <TextInput name="email" type="email" autoComplete="off" />
                </Field>
                <Field label={t('roleLabel')}>
                  <Select name="role" defaultValue="member">
                    {roleOptions.map((r) => (
                      <option key={r} value={r}>
                        {roles(r)}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label={t('daysLabel')} help={t('daysHelp')}>
                  <TextInput name="days" inputMode="numeric" defaultValue="30" />
                </Field>
              </div>
              <div className={styles['actions']}>
                <Button type="submit">{t('send')}</Button>
              </div>
              <p className={styles['muted']}>{t('stepUpNote')}</p>
            </form>
          </Card>

          <Card title={t('pending')}>
            {invites.length === 0 ? (
              <p className={styles['muted']}>{t('pendingNone')}</p>
            ) : (
              <ul className={styles['stack']}>
                {invites.map((invite) => (
                  <li key={invite.id} className={styles['inline']}>
                    <span className={styles['who']}>
                      <span>{invite.email}</span>
                      <span className={styles['muted']}>
                        {roles(invite.role)} · {t('expires')} {date.format(invite.expiresAt)}
                      </span>
                    </span>
                    <form action={resendInviteAction}>
                      <input type="hidden" name="id" value={invite.id} />
                      <Button type="submit" variant="secondary" size="sm">
                        {t('resend')}
                      </Button>
                    </form>
                    <form action={withdrawInviteAction}>
                      <input type="hidden" name="id" value={invite.id} />
                      <Button type="submit" variant="quiet" size="sm">
                        {t('withdraw')}
                      </Button>
                    </form>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      ) : (
        <p className={styles['muted']}>{t('readOnly')}</p>
      )}
    </div>
  );
}

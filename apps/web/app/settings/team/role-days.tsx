'use client';

import { Field, Select, TextInput } from '@durchschlag/ui';
import { useState } from 'react';

import styles from '../../account.module.css';

// The role select of the team page, with the "days of access" field only while the role is advisor: other roles have
// no end date (a database constraint), so the field would only confuse. `row` is the compact form inside a table row,
// `form` the labelled fields of the invitation form.

export interface RoleDaysProps {
  readonly layout: 'row' | 'form';
  readonly defaultRole: string;
  readonly roles: readonly { readonly value: string; readonly label: string }[];
  readonly roleLabel: string;
  readonly daysLabel: string;
  readonly daysHelp?: string;
}

export function RoleDays({
  layout,
  defaultRole,
  roles,
  roleLabel,
  daysLabel,
  daysHelp,
}: RoleDaysProps) {
  const [role, setRole] = useState(defaultRole);
  const advisor = role === 'advisor';
  const options = roles.map((r) => (
    <option key={r.value} value={r.value}>
      {r.label}
    </option>
  ));

  if (layout === 'row') {
    return (
      <>
        <Select
          name="role"
          value={role}
          onChange={(event) => {
            setRole(event.target.value);
          }}
          aria-label={roleLabel}
        >
          {options}
        </Select>
        {advisor ? (
          <TextInput
            name="days"
            inputMode="numeric"
            defaultValue="30"
            className={styles['smallInput']}
            aria-label={daysLabel}
          />
        ) : null}
      </>
    );
  }
  return (
    <>
      <Field label={roleLabel}>
        <Select
          name="role"
          value={role}
          onChange={(event) => {
            setRole(event.target.value);
          }}
        >
          {options}
        </Select>
      </Field>
      {advisor ? (
        <Field label={daysLabel} {...(daysHelp ? { help: daysHelp } : {})}>
          <TextInput name="days" inputMode="numeric" defaultValue="30" />
        </Field>
      ) : null}
    </>
  );
}

'use client';

import styles from './Button.module.css';
import { useInView } from './in-view.js';

/** The loading ring inside a busy Button. It turns only while it is on screen. */
export function Spinner() {
  return <span className={styles['spinner']} aria-hidden="true" {...useInView()} />;
}

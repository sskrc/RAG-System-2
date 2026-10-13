import React from 'react';
import styles from './EmptyState.module.css';

/** Centered icon + label for a list with nothing in it. */
const EmptyState: React.FC<{ icon: React.ReactNode; label: string }> = ({ icon, label }) => (
  <div className={`glass ${styles.emptyState}`}>
    {icon}
    <div>{label}</div>
  </div>
);

export default EmptyState;

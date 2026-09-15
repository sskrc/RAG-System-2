import React from 'react';

/** Centered icon + label for a list with nothing in it. */
const EmptyState: React.FC<{ icon: React.ReactNode; label: string }> = ({ icon, label }) => (
  <div className="glass" style={{ minHeight: '240px', borderRadius: 'var(--radius-2)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)', gap: 'var(--space-4)' }}>
    {icon}
    <div>{label}</div>
  </div>
);

export default EmptyState;

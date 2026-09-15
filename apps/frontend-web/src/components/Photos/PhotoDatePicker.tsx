import React, { useState, useEffect, useMemo } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useRef } from 'react';
import { addCalendarMonths, calendarDaysForMonth, dateToInputValue, formatLocalizedDate, parseDateInputValue } from './photoGallery';
import { useTranslation } from 'react-i18next';

/**
 * Two-month range picker for the gallery's date filter.
 *
 * Calendar layout and the `YYYY-MM-DD` parsing live in `photoGallery.ts`, so
 * this file is only presentation.
 */
const PhotoDatePicker: React.FC<{
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  ariaLabel: string;
  min?: string;
  max?: string;
}> = ({ value, onChange, placeholder, ariaLabel, min, max }) => {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage || i18n.language || undefined;
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [viewMode, setViewMode] = useState<'days' | 'months' | 'years'>('days');
  const [viewDate, setViewDate] = useState(() => {
    const selected = parseDateInputValue(value) ?? new Date();
    return new Date(selected.getFullYear(), selected.getMonth(), 1);
  });

  const selectedDate = useMemo(() => parseDateInputValue(value), [value]);
  const selectedKey = selectedDate ? dateToInputValue(selectedDate) : '';
  const todayKey = dateToInputValue(new Date());
  const displayedValue = selectedDate
    ? formatLocalizedDate(selectedDate, locale, { year: 'numeric', month: 'short', day: 'numeric' })
    : placeholder;

  // Reset the calendar view to the selected month whenever the popover opens
  // or `value` changes while it is open. Done during render (comparing against
  // the previous render's props) instead of in an effect, so the reset lands
  // in the same commit as the change that triggered it.
  const [prevOpen, setPrevOpen] = useState(open);
  const [prevValue, setPrevValue] = useState(value);
  if (prevOpen !== open || prevValue !== value) {
    setPrevOpen(open);
    setPrevValue(value);
    if (open) {
      const selected = parseDateInputValue(value) ?? new Date();
      setViewDate(new Date(selected.getFullYear(), selected.getMonth(), 1));
      setViewMode('days');
    }
  }

  useEffect(() => {
    if (!open) return undefined;
    const handlePointerDown = (event: PointerEvent) => {
      if (!wrapperRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const monthLabel = formatLocalizedDate(viewDate, locale, { year: 'numeric', month: 'long' });
  const weekdayLabels = useMemo(
    () => Array.from({ length: 7 }, (_, index) => formatLocalizedDate(new Date(2024, 0, 7 + index), locale, { weekday: 'short' })),
    [locale],
  );
  const days = useMemo(() => calendarDaysForMonth(viewDate), [viewDate]);
  const isDisabled = (key: string) => (min ? key < min : false) || (max ? key > max : false);
  const todayDisabled = isDisabled(todayKey);

  const selectDate = (key: string) => {
    if (isDisabled(key)) return;
    onChange(key);
    setOpen(false);
  };

  const monthOptions = useMemo(
    () => Array.from({ length: 12 }, (_, month) => ({
      month,
      label: formatLocalizedDate(new Date(2024, month, 1), locale, { month: 'short' }),
    })),
    [locale],
  );
  const yearGridStart = viewDate.getFullYear() - (((viewDate.getFullYear() % 12) + 12) % 12);
  const yearOptions = Array.from({ length: 12 }, (_, index) => yearGridStart + index);
  const headerLabel = viewMode === 'days'
    ? monthLabel
    : viewMode === 'months'
      ? formatLocalizedDate(viewDate, locale, { year: 'numeric' })
      : `${yearGridStart} – ${yearGridStart + 11}`;
  const stepView = (direction: -1 | 1) => {
    setViewDate((prev) => {
      if (viewMode === 'days') return addCalendarMonths(prev, direction);
      if (viewMode === 'months') return new Date(prev.getFullYear() + direction, prev.getMonth(), 1);
      return new Date(prev.getFullYear() + direction * 12, prev.getMonth(), 1);
    });
  };

  return (
    <div ref={wrapperRef} style={{ position: 'relative', width: '100%', minWidth: 0 }}>
      <button
        type="button"
        className="glass-input"
        onClick={() => setOpen((prev) => !prev)}
        aria-label={ariaLabel}
        aria-expanded={open}
        style={{
          minHeight: '43px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 'var(--space-4)',
          textAlign: 'left',
          cursor: 'pointer',
          color: selectedDate ? 'var(--text-primary)' : 'var(--text-muted)',
        }}
      >
        <span className="ui-text-ellipsis" style={{ minWidth: 0 }}>{displayedValue}</span>
        <CalendarDays size={15} style={{ flex: '0 0 auto', color: 'var(--text-muted)' }} />
      </button>
      {open && (
        <div
          className="glass"
          style={{
            position: 'absolute',
            top: 'calc(100% + 6px)',
            right: 0,
            zIndex: 120,
            width: 'min(280px, calc(100vw - 32px))',
            borderRadius: 'var(--radius-2)',
            border: '1px solid var(--border-color)',
            background: 'rgba(11, 13, 22, 0.97)',
            boxShadow: '0 20px 46px rgba(0,0,0,0.42)',
            backdropFilter: 'blur(18px)',
            padding: 'var(--space-4)',
            color: 'var(--text-primary)',
          }}
        >
          <div style={{ display: 'grid', gridTemplateColumns: '34px 1fr 34px', alignItems: 'center', gap: 'var(--space-3)', marginBottom: 'var(--space-4)' }}>
            <button
              type="button"
              onClick={() => stepView(-1)}
              className="glass"
              aria-label={t('photos.calendar.previous', 'Previous')}
              title={t('photos.calendar.previous', 'Previous')}
              style={{ height: '32px', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-2)', color: 'var(--text-primary)', cursor: 'pointer', display: 'grid', placeItems: 'center' }}
            >
              <ChevronLeft size={16} />
            </button>
            <button
              type="button"
              onClick={() => setViewMode((mode) => (mode === 'days' ? 'months' : 'years'))}
              disabled={viewMode === 'years'}
              aria-label={t('photos.calendar.zoomOut', 'Wider range')}
              title={viewMode === 'years' ? undefined : t('photos.calendar.zoomOut', 'Wider range')}
              className="ui-text-ellipsis"
              style={{
                border: 'none',
                background: 'transparent',
                textAlign: 'center',
                fontSize: 'var(--text-3)',
                fontWeight: 'var(--weight-bold)',
                color: 'var(--text-primary)',
                minWidth: 0,
                cursor: viewMode === 'years' ? 'default' : 'pointer',
                padding: 'var(--space-3) var(--space-1)',
                borderRadius: 'var(--radius-2)',
              }}
            >
              {headerLabel}
            </button>
            <button
              type="button"
              onClick={() => stepView(1)}
              className="glass"
              aria-label={t('photos.calendar.next', 'Next')}
              title={t('photos.calendar.next', 'Next')}
              style={{ height: '32px', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-2)', color: 'var(--text-primary)', cursor: 'pointer', display: 'grid', placeItems: 'center' }}
            >
              <ChevronRight size={16} />
            </button>
          </div>

          {viewMode === 'days' && (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 'var(--space-2)', marginBottom: 'var(--space-2)' }}>
                {weekdayLabels.map((label, index) => (
                  <div key={`${label}-${index}`} style={{ height: '22px', display: 'grid', placeItems: 'center', color: 'var(--text-muted)', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)' }}>
                    {label}
                  </div>
                ))}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 'var(--space-2)' }}>
                {days.map(({ date, key, inMonth }) => {
                  const selected = key === selectedKey;
                  const today = key === todayKey;
                  const disabled = isDisabled(key);
                  return (
                    <button
                      key={key}
                      type="button"
                      className="photo-calendar-day"
                      disabled={disabled}
                      onClick={() => selectDate(key)}
                      aria-label={formatLocalizedDate(date, locale, { year: 'numeric', month: 'long', day: 'numeric' })}
                      style={{
                        height: '32px',
                        border: selected
                          ? '1px solid var(--accent-primary)'
                          : today
                            ? '1px solid var(--border-strong)'
                            : '1px solid transparent',
                        borderRadius: 'var(--radius-2)',
                        background: selected ? 'var(--accent-soft)' : 'transparent',
                        color: disabled ? 'var(--text-muted)' : inMonth ? 'var(--text-primary)' : 'var(--text-muted)',
                        cursor: disabled ? 'not-allowed' : 'pointer',
                        fontSize: 'var(--text-2)',
                        fontWeight: selected ? 'var(--weight-bold)' : 'var(--weight-semibold)',
                      }}
                    >
                      {date.getDate()}
                    </button>
                  );
                })}
              </div>
            </>
          )}

          {viewMode === 'months' && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 'var(--space-2)' }}>
              {monthOptions.map(({ month, label }) => {
                const current = viewDate.getMonth() === month;
                const selectedMonth = selectedDate
                  && selectedDate.getFullYear() === viewDate.getFullYear()
                  && selectedDate.getMonth() === month;
                return (
                  <button
                    key={month}
                    type="button"
                    onClick={() => {
                      setViewDate((prev) => new Date(prev.getFullYear(), month, 1));
                      setViewMode('days');
                    }}
                    style={{
                      height: '40px',
                      border: selectedMonth
                        ? '1px solid var(--accent-primary)'
                        : current
                          ? '1px solid var(--border-strong)'
                          : '1px solid transparent',
                      borderRadius: 'var(--radius-2)',
                      background: selectedMonth ? 'var(--accent-soft)' : 'transparent',
                      color: 'var(--text-primary)',
                      cursor: 'pointer',
                      fontSize: 'var(--text-2)',
                      fontWeight: selectedMonth ? 'var(--weight-bold)' : 'var(--weight-semibold)',
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          )}

          {viewMode === 'years' && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 'var(--space-2)' }}>
              {yearOptions.map((year) => {
                const current = viewDate.getFullYear() === year;
                const selectedYear = selectedDate?.getFullYear() === year;
                return (
                  <button
                    key={year}
                    type="button"
                    onClick={() => {
                      setViewDate((prev) => new Date(year, prev.getMonth(), 1));
                      setViewMode('months');
                    }}
                    style={{
                      height: '40px',
                      border: selectedYear
                        ? '1px solid var(--accent-primary)'
                        : current
                          ? '1px solid var(--border-strong)'
                          : '1px solid transparent',
                      borderRadius: 'var(--radius-2)',
                      background: selectedYear ? 'var(--accent-soft)' : 'transparent',
                      color: 'var(--text-primary)',
                      cursor: 'pointer',
                      fontSize: 'var(--text-2)',
                      fontWeight: selectedYear ? 'var(--weight-bold)' : 'var(--weight-semibold)',
                    }}
                  >
                    {year}
                  </button>
                );
              })}
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-4)', marginTop: 'var(--space-4)' }}>
            <button
              type="button"
              onClick={() => selectDate(todayKey)}
              disabled={todayDisabled}
              className="ui-secondary-action"
              style={{ minHeight: '32px', padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-2)', opacity: todayDisabled ? 0.45 : 1 }}
            >
              {t('photos.calendar.today', 'Today')}
            </button>
            {value && (
              <button
                type="button"
                onClick={() => {
                  onChange('');
                  setOpen(false);
                }}
                className="ui-secondary-action"
                style={{ minHeight: '32px', padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-2)' }}
              >
                <X size={13} />
                {t('common.clear', 'Clear')}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default PhotoDatePicker;

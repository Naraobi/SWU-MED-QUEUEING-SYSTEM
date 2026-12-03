import { useEffect, useRef, useState } from 'react';
import {
  Building2,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Lock,
  Monitor,
  RefreshCw,
  X,
} from 'lucide-react';

import { useLanguage } from './LanguageContext';
import { MONTHS_SHORT, WEEKDAYS_SHORT_MON_FIRST, formatMonthYear } from './i18n';
import {
  addDaysKey,
  addMonthsKey,
  formatFilterLabel,
  keyToDate,
  manilaTodayKey,
  monthGridKeys,
  monthStartKey,
  resolveDashboardRange,
} from './manilaDate';

/*
 * Admin Dashboard filter.
 *
 * Same controls and look as the Super Admin dashboard filter (date menu with
 * Today / Specific Date / Month / Custom Range, a terminal picker, Apply),
 * with two differences that follow the backend:
 *   - the department is shown locked: GET /api/dashboard/analytics always
 *     scopes an admin to their own department, so there is nothing to pick;
 *   - dates are Manila-time "YYYY-MM-DD" keys (see manilaDate.js).
 *
 * `applied` is what the dashboard was loaded with; the controls edit a pending
 * copy and nothing is requested until Apply. The parent re-mounts this
 * component (key) after a reset so the pending copy starts fresh.
 */

/* =========================================================
   CALENDAR (specific date / custom range)
========================================================= */

function CalendarPopup({ startKey, endKey, single, onChange }) {
  const { t, langCode } = useLanguage();
  const today = manilaTodayKey();

  const [visibleMonth, setVisibleMonth] = useState(monthStartKey(startKey || today));
  const [rangeStart, setRangeStart] = useState(startKey || today);
  const [rangeEnd, setRangeEnd] = useState(endKey || null);

  const weekdays = WEEKDAYS_SHORT_MON_FIRST[langCode] || WEEKDAYS_SHORT_MON_FIRST.en;
  const presets = single
    ? ['today', 'yesterday']
    : ['today', 'yesterday', 'last7', 'last30', 'thisMonth'];

  function commit(start, end) {
    setRangeStart(start);
    setRangeEnd(end);
    onChange(start, end);
  }

  function selectPreset(preset) {
    if (preset === 'today') return commit(today, null);
    if (preset === 'yesterday') return commit(addDaysKey(today, -1), null);
    if (preset === 'last7') return commit(addDaysKey(today, -6), today);
    if (preset === 'last30') return commit(addDaysKey(today, -29), today);

    return commit(monthStartKey(today), today);
  }

  function selectDate(key) {
    if (single || !rangeStart || rangeEnd) return commit(key, null);
    if (key < rangeStart) return commit(key, rangeStart);
    if (key === rangeStart) return commit(key, null);

    return commit(rangeStart, key);
  }

  const first = rangeEnd && rangeEnd < rangeStart ? rangeEnd : rangeStart;
  const last = rangeEnd && rangeEnd < rangeStart ? rangeStart : rangeEnd;

  return (
    <div className="swu-pop absolute left-0 top-full z-50 mt-2 w-[32rem] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-[#E5E7EB] bg-white shadow-xl sm:left-auto sm:right-0">
      <div className="flex">
        <div className="flex w-28 shrink-0 flex-col border-r border-[#E5E7EB] px-3 py-5 sm:w-36 sm:px-4">
          <div className="space-y-0.5">
            {presets.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => selectPreset(preset)}
                className="block w-full rounded-md px-1 py-1.5 text-left text-xs text-[#1F2937] transition hover:text-[#9D0A0E]"
              >
                {preset === 'today' ? t('common.today') : t(`dashFilter.${preset}`)}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => {
              setVisibleMonth(monthStartKey(today));
              commit(today, null);
            }}
            className="mt-auto px-1 pt-4 text-left text-xs font-semibold text-[#9D0A0E] hover:underline"
          >
            {t('common.reset')}
          </button>
        </div>

        <div className="min-w-0 flex-1 px-3 py-5 sm:px-5">
          <div className="mb-3 flex items-center justify-between px-1">
            <h3 className="text-sm font-bold text-[#1F2937]">
              {formatMonthYear(keyToDate(visibleMonth), langCode)}
            </h3>

            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label={t('dashFilter.prevMonth')}
                onClick={() => setVisibleMonth((current) => addMonthsKey(current, -1))}
                className="rounded-full p-1 text-[#1F2937] transition hover:bg-[#F1F3F5]"
              >
                <ChevronLeft size={16} strokeWidth={2.5} />
              </button>

              <button
                type="button"
                aria-label={t('dashFilter.nextMonth')}
                onClick={() => setVisibleMonth((current) => addMonthsKey(current, 1))}
                className="rounded-full p-1 text-[#1F2937] transition hover:bg-[#F1F3F5]"
              >
                <ChevronRight size={16} strokeWidth={2.5} />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-7 text-center">
            {weekdays.map((day) => (
              <div key={day} className="pb-2 text-xs font-medium text-slate-400">
                {day}
              </div>
            ))}

            {monthGridKeys(visibleMonth).map((key, index) => {
              const inMonth = key.slice(0, 7) === visibleMonth.slice(0, 7);
              const selected = key === first || key === last;
              const inRange = Boolean(first && last && key > first && key < last);
              const isToday = key === today;
              const isWeekend = index % 7 >= 5;

              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => selectDate(key)}
                  className={`relative flex h-9 items-center justify-center text-sm transition ${
                    inRange || selected ? 'bg-[#9D0A0E]/10' : 'hover:bg-[#F8F9FA]'
                  } ${inMonth ? '' : 'opacity-40'}`}
                >
                  {selected && (
                    <span
                      aria-hidden="true"
                      className="absolute h-8 w-8 rounded-full bg-[#9D0A0E] ring-4 ring-[#9D0A0E]/15"
                    />
                  )}

                  <span
                    className={`relative z-10 ${
                      selected
                        ? 'font-semibold text-white'
                        : isToday
                          ? 'font-semibold text-[#9D0A0E]'
                          : isWeekend
                            ? 'text-slate-400'
                            : 'text-[#1F2937]'
                    }`}
                  >
                    {Number(key.slice(8))}
                  </span>
                </button>
              );
            })}
          </div>

          <p className="mt-3 border-t border-[#E5E7EB] pt-2.5 text-xs text-slate-400">
            {single ? t('dashFilter.hintSingle') : t('dashFilter.hintRange')}
          </p>
        </div>
      </div>
    </div>
  );
}

/* =========================================================
   MONTH PICKER
========================================================= */

function MonthPopup({ value, onChange }) {
  const { t, langCode } = useLanguage();
  const [year, setYear] = useState(Number(value.slice(0, 4)));
  const months = MONTHS_SHORT[langCode] || MONTHS_SHORT.en;

  return (
    <div className="swu-pop absolute left-0 top-full z-50 mt-2 w-72 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-[#E5E7EB] bg-white p-4 shadow-xl sm:left-auto sm:right-0">
      <div className="mb-3 flex items-center justify-between">
        <button
          type="button"
          aria-label={t('dashFilter.prevYear')}
          onClick={() => setYear((current) => current - 1)}
          className="rounded-full p-1 text-[#1F2937] transition hover:bg-[#F1F3F5]"
        >
          <ChevronLeft size={16} strokeWidth={2.5} />
        </button>

        <span className="text-sm font-bold text-[#1F2937]">{year}</span>

        <button
          type="button"
          aria-label={t('dashFilter.nextYear')}
          onClick={() => setYear((current) => current + 1)}
          className="rounded-full p-1 text-[#1F2937] transition hover:bg-[#F1F3F5]"
        >
          <ChevronRight size={16} strokeWidth={2.5} />
        </button>
      </div>

      <div className="grid grid-cols-3 gap-1.5">
        {months.map((label, index) => {
          const key = `${year}-${String(index + 1).padStart(2, '0')}-01`;
          const selected = key === value;

          return (
            <button
              key={key}
              type="button"
              onClick={() => onChange(key)}
              className={`rounded-md px-2 py-2 text-xs font-medium transition ${
                selected
                  ? 'bg-[#9D0A0E] text-white shadow-sm'
                  : 'text-[#4B5563] hover:bg-[#FBF1F1] hover:text-[#9D0A0E]'
              }`}
            >
              {label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* =========================================================
   TERMINAL MULTI-SELECT (empty selection = all terminals)
========================================================= */

function TerminalSelect({ options, selected, onChange }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;

    function handlePointerDown(event) {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target)) setOpen(false);
    }

    function handleKeyDown(event) {
      if (event.key === 'Escape') setOpen(false);
    }

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const everything = selected.length === 0;

  const label = everything
    ? t('dashFilter.allTerminals')
    : selected.length === 1
      ? options.find((option) => option.id === selected[0])?.name ?? t('dashFilter.allTerminals')
      : t('dashFilter.selected', { n: selected.length });

  function toggle(id) {
    onChange(selected.includes(id) ? selected.filter((value) => value !== id) : [...selected, id]);
  }

  return (
    <div ref={wrapperRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        aria-haspopup="listbox"
        className={`flex min-w-36 items-center justify-between gap-3 rounded-lg border bg-white px-3 py-2 text-xs transition ${
          everything
            ? 'border-[#E5E7EB] text-[#4B5563] hover:border-[#9D0A0E]'
            : 'border-[#9D0A0E] font-semibold text-[#9D0A0E]'
        }`}
      >
        <span className="flex min-w-0 items-center gap-2">
          <Monitor size={14} className="shrink-0" />
          <span className="max-w-40 truncate">{label}</span>
        </span>

        <ChevronDown size={13} className="shrink-0" />
      </button>

      {open && (
        <div
          role="listbox"
          className="swu-pop absolute left-0 top-full z-50 mt-2 w-64 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-[#E5E7EB] bg-white shadow-xl sm:left-auto sm:right-0"
        >
          <button
            type="button"
            onClick={() => onChange([])}
            className={`flex w-full items-center justify-between border-b border-[#E5E7EB] px-3 py-2.5 text-left text-xs font-semibold transition hover:bg-[#FBF1F1] ${
              everything ? 'text-[#9D0A0E]' : 'text-[#1F2937]'
            }`}
          >
            {t('dashFilter.allTerminals')}
            {everything && <CheckCircle2 size={13} />}
          </button>

          <div className="max-h-64 overflow-y-auto py-1">
            {options.length === 0 && (
              <p className="px-3 py-6 text-center text-xs text-slate-400">{t('dashFilter.nothing')}</p>
            )}

            {options.map((option) => (
              <label
                key={option.id}
                className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-xs text-[#1F2937] transition hover:bg-[#F8F9FA]"
              >
                <input
                  type="checkbox"
                  checked={selected.includes(option.id)}
                  onChange={() => toggle(option.id)}
                  className="h-3.5 w-3.5 shrink-0 accent-[#9D0A0E]"
                />
                <span className="min-w-0 truncate">{option.name}</span>
              </label>
            ))}
          </div>

          {!everything && (
            <button
              type="button"
              onClick={() => onChange([])}
              className="flex w-full items-center justify-center gap-1.5 border-t border-[#E5E7EB] bg-[#F8F9FA] px-3 py-2 text-xs font-semibold text-[#4B5563] transition hover:text-[#9D0A0E]"
            >
              <X size={12} />
              {t('dashFilter.clearAll')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/* =========================================================
   FILTER BAR
========================================================= */

export default function DashboardFilter({
  applied,
  onApply,
  onReset,
  terminalOptions,
  departmentName,
  busy,
}) {
  const { t, langCode } = useLanguage();

  const [pending, setPending] = useState(applied);
  // null | 'menu' | 'single' | 'range' | 'month'
  const [openPicker, setOpenPicker] = useState(null);
  const dateRef = useRef(null);

  useEffect(() => {
    if (!openPicker) return undefined;

    function handlePointerDown(event) {
      if (dateRef.current && !dateRef.current.contains(event.target)) setOpenPicker(null);
    }

    function handleKeyDown(event) {
      if (event.key === 'Escape') setOpenPicker(null);
    }

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openPicker]);

  const appliedRange = resolveDashboardRange(applied);
  const pendingRange = resolveDashboardRange(pending);

  const dirty =
    appliedRange.startDate !== pendingRange.startDate ||
    appliedRange.endDate !== pendingRange.endDate ||
    applied.counterIds.join('|') !== pending.counterIds.join('|');

  function chooseDate(kind) {
    if (kind === 'today') {
      setPending((current) => ({ ...current, mode: 'today', start: manilaTodayKey(), end: null }));
      setOpenPicker(null);
      return;
    }

    setPending((current) => ({ ...current, mode: kind }));
    setOpenPicker(kind);
  }

  function applyFilters() {
    setOpenPicker(null);
    onApply(pending);
  }

  const dateMenu = [
    { key: 'today', label: t('common.today') },
    { key: 'single', label: t('dashFilter.specificDate') },
    { key: 'month', label: t('dashFilter.month') },
    { key: 'range', label: t('dashFilter.customRange') },
  ];

  return (
    <div className="flex flex-col items-start gap-1.5 sm:items-end">
      <div className="flex flex-wrap items-center gap-2 sm:justify-end">
        {/* date: Today / Specific Date / Month / Custom Range */}
        <div ref={dateRef} className="relative">
          <button
            type="button"
            onClick={() => setOpenPicker((current) => (current ? null : 'menu'))}
            aria-expanded={Boolean(openPicker)}
            aria-haspopup="menu"
            className="flex min-w-36 items-center justify-between gap-3 rounded-lg border border-[#E5E7EB] bg-white px-3 py-2 text-xs text-[#4B5563] transition hover:border-[#9D0A0E] focus:outline-none"
          >
            <span className="flex items-center gap-2">
              <CalendarDays size={14} />
              {formatFilterLabel(pending, t('common.today'), langCode)}
            </span>

            <ChevronDown size={13} />
          </button>

          {openPicker === 'menu' && (
            <div
              role="menu"
              className="swu-pop absolute left-0 top-full z-50 mt-2 w-48 overflow-hidden rounded-xl border border-[#E5E7EB] bg-white shadow-xl sm:left-auto sm:right-0"
            >
              <div className="py-1">
                {dateMenu.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    role="menuitem"
                    onClick={() => chooseDate(item.key)}
                    className="block w-full px-3 py-2 text-left text-xs text-[#1F2937] transition hover:bg-[#FBF1F1] hover:text-[#9D0A0E]"
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={onReset}
                className="flex w-full items-center justify-center gap-1.5 border-t border-[#E5E7EB] bg-[#F8F9FA] px-3 py-2 text-xs font-semibold text-[#4B5563] transition hover:text-[#9D0A0E]"
              >
                <X size={12} />
                {t('dashFilter.clearAll')}
              </button>
            </div>
          )}

          {(openPicker === 'single' || openPicker === 'range') && (
            <CalendarPopup
              key={openPicker}
              single={openPicker === 'single'}
              startKey={pending.start}
              endKey={openPicker === 'single' ? null : pending.end}
              onChange={(start, end) =>
                setPending((current) => ({ ...current, start, end }))
              }
            />
          )}

          {openPicker === 'month' && (
            <MonthPopup
              value={pending.month}
              onChange={(month) => {
                setPending((current) => ({ ...current, month }));
                setOpenPicker(null);
              }}
            />
          )}
        </div>

        {/* department: locked to the admin's own department */}
        <div
          title={t('dashFilter.departmentLocked')}
          aria-disabled="true"
          className="flex min-w-36 cursor-not-allowed items-center justify-between gap-3 rounded-lg border border-[#E5E7EB] bg-[#F8F9FA] px-3 py-2 text-xs text-[#4B5563]"
        >
          <span className="flex min-w-0 items-center gap-2">
            <Building2 size={14} className="shrink-0" />
            <span className="max-w-40 truncate">{departmentName || '--'}</span>
          </span>

          <Lock size={12} className="shrink-0 text-slate-400" />
        </div>

        <TerminalSelect
          options={terminalOptions}
          selected={pending.counterIds}
          onChange={(counterIds) => setPending((current) => ({ ...current, counterIds }))}
        />

        <button
          type="button"
          onClick={applyFilters}
          disabled={busy}
          className="swu-press flex items-center gap-1.5 rounded-lg bg-[#9D0A0E] px-4 py-2 text-xs font-semibold text-white shadow-sm transition-all duration-200 hover:bg-[#7D080B] hover:shadow-md disabled:cursor-not-allowed disabled:opacity-70"
        >
          {busy && <RefreshCw size={12} className="animate-spin" />}
          {busy ? t('common.applying') : t('common.applyFilter')}
        </button>

        <button
          type="button"
          onClick={onReset}
          disabled={busy}
          className="swu-press rounded-lg border border-[#E5E7EB] bg-white px-4 py-2 text-xs font-semibold text-[#4B5563] transition hover:bg-[#F1F3F5] disabled:cursor-not-allowed disabled:opacity-70"
        >
          {t('common.reset')}
        </button>
      </div>

      {dirty && <p className="max-w-md text-xs text-[#9D0A0E] sm:text-right">{t('dashFilter.changed')}</p>}
    </div>
  );
}

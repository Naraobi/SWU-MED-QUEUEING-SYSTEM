import { useEffect, useState } from 'react';

import { auth } from '../../../firebase';

import {
  getKiosks,
  getTerminals,
  getDepartments,
  createDepartment,
  updateDepartment,
  validateSecurityPin,
  resetDepartmentIds,
   getSecurityPinStatus,
} from '../../services/backendApi';
import AddKioskModal from '../../components/modals/AddKioskModal';

import AddDepartmentModal from '../../components/modals/AddDepartmentModal';
import SecurityPinModal, {
  readPinIsSet,
} from '../../components/SecurityPinModal';

import {
  Search,
  Building2,
  Users,
  Clock,
  Monitor,
  Plus,
  X,
  Check,
  ChevronDown,
  MapPin,
  Eye,
  EyeOff,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';

// ===========================================================
// DATABASE ARCHITECTURE
// ===========================================================
//
// ALL DATA IS NOW FETCHED THROUGH NODE.JS.
//
// React
//   ↓
// Node.js API
//   ↓
// databaseMode.js
//   ↓
// Firebase when available
//   ↓
// MySQL when Firebase is unavailable
//
// Departments:
// React → Node.js → Firebase / MySQL
//
// Kiosks:
// React → Node.js → Firebase / MySQL
//
// Terminals / Counters:
// React → Node.js → Firebase / MySQL
//
// React no longer communicates directly with Firebase.
//

// ===========================================================
// DEFAULT FORM
// ===========================================================

const EMPTY_FORM = {
  department_name: '',
  kiosk_id: '',
  prefix: '',
  status: 'active',
};

const STATUS_OPTIONS = [
  'active',
  'deactivated',
];

const PAGE_SIZE = 5;


// ===========================================================
// PAGINATION
// ===========================================================

function getPageNumbers(currentPage, totalPages) {
  const MAX_BUTTONS = 5;

  if (totalPages <= MAX_BUTTONS) {
    return Array.from(
      { length: totalPages },
      (_, i) => i + 1
    );
  }

  let start = Math.max(
    1,
    currentPage - Math.floor(MAX_BUTTONS / 2)
  );

  start = Math.min(
    start,
    totalPages - MAX_BUTTONS + 1
  );

  return Array.from(
    { length: MAX_BUTTONS },
    (_, i) => start + i
  );
}

// ===========================================================
// DEPARTMENT MODAL
// ===========================================================

/* =========================================================
   DEPARTMENT VOLUME - curved line chart
   Waiting patients per department. Plain SVG, no library.
========================================================= */

function DepartmentVolumeChart({ departments }) {
const rows = departments.map((department) => ({
  id: department.id || department.department_id,
  name:
    department.department_name ||
    department.name ||
    'Department',
  value: Number(department.waiting) || 0,
  wait: department.est_time || 0,
}))
    .sort((a, b) => b.value - a.value)
    .slice(0, 6);

  const total = rows.reduce((sum, row) => sum + row.value, 0);

  if (rows.length === 0) {
    return (
      <p className="py-10 text-center text-xs text-[#4B5563]">
        No departments to chart yet.
      </p>
    );
  }

  const max = Math.max(...rows.map((row) => row.value), 1);
  const busiest = rows[0];

  const longestWait = rows.reduce(
    (worst, row) => (row.wait > (worst?.wait || 0) ? row : worst),
    null
  );

  const ticks = [0, 0.5, 1];

  return (
    <div>
      <div className="flex gap-3">
        {/* y axis */}
        <div className="flex w-8 shrink-0 flex-col justify-between py-1 text-right">
          {[...ticks].reverse().map((tick) => (
            <span key={tick} className="text-xs text-[#9CA3AF]">
              {Math.round(max * tick)}
            </span>
          ))}
        </div>

        {/* plot */}
        <div className="relative min-w-0 flex-1">
          {ticks.map((tick) => (
            <span
              key={tick}
              aria-hidden="true"
              className="absolute left-0 right-0 border-t border-dashed border-[#E5E7EB]"
              style={{ bottom: `${tick * 100}%` }}
            />
          ))}

          <div className="relative flex h-48 items-end gap-3">
            {rows.map((row, index) => (
              <div
                key={row.name}
                className="group flex min-w-0 flex-1 flex-col items-center justify-end"
              >
                <span className="mb-1 text-xs font-semibold text-[#1F2937]">
                  {row.value}
                </span>

                <div
                  title={`${row.name}: ${row.value} waiting`}
                  className={`swu-grow-y w-full rounded-t-md transition-colors duration-200 ${
                    index === 0
                      ? 'bg-[#9D0A0E] group-hover:bg-[#7D080B]'
                      : 'bg-[#B34C4C] group-hover:bg-[#9D0A0E]'
                  }`}
                  style={{
                    height: `${Math.max((row.value / max) * 100, 2)}%`,
                    animationDelay: `${index * 60}ms`,
                  }}
                />
              </div>
            ))}
          </div>

          {/* x labels */}
          <div className="mt-2 flex gap-3 border-t border-[#E5E7EB] pt-2">
            {rows.map((row) => (
              <span
                key={row.name}
                className="min-w-0 flex-1 truncate text-center text-xs text-[#4B5563]"
                title={row.name}
              >
                {row.name}
              </span>
            ))}
          </div>
        </div>
      </div>

      {/* legend + summary */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[#E5E7EB] pt-3 text-xs text-[#4B5563]">
        <div className="flex flex-wrap items-center gap-4">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-[#9D0A0E]" />
            Busiest department
          </span>

          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-[#B34C4C]" />
            Waiting patients
          </span>

          {longestWait && longestWait.wait > 0 && (
            <span>
              Peak wait time:{' '}
              <span className="font-semibold text-[#1F2937]">
                {longestWait.name} (~{longestWait.wait} mins)
              </span>
            </span>
          )}
        </div>

        <span>
          Total currently in queue:{' '}
          <span className="font-semibold text-[#1F2937]">
            {total} patient{total === 1 ? '' : 's'}
          </span>
        </span>
      </div>
    </div>
  );
}

function DepartmentModal({
  open,
  onClose,
  onSave,
  form,
  setForm,
  saving,
  kiosks,
  isEditing,
}) {
  if (!open) {
    return null;
  }

  const activeKiosks = kiosks.filter(
    (kiosk) =>
      String(kiosk.status || '').toLowerCase() ===
      'active'
  );

  const selectedKiosk = kiosks.find(
    (kiosk) =>
      String(kiosk.kiosk_id) ===
        String(form.kiosk_id) ||
      String(kiosk.firestore_id || '') ===
        String(form.kiosk_id)
  );

  const selectableKiosks = [
    ...activeKiosks,
    ...(selectedKiosk &&
    String(selectedKiosk.status || '').toLowerCase() !==
      'active' &&
    !activeKiosks.some(
      (kiosk) =>
        String(kiosk.kiosk_id) ===
        String(selectedKiosk.kiosk_id)
    )
      ? [selectedKiosk]
      : []),
  ];

  return (
    <div className="swu-enter-fade fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 px-4">
      <div className="swu-pop w-full max-w-lg overflow-hidden rounded-2xl bg-white shadow-2xl">

        {/* ===================================================
            HEADER
        =================================================== */}

        <div className="flex items-start justify-between gap-4 border-b border-[#E5E7EB] px-6 py-4">

          <div>
            <h2 className="text-lg font-bold text-[#1F2937]">
              {isEditing
                ? 'Edit Department'
                : 'Add New Department'}
            </h2>

            <p className="mt-1 text-xs text-[#4B5563]">
              {isEditing
                ? 'Update the department configuration below.'
                : 'Create a department and assign it to a kiosk.'}
            </p>

            <p className="mt-0.5 text-xs text-[#4B5563]">
              Fields marked{' '}
              <span className="text-[#9D0A0E]">*</span>
              {' '}are required.
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded text-[#9CA3AF] transition hover:text-[#1F2937] focus:outline-none focus:ring-2 focus:ring-[#9D0A0E]/30 disabled:opacity-40"
            aria-label="Close"
          >
            <X size={18} />
          </button>

        </div>


        {/* ===================================================
            BODY
        =================================================== */}

        <div className="space-y-4 px-6 py-5">

          {/* ----- KIOSK ----- */}

          <div>

            <label
              htmlFor="department-kiosk"
              className="mb-1 block text-sm font-semibold text-[#1F2937]"
            >
              Kiosk
              <span className="ml-0.5 text-[#9D0A0E]">*</span>
            </label>

            <div className="relative">

              <Monitor
                size={16}
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#4B5563]"
              />

              <select
                id="department-kiosk"
                value={form.kiosk_id}
                onChange={(e) =>
                  setForm((current) => ({
                    ...current,
                    kiosk_id: e.target.value,
                  }))
                }
                disabled={saving}
                className="w-full appearance-none rounded-lg border border-[#E5E7EB] bg-white py-2.5 pl-9 pr-10 text-sm text-[#1F2937] transition focus:border-[#9D0A0E] focus:outline-none focus:ring-2 focus:ring-[#9D0A0E]/20 disabled:cursor-not-allowed disabled:opacity-60"
              >

                <option value="">
                  Select a kiosk
                </option>

                {selectableKiosks.length > 0 ? (
                  selectableKiosks.map(
                    (kiosk) => (
                      <option
                        key={kiosk.kiosk_id}
                        value={kiosk.kiosk_id}
                      >
                        {kiosk.name}
                        {String(
                          kiosk.status || ''
                        ).toLowerCase() !== 'active'
                          ? ' (Inactive)'
                          : ''}
                      </option>
                    )
                  )
                ) : (
                  <option
                    value=""
                    disabled
                  >
                    No active kiosks found
                  </option>
                )}

              </select>

              <ChevronDown
                size={16}
                aria-hidden="true"
                className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[#4B5563]"
              />

            </div>

            {/* Assignment confirmation chip */}

            {selectedKiosk && (
              <p className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-[#F0DADA] bg-[#FBF1F1] px-2.5 py-1 text-xs font-medium text-[#9D0A0E]">
                <MapPin size={12} />
                Assigning to: {selectedKiosk.name}
              </p>
            )}

            {activeKiosks.length === 0 && (
              <p className="mt-1.5 text-xs text-[#9D0A0E]">
                No active kiosks are available. Please add or activate a kiosk first.
              </p>
            )}

            {!form.kiosk_id &&
              activeKiosks.length > 0 && (
                <p className="mt-1.5 text-xs text-[#4B5563]">
                  Select the kiosk where this department will be assigned.
                </p>
              )}

          </div>


          {/* ----- DEPARTMENT NAME ----- */}

          <div>

            <label
              htmlFor="department-name"
              className="mb-1 block text-sm font-semibold text-[#1F2937]"
            >
              Department Name
              <span className="ml-0.5 text-[#9D0A0E]">*</span>
            </label>

            <input
              id="department-name"
              type="text"
              value={form.department_name}
              onChange={(e) =>
                setForm((current) => ({
                  ...current,
                  department_name:
                    e.target.value,
                }))
              }
              disabled={
                !form.kiosk_id ||
                saving
              }
              className="w-full rounded-lg border border-[#E5E7EB] bg-white px-3 py-2.5 text-sm text-[#1F2937] transition placeholder:text-[#9CA3AF] focus:border-[#9D0A0E] focus:outline-none focus:ring-2 focus:ring-[#9D0A0E]/20 disabled:cursor-not-allowed disabled:bg-[#F1F3F5] disabled:text-[#9CA3AF]"
              placeholder={
                form.kiosk_id
                  ? 'e.g. Laboratory, Pharmacy, Billing'
                  : 'Select a kiosk first'
              }
            />

            {!form.kiosk_id && (
              <p className="mt-1.5 text-xs text-[#4B5563]">
                Department name becomes available after selecting a kiosk.
              </p>
            )}

          </div>


          {/* ----- PREFIX + STATUS ----- */}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">

            <div>

              <label
                htmlFor="department-prefix"
                className="mb-1 block text-sm font-semibold text-[#1F2937]"
              >
                Department Prefix
                <span className="ml-0.5 text-[#9D0A0E]">*</span>
              </label>

              <input
                id="department-prefix"
                type="text"
                value={form.prefix}
                onChange={(e) =>
                  setForm((current) => ({
                    ...current,
                    prefix:
                      e.target.value.toUpperCase(),
                  }))
                }
                disabled={
                  !form.kiosk_id ||
                  saving
                }
                className="w-full rounded-lg border border-[#E5E7EB] bg-white px-3 py-2.5 text-sm text-[#1F2937] transition placeholder:text-[#9CA3AF] focus:border-[#9D0A0E] focus:outline-none focus:ring-2 focus:ring-[#9D0A0E]/20 disabled:cursor-not-allowed disabled:bg-[#F1F3F5] disabled:text-[#9CA3AF]"
                placeholder="e.g. L or P"
              />

              <p className="mt-1.5 text-xs text-[#4B5563]">
                Tickets will show as{' '}
                {form.prefix
                  ? `${form.prefix}-001`
                  : 'ML-001'}
              </p>

            </div>


            <div>

              <label className="mb-1 block text-sm font-semibold text-[#1F2937]">
                Status
              </label>

              <div className="inline-flex rounded-lg border border-[#E5E7EB] p-1">
                {STATUS_OPTIONS.map((status) => {
                  const isSelected =
                    form.status === status;

                  const isDisabled =
                    !form.kiosk_id || saving;

                  return (
                    <button
                      key={status}
                      type="button"
                      disabled={isDisabled}
                      onClick={() =>
                        setForm((current) => ({
                          ...current,
                          status: status,
                        }))
                      }
                      aria-pressed={isSelected}
                      className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium capitalize transition disabled:cursor-not-allowed disabled:opacity-50 ${
                        isSelected
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'text-[#4B5563] hover:bg-[#F1F3F5]'
                      }`}
                    >
                      {isSelected && (
                        <Check size={14} />
                      )}

                      {status}
                    </button>
                  );
                })}
              </div>

            </div>

          </div>

        </div>


        {/* ===================================================
            FOOTER
        =================================================== */}

        <div className="flex items-center justify-end gap-3 border-t border-[#E5E7EB] bg-[#F8F9FA] px-6 py-4">

          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded-lg border border-[#E5E7EB] bg-white px-5 py-2 text-sm font-medium text-[#4B5563] transition hover:bg-[#F1F3F5] disabled:opacity-40"
          >
            Cancel
          </button>

          <button
            type="button"
            onClick={onSave}
            disabled={
              saving ||
              !form.kiosk_id ||
              !form.department_name.trim()
            }
            className="swu-press flex items-center gap-1.5 rounded-lg bg-[#9D0A0E] px-5 py-2 text-sm font-semibold text-white shadow-sm transition-all duration-200 hover:bg-[#7D080B] hover:shadow-md hover:shadow-[#9D0A0E]/25 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:shadow-sm"
          >
            {saving
              ? 'Saving...'
              : isEditing
                ? 'Save Changes'
                : '+ Add Department'}
          </button>

        </div>

      </div>
    </div>
  );
}

// ===========================================================
// RESET DEPARTMENT SELECTION MODAL
// ===========================================================
function ResetDepartmentSelectionModal({
  open,
  onClose,
  departments,
  selectedResetIds,
  setSelectedResetIds,
  onContinue,
}) {
  if (!open) {
    return null;
  }

  function toggleDepartment(departmentId) {
    setSelectedResetIds((currentIds) => {
      if (currentIds.includes(departmentId)) {
        return currentIds.filter(
          (id) => id !== departmentId
        );
      }

      return [
        ...currentIds,
        departmentId,
      ];
    });
  }

  function toggleSelectAll() {
  if (selectedResetIds.length === departments.length) {
    setSelectedResetIds([]);
    return;
  }

  setSelectedResetIds(
    departments.map((department) => department.id)
  );
}

  return (
    <div className="swu-enter-fade fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 px-4">
      <div className="swu-pop w-full max-w-lg overflow-hidden rounded-2xl bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-[#E5E7EB] px-6 py-4">
          <div>
            <h2 className="text-lg font-bold text-[#1F2937]">
              Reset Departments
            </h2>

            <p className="mt-1 text-xs text-[#4B5563]">
              Select the department(s) you want to permanently delete.
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded text-[#9CA3AF] transition hover:text-[#1F2937]"
            aria-label="Close"
          >
            <X size={18} />
          </button>
        </div>

        <div className="max-h-80 overflow-y-auto px-6 py-5">
          {departments.length > 0 && (
            <button
              type="button"
              onClick={toggleSelectAll}
              className="mb-3 flex w-full items-center justify-between rounded-lg border border-[#E5E7EB] bg-[#F8F9FA] px-4 py-3 text-left transition hover:bg-[#F1F3F5]"
            >
              <span className="text-sm font-semibold text-[#1F2937]">
                {selectedResetIds.length === departments.length
                  ? 'Unselect All'
                  : 'Select All'}
              </span>

              <div
                className={`flex h-5 w-5 items-center justify-center rounded border ${
                  selectedResetIds.length === departments.length
                    ? 'border-[#9D0A0E] bg-[#9D0A0E] text-white'
                    : 'border-[#D1D5DB] bg-white'
                }`}
              >
                {selectedResetIds.length === departments.length && (
                  <Check size={13} />
                )}
              </div>
            </button>
          )}
          {departments.length === 0 ? (
            <div className="rounded-lg border border-[#E5E7EB] bg-[#F8F9FA] px-4 py-6 text-center text-sm text-[#4B5563]">
              No departments are available to reset.
            </div>
          ) : (
            <div className="space-y-2">
              {departments.map((department) => {
                const isSelected =
                  selectedResetIds.includes(
                    department.id
                  );

                return (
                  <button
                    key={department.id}
                    type="button"
                    onClick={() =>
                      toggleDepartment(
                        department.id
                      )
                    }
                    className={`flex w-full items-center justify-between rounded-lg border px-4 py-3 text-left transition ${
                      isSelected
                        ? 'border-[#9D0A0E] bg-[#FBF1F1]'
                        : 'border-[#E5E7EB] bg-white hover:bg-[#F8F9FA]'
                    }`}
                  >
                    <div>
                      <p className="text-sm font-semibold text-[#1F2937]">
                        {department.department_name}
                      </p>

                      <p className="mt-0.5 text-xs text-[#4B5563]">
                        {department.kiosk_name}
                      </p>
                    </div>

                    <div
                      className={`flex h-5 w-5 items-center justify-center rounded border ${
                        isSelected
                          ? 'border-[#9D0A0E] bg-[#9D0A0E] text-white'
                          : 'border-[#D1D5DB] bg-white'
                      }`}
                    >
                      {isSelected && (
                        <Check size={13} />
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[#E5E7EB] bg-[#F8F9FA] px-6 py-4">
          <span className="text-xs text-[#4B5563]">
            {selectedResetIds.length} department
            {selectedResetIds.length === 1
              ? ''
              : 's'} selected
          </span>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[#E5E7EB] bg-white px-5 py-2 text-sm font-medium text-[#4B5563] transition hover:bg-[#F1F3F5]"
            >
              Cancel
            </button>

            <button
              type="button"
              onClick={onContinue}
              disabled={
                selectedResetIds.length === 0
              }
              className="swu-press rounded-lg bg-[#9D0A0E] px-5 py-2 text-sm font-semibold text-white shadow-sm transition-all duration-200 hover:bg-[#7D080B] hover:shadow-md hover:shadow-[#9D0A0E]/25 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:shadow-sm"
            >
              Continue
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ===========================================================
// RESET DEPARTMENT CONFIRMATION MODAL
// ===========================================================
function ResetDepartmentConfirmationModal({
  open,
  onClose,
  onConfirm,
  selectedDepartments,
}) {
  if (!open) {
    return null;
  }

  const count = selectedDepartments.length;

  return (
    <div className="swu-enter-fade fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 px-4">
      <div className="swu-pop w-full max-w-sm overflow-hidden rounded-2xl bg-white shadow-2xl">

        {/* Header */}
        <div className="flex items-start gap-3 border-b border-[#E5E7EB] px-6 py-5">

          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#FBF1F1] text-[#9D0A0E]">
            <span className="text-lg font-bold">
              !
            </span>
          </div>

          <div>
            <h2 className="text-lg font-bold text-[#1F2937]">
              Confirm Reset
            </h2>

            <p className="mt-1 text-xs leading-5 text-[#4B5563]">
              Please confirm that you want to reset the selected department
              {count === 1 ? '' : 's'}.
            </p>
          </div>

        </div>

        {/* Body */}
        <div className="px-6 py-5">

          <div className="rounded-lg border border-[#E5E7EB] bg-[#F8F9FA] px-4 py-3">

            <p className="text-sm font-semibold text-[#1F2937]">
              {count} department{count === 1 ? '' : 's'} selected
            </p>

            <div className="mt-2 space-y-1">
              {selectedDepartments.map((department) => (
                <p
                  key={department.id}
                  className="text-xs text-[#4B5563]"
                >
                  • {department.department_name}
                </p>
              ))}
            </div>

          </div>

          <p className="mt-3 text-xs leading-5 text-[#4B5563]">
            The selected department{count === 1 ? '' : 's'} will be permanently
            deleted along with their associated terminals.
          </p>

          <p className="mt-2 text-xs font-semibold text-[#9D0A0E]">
            You will be asked to enter the administrator PIN next.
          </p>

        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-3 border-t border-[#E5E7EB] bg-[#F8F9FA] px-6 py-4">

          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[#E5E7EB] bg-white px-5 py-2 text-sm font-medium text-[#4B5563] transition hover:bg-[#F1F3F5]"
          >
            No
          </button>

          <button
            type="button"
            onClick={onConfirm}
            className="rounded-lg bg-[#9D0A0E] px-5 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#7D080B]"
          >
            Yes, Continue
          </button>

        </div>

      </div>
    </div>
  );
}

// ===========================================================
// RESET PIN MODAL
// ===========================================================

function ResetPinModal({
  open,
  onClose,
  onConfirm,
  pinInput,
  setPinInput,
  verifying,
}) {
  const [showPin, setShowPin] = useState(false);

  // Always reopen hidden, so a PIN is never left on screen.
  useEffect(() => {
    if (open) {
      setShowPin(false);
    }
  }, [open]);

  if (!open) {
    return null;
  }

return (
  <div className="swu-enter-fade fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 px-4">
    <div className="w-full max-w-sm rounded-xl bg-white shadow-xl">

      {/* Header */}
      <div className="flex items-center justify-between border-b border-[#E5E7EB] px-6 py-4">
        <h2 className="text-lg font-bold text-[#1F2937]">
          Reset Department
        </h2>

        <button
          type="button"
          onClick={onClose}
          className="text-[#4B5563] transition hover:text-[#1F2937]"
          aria-label="Close"
        >
          <X size={18} />
        </button>
      </div>

      {/* Body */}
      <div className="space-y-4 px-6 py-5">
        <div>
          <p className="text-sm text-[#4B5563]">
            Enter the administrator PIN to reset the selected departments.
          </p>

          <p className="mt-1 text-xs text-[#4B5563]">
            This action permanently deletes the selected department(s) from the database, including their associated terminals.
          </p>
        </div>

        <div>
          <label className="mb-1.5 block text-xs font-semibold text-[#4B5563]">
            Security PIN
          </label>

          <div className="relative">
            <input
              type={showPin ? 'text' : 'password'}
              inputMode="numeric"
              maxLength={6}
              value={pinInput}
              onChange={(e) => {
                const value = e.target.value.replace(/\D/g, '');
                setPinInput(value);
              }}
              placeholder="Enter 6-digit PIN"
              className="w-full rounded-lg border border-[#E5E7EB] bg-[#F8F9FA] py-2 pl-3 pr-10 text-sm tracking-[0.3em] text-[#1F2937] placeholder:tracking-normal focus:border-[#9D0A0E] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#9D0A0E]/20"
              disabled={verifying}
              autoFocus
            />

            <button
              type="button"
              onClick={() => setShowPin((current) => !current)}
              disabled={verifying}
              aria-label={showPin ? 'Hide PIN' : 'Show PIN'}
              title={showPin ? 'Hide PIN' : 'Show PIN'}
              className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-[#9CA3AF] transition hover:text-[#4B5563] disabled:opacity-40"
            >
              {showPin ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>
        </div>
      </div>

      {/* Footer */}
      <div className="flex items-center justify-end gap-3 rounded-b-xl border-t border-[#E5E7EB] bg-[#F8F9FA] px-6 py-4">
        <button
          type="button"
          onClick={onClose}
          className="swu-press rounded-lg border border-[#E5E7EB] bg-white px-5 py-2 text-sm font-medium text-[#4B5563] transition-colors hover:border-[#9CA3AF] hover:bg-[#F1F3F5]"
        >
          Cancel
        </button>

        <button
          type="button"
          onClick={onConfirm}
          disabled={pinInput.length !== 6}
          className="swu-press rounded-lg bg-[#9D0A0E] px-5 py-2 text-sm font-semibold text-white shadow-sm transition-all duration-200 hover:bg-[#7D080B] hover:shadow-md hover:shadow-[#9D0A0E]/25 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:shadow-sm"
        >
          {verifying ? 'Verifying...' : 'Verify PIN'}
        </button>
      </div>

    </div>
  </div>
);
}

// ===========================================================
// MAIN COMPONENT
// ===========================================================

export default function DepartmentCrud() {

  // =========================================================
  // STATE
  // =========================================================

  const [departments, setDepartments] =
    useState([]);

  const [kiosks, setKiosks] =
    useState([]);

  const [counters, setCounters] =
    useState([]);

  const [loading, setLoading] =
    useState(true);

  const [saving, setSaving] =
    useState(false);

  const [loadingKiosks, setLoadingKiosks] =
    useState(false);

  const [loadingCounters, setLoadingCounters] =
    useState(false);

  const [error, setError] =
    useState(null);

  const [success, setSuccess] =
    useState('');

  const [searchQuery, setSearchQuery] =
    useState('');

  const [page, setPage] =
    useState(1);

  const [editingId, setEditingId] =
    useState(null);

  const [form, setForm] =
    useState({
      ...EMPTY_FORM,
    });
const [showAddKioskModal, setShowAddKioskModal] =
  useState(false);
  const [selectedResetIds, setSelectedResetIds] = useState([]);

const [showResetSelection, setShowResetSelection] =
  useState(false);

 const [showResetConfirmation, setShowResetConfirmation] =
  useState(false); 

const [resettingIds, setResettingIds] =
  useState([]);

  const [pinInput, setPinInput] =
    useState('');

  // Shown when a reset is attempted before any Security PIN exists.
  const [showPinSetup, setShowPinSetup] =
    useState(false);

  const [showResetPin, setShowResetPin] =
    useState(false);

  const [showResetDone, setShowResetDone] = useState(false);
  const [resetDoneCount, setResetDoneCount] = useState(0);
  const [resetError, setResetError] = useState('');

  const [verifyingResetPin, setVerifyingResetPin] =
  useState(false);  


  function handleAddKiosk() {
  setShowAddKioskModal(true);
}

// =========================================================
// REFRESH LIVE QUEUE DATA
// =========================================================

useEffect(() => {
  const interval = setInterval(() => {
    fetchDepartments(
      kiosks,
      counters,
      false
    );
  }, 3000);

  return () => {
    clearInterval(interval);
  };
}, [kiosks, counters]);
  async function fetchKiosks() {

    setLoadingKiosks(true);

    try {

      console.log(
        '================================='
      );

      console.log(
        'FETCHING KIOSKS THROUGH NODE.JS'
      );

      const response =
        await getKiosks();

      console.log(
        'RAW KIOSK API RESPONSE:',
        response
      );

      const kioskRows =
        Array.isArray(response)
          ? response
          : Array.isArray(response?.data)
            ? response.data
            : [];

      const kioskData =
        kioskRows
          .map(
            (kiosk) => {

              const kioskId =
                kiosk.kiosk_id ||
                kiosk.id ||
                kiosk.firestore_id ||
                '';

              return {
                kiosk_id:
                  kioskId,

                firestore_id:
                  kiosk.firestore_id ||
                  '',

                name:
                  kiosk.name ||
                  kiosk.kiosk_name ||
                  'Unnamed Kiosk',

                status:
                  String(
                    kiosk.status ||
                      'active'
                  ).toLowerCase(),

                created_at:
                  kiosk.created_at ||
                  null,

                updated_at:
                  kiosk.updated_at ||
                  null,
              };
            }
          )
          .filter(
            (kiosk) =>
              kiosk.kiosk_id
          )
          .sort(
            (a, b) =>
              String(a.name || '').localeCompare(
                String(b.name || '')
              )
          );

      setKiosks(
        kioskData
      );

      console.log(
        'KIOSKS RECEIVED FROM NODE:',
        kioskData
      );

      console.log(
        'KIOSK COUNT:',
        kioskData.length
      );

      console.log(
        '================================='
      );

      return kioskData;

    } catch (err) {

      console.error(
        'FETCH KIOSKS THROUGH NODE ERROR:',
        err
      );

      setKiosks([]);

      setError(
        err.message ||
          'Failed to fetch kiosks from the backend.'
      );

      return [];

    } finally {

      setLoadingKiosks(false);

    }
  }

  // =========================================================
  // FETCH TERMINALS THROUGH NODE.JS
  // =========================================================
  //
  // React → Node.js → Firebase / MySQL
  //
  // backendApi.js:
  // GET /api/counters
  //

  async function fetchCounters() {

    setLoadingCounters(true);

    try {

      console.log(
        '================================='
      );

      console.log(
        'FETCHING TERMINALS THROUGH NODE.JS'
      );

      const response =
        await getTerminals();

      console.log(
        'RAW TERMINAL API RESPONSE:',
        response
      );

      const terminalRows =
        Array.isArray(response)
          ? response
          : Array.isArray(response?.data)
            ? response.data
            : [];

      const counterData =
        terminalRows.map(
          (counter) => {

            return {
              counter_id:
                counter.counter_id ||
                counter.id ||
                counter.firestore_id ||
                '',

              department_id:
                counter.department_id ||
                '',

              counter_number:
                counter.counter_number ??
                '',

              prefix:
                counter.prefix ||
                '',

              status:
                String(
                  counter.status ||
                    'inactive'
                ).toLowerCase(),

              assigned_staff_id:
                counter.assigned_staff_id ||
                '',

              kiosk_id:
                counter.kiosk_id ||
                '',

              created_at:
                counter.created_at ||
                null,

              updated_at:
                counter.updated_at ||
                null,
            };
          }
        );

      setCounters(
        counterData
      );

      console.log(
        'TERMINALS RECEIVED FROM NODE:',
        counterData
      );

      console.log(
        'TERMINAL COUNT:',
        counterData.length
      );

      console.log(
        '================================='
      );

      return counterData;

    } catch (err) {

      console.error(
        'FETCH TERMINALS THROUGH NODE ERROR:',
        err
      );

      setCounters([]);

      setError(
        err.message ||
          'Failed to fetch terminals from the backend.'
      );

      return [];

    } finally {

      setLoadingCounters(false);

    }
  }

  // =========================================================
  // FETCH DEPARTMENTS THROUGH NODE.JS
  // =========================================================
  //
  // React → Node.js → Firebase / MySQL
  //

async function fetchDepartments(
  kioskData = [],
  counterData = [],
  showLoading = true
) {
  if (showLoading) {
    setLoading(true);
  }

  setError(null);

  try {
    console.log('=================================');
    console.log('FETCHING DEPARTMENTS THROUGH NODE.JS');

    const response = await getDepartments();

    console.log(
      'RAW DEPARTMENT API RESPONSE:',
      response
    );

    // =========================================================
    // EXTRACT DEPARTMENT DATA
    // =========================================================

    const departmentRows =
      Array.isArray(response)
        ? response
        : Array.isArray(response?.data)
          ? response.data
          : [];

    console.log(
      'DEPARTMENTS RECEIVED FROM NODE:',
      departmentRows
    );

    console.log(
      'DEPARTMENT COUNT FROM NODE:',
      departmentRows.length
    );

    // =========================================================
    // FORMAT DEPARTMENTS
    // =========================================================

    const formatted = departmentRows
      .map((department) => {

        // -------------------------------------------------------
        // BASIC DEPARTMENT INFORMATION
        // -------------------------------------------------------

        const departmentId =
          department.department_id ||
          department.id ||
          '';

        const kioskId =
          department.kiosk_id ||
          '';

        const departmentPrefix =
          String(
            department.prefix || ''
          ).toUpperCase();

        const departmentName =
          String(
            department.name ||
            department.department_name ||
            ''
          );

        const normalizedStatus =
          String(
            department.status ||
            'active'
          ).toLowerCase();

        // -------------------------------------------------------
        // FIND KIOSK
        // -------------------------------------------------------

        const kiosk =
          kioskData.find(
            (item) =>
              String(item.kiosk_id) ===
                String(kioskId) ||
              (
                item.firestore_id &&
                String(item.firestore_id) ===
                  String(kioskId)
              )
          );

        // -------------------------------------------------------
        // FIND TERMINALS FOR THIS DEPARTMENT
        // -------------------------------------------------------

// =========================================================
// TERMINALS FOR THIS DEPARTMENT
// =========================================================

const departmentCounters =
  counterData.filter(
    (counter) =>
      String(counter.department_id) ===
      String(departmentId)
  );

const totalCounterCount =
  departmentCounters.length;

const activeCounterCount =
  departmentCounters.filter(
    (counter) =>
      String(
        counter.status || ''
      ).toLowerCase() === 'active'
  ).length;

// =========================================================
// LIVE VALUES FROM BACKEND
// =========================================================

const waitingCount =
  Number(
    department.waiting_count
  ) || 0;

const currentQueue =
  department.current_queue ||
  '—';
const activeTerminalCount =
  activeCounterCount;

// =========================================================
// FORMATTED DEPARTMENT
// =========================================================

const formattedDepartment = {

  id:
    departmentId,

  department_id:
    departmentId,

  department_name:
    departmentName,

  kiosk_id:
    kioskId,

  kiosk_name:
    kiosk?.name ||
    'Unassigned',

  location:
    department.location ||
    '',

  classification:
    department.classification ||
    '',

  prefix:
    departmentPrefix,

  // LIVE QUEUE DATA
  waiting:
    waitingCount,

  current_queue:
    currentQueue,

  // TERMINALS
  active_terminals:
    `${activeTerminalCount}/${totalCounterCount}`,

  terminal_count:
    totalCounterCount,

  active_terminal_count:
    activeTerminalCount,

avg_wait:
  department.predicted_waiting_time !== null &&
  department.predicted_waiting_time !== undefined
    ? `${Number(department.predicted_waiting_time)}m`
    : '—',

  est_time:
    Number(
      department.est_time
    ) || 5,

  status:
    normalizedStatus,

  created_at:
    department.created_at ||
    null,

  updated_at:
    department.updated_at ||
    null,
};

console.log(
  'FORMATTED DEPARTMENT:',
  formattedDepartment
);

return formattedDepartment;

      })
      .filter(
        (department) =>
          department.id &&
          department.department_name
      )
      .sort(
        (a, b) =>
          a.department_name.localeCompare(
            b.department_name
          )
      );

    // =========================================================
    // FINAL RESULTS
    // =========================================================

    console.log(
      '================================='
    );

    console.log(
      'FINAL DEPARTMENTS FOR REACT:',
      formatted
    );

    console.log(
      'FINAL DEPARTMENT COUNT:',
      formatted.length
    );

    console.log(
      '================================='
    );

    setDepartments(
      formatted
    );

  } catch (err) {

    console.error(
      'FETCH DEPARTMENTS THROUGH NODE ERROR:',
      err
    );

    setError(
      err.message ||
        'Failed to fetch departments from the backend.'
    );

    setDepartments([]);

} finally {
  if (showLoading) {
    setLoading(false);
  }
}
}

  // =========================================================
  // INITIAL LOAD
  // =========================================================

  useEffect(() => {

    async function loadData() {

      setLoading(true);
      setError(null);

      try {

        /*
         * All three resources are now loaded through Node.js.
         *
         * React
         *   ↓
         * Node.js
         *   ↓
         * Firebase / MySQL
         */

        const [
          kioskData,
          counterData,
        ] = await Promise.all([
          fetchKiosks(),
          fetchCounters(),
        ]);

        await fetchDepartments(
          kioskData,
          counterData
        );

      } catch (err) {

        console.error(
          'DEPARTMENT MANAGEMENT INITIAL LOAD ERROR:',
          err
        );

        setError(
          err.message ||
            'Failed to load department management data.'
        );

        setLoading(false);

      }
    }

    loadData();

    const handleSyncedChange = () => loadData();
    window.addEventListener('offline-sync-success', handleSyncedChange);
    return () => window.removeEventListener('offline-sync-success', handleSyncedChange);

  }, []);

  // =========================================================
  // OPEN ADD DEPARTMENT
  // =========================================================

  async function openAdd() {

    setError(null);
    setSuccess('');

    const kioskData =
      await fetchKiosks();

    const activeKioskCount =
      kioskData.filter(
        (kiosk) =>
          String(
            kiosk.status || ''
          ).toLowerCase() ===
          'active'
      ).length;

    if (
      activeKioskCount ===
      0
    ) {

      setError(
        'No active kiosks were found. Please add or activate a kiosk first.'
      );
    }

    setForm({
      ...EMPTY_FORM,
    });

    setEditingId(
      'new'
    );
  }

  // =========================================================
  // OPEN EDIT
  // =========================================================

  function openEdit(
    department
  ) {

    setForm({

      department_name:
        department.department_name ||
        '',

      kiosk_id:
        department.kiosk_id ||
        '',

      prefix:
        department.prefix ||
        '',

      status:
        department.status ||
        'active',

    });

    setEditingId(
      department.id
    );

    setError(null);
    setSuccess('');
  }

  // =========================================================
  // CLOSE MODAL
  // =========================================================

  function closeModal() {

    if (saving) {
      return;
    }

    setEditingId(
      null
    );

    setForm({
      ...EMPTY_FORM,
    });

    setError(null);
  }

  // =========================================================
  // SAVE DEPARTMENT
  // =========================================================

  async function handleSave() {

    const departmentName =
      form.department_name.trim();

    const prefix =
      form.prefix
        .trim()
        .toUpperCase();

    if (!departmentName) {

      setError(
        'Department name is required.'
      );

      return;
    }

    if (!form.kiosk_id) {

      setError(
        'Please select a kiosk.'
      );

      return;
    }

    const selectedKiosk =
      kiosks.find(
        (kiosk) =>
          String(
            kiosk.kiosk_id
          ) ===
            String(
              form.kiosk_id
            ) ||
          (
            kiosk.firestore_id &&
            String(
              kiosk.firestore_id
            ) ===
              String(
                form.kiosk_id
              )
          )
      );

    if (!selectedKiosk) {

      setError(
        'The selected kiosk could not be found. Please select a kiosk again.'
      );

      return;
    }

    // Only active kiosks can receive a new department.

    if (
      String(
        selectedKiosk.status || ''
      ).toLowerCase() !==
      'active'
    ) {

      setError(
        'The selected kiosk is inactive. Please select an active kiosk.'
      );

      return;
    }

    setSaving(true);
    setError(null);
    setSuccess('');

    try {

// =====================================================
// DUPLICATE CHECK
// =====================================================

const duplicate = departments.find(
  (department) => {
    // Ignore the department currently being edited
    if (
      editingId !== 'new' &&
      String(department.id) === String(editingId)
    ) {
      return false;
    }

    const existingName = String(
      department.department_name || ''
    )
      .trim()
      .toLowerCase();

    return (
      existingName ===
      departmentName.trim().toLowerCase()
    );
  }
);

if (duplicate) {
  setError(
    `A department named "${departmentName}" already exists.`
  );
  return;
}

      // =====================================================
      // PAYLOAD
      // =====================================================

      const departmentData = {

        name:
          departmentName,

        kiosk_id:
          form.kiosk_id,

        prefix:
          prefix || '',

        status:
          String(
            form.status ||
              'active'
          ).toLowerCase(),

        classification:
          '',

        location:
          '',

        est_time:
          5,
      };

      console.log(
        'DEPARTMENT PAYLOAD:',
        departmentData
      );

      // =====================================================
      // CREATE
      // =====================================================

      if (
        editingId ===
        'new'
      ) {

        const response =
          await createDepartment(
            departmentData
          );

        console.log(
          'CREATE DEPARTMENT RESPONSE:',
          response
        );

        setSuccess(
          `"${departmentName}" was added successfully.`
        );

      }

      // =====================================================
      // UPDATE
      // =====================================================

      else {

        const response =
          await updateDepartment(
            editingId,
            departmentData
          );

        console.log(
          'UPDATE DEPARTMENT RESPONSE:',
          response
        );

        setSuccess(
          `"${departmentName}" was updated successfully.`
        );
      }

      // =====================================================
      // CLOSE MODAL
      // =====================================================

      setEditingId(
        null
      );

      setForm({
        ...EMPTY_FORM,
      });

      // =====================================================
      // REFRESH ALL DATA THROUGH NODE.JS
      // =====================================================

      const [
        refreshedKiosks,
        refreshedCounters,
      ] = await Promise.all([
        fetchKiosks(),
        fetchCounters(),
      ]);

      await fetchDepartments(
        refreshedKiosks,
        refreshedCounters
      );

    } catch (err) {

      console.error(
        'SAVE DEPARTMENT THROUGH NODE ERROR:',
        err
      );

      setError(
        err.message ||
          'Failed to save department through the backend.'
      );

    } finally {

      setSaving(false);

    }
  }

  // Step 1 -> Step 2. Selecting departments only opens the confirmation
  // message. Nothing is deleted and no PIN is requested until it is confirmed.
  function handleResetSelectionContinue() {
    if (selectedResetIds.length === 0) {
      return;
    }

    setResettingIds(selectedResetIds);
    setShowResetSelection(false);
    setShowResetConfirmation(true);
    setError(null);
    setSuccess('');
  }

  function handleResetConfirmationNo() {
    setShowResetConfirmation(false);
    setResettingIds([]);
    setSelectedResetIds([]);
  }

  /*
  |--------------------------------------------------------------------------
  | SECURITY PIN GATE
  |--------------------------------------------------------------------------
  |
  | Step 2 -> Step 3. Resetting department records is a protected action. If
  | this user has no Security PIN yet, ask them to create one instead of
  | showing a PIN prompt they cannot possibly satisfy.
  |
  */
  async function handleResetConfirmationYes() {
    setShowResetConfirmation(false);
    setPinInput('');

    const firebaseUser = auth.currentUser;

    if (!firebaseUser) {
      setError(
        'Your authentication session is unavailable. Please log in again.'
      );
      return;
    }

    try {
      const status = await getSecurityPinStatus(firebaseUser);

      if (readPinIsSet(status)) {
        setShowResetPin(true);
      } else {
        setShowPinSetup(true);
      }
    } catch (statusError) {
      console.error(
        'Security PIN status check failed:',
        statusError
      );

      // Status unavailable - fall back to asking for the PIN.
      setShowResetPin(true);
    }
  }

async function handleResetPinConfirm() {
  if (resettingIds.length === 0) {
    return;
  }

  if (pinInput.length !== 6) {
    return;
  }

  const firebaseUser = auth.currentUser;

  if (!firebaseUser) {
    setError(
      'Your authentication session is unavailable. Please log in again.'
    );
    return;
  }

  setVerifyingResetPin(true);
  setError(null);

  try {
    await validateSecurityPin(
      firebaseUser,
      pinInput
    );

    await handleReset();
  } catch (error) {
    console.error(
      'Department reset Security PIN verification error:',
      error
    );

    setError(
      error?.message ||
        'Invalid Security PIN. Please try again.'
    );

    setPinInput('');
  } finally {
    setVerifyingResetPin(false);
  }
}

  // =========================================================
  // RESET DEPARTMENT
  // =========================================================

async function handleReset() {
  if (resettingIds.length === 0) {
    return;
  }

  const selectedDepartments = departments.filter(
    (department) =>
      resettingIds.some(
        (id) =>
          String(id) ===
          String(department.id)
      )
  );

  if (selectedDepartments.length === 0) {
    setError('No selected departments were found.');
    return;
  }

  try {
await resetDepartmentIds(
      selectedDepartments.map(
        (department) => department.id
      )
    );

    const [
      refreshedKiosks,
      refreshedCounters,
    ] = await Promise.all([
      fetchKiosks(),
      fetchCounters(),
    ]);

    await fetchDepartments(
      refreshedKiosks,
      refreshedCounters
    );

    setShowResetPin(false);
    setResettingIds([]);
    setSelectedResetIds([]);
    setPinInput('');
    setError(null);

    setSuccess(
      selectedDepartments.length === 1
        ? `Department "${selectedDepartments[0].department_name}" was deleted successfully.`
        : `${selectedDepartments.length} departments were deleted successfully.`
    );

    // Step 4. Done.
    setResetDoneCount(selectedDepartments.length);
    setShowResetDone(true);
  } catch (error) {
    console.error(
      'Department reset backend error:',
      error
    );

    const message = error?.message ||
      'Failed to delete the selected departments from the backend.';
    if (/user\(s\) are still assigned/i.test(message)) {
      setResetError(message);
    } else {
      setError(message);
    }
  }
}

  // =========================================================
  // SEARCH
  // =========================================================

  useEffect(() => {

    setPage(1);

  }, [searchQuery]);

  const filteredDepartments =
    departments.filter(
    (department) => {
      const search =
        searchQuery
          .toLowerCase()
          .trim();

      const departmentName =
        String(
          department.department_name ||
            ''
        ).toLowerCase();

      const kioskName =
        String(
          department.kiosk_name ||
            ''
        ).toLowerCase();

      const status =
        String(
          department.status ||
            ''
        ).toLowerCase();

      return (
        departmentName.includes(
          search
        ) ||
        kioskName.includes(
          search
        ) ||
        status.includes(
          search
        )
      );
    }
  );

  // =========================================================
  // PAGINATION
  // =========================================================

  const totalPages =
    Math.max(
      1,
      Math.ceil(
        filteredDepartments.length /
          PAGE_SIZE
      )
    );

  const currentPage =
    Math.min(
      page,
      totalPages
    );

  const firstIndex =
    (currentPage - 1) *
    PAGE_SIZE;

  const paginatedDepartments =
    filteredDepartments.slice(
      firstIndex,
      firstIndex +
        PAGE_SIZE
    );

  // =========================================================
  // SUMMARY METRICS
  // =========================================================

const totalWaiting =
  departments.reduce(
    (total, department) =>
      total +
      (Number(department.waiting) || 0),
    0
  );
const activeDepts = departments.filter(
  (department) =>
    String(department.status || '').toLowerCase() === 'active'
).length;

  const totalDepts = departments.length;
const departmentsWithPrediction = departments.filter(
  (department) =>
    department.predicted_waiting_time !== null &&
    department.predicted_waiting_time !== undefined
);

const averageWait =
  departmentsWithPrediction.length > 0
    ? Math.round(
        departmentsWithPrediction.reduce(
          (total, department) =>
            total +
            Number(department.predicted_waiting_time),
          0
        ) / departmentsWithPrediction.length
      )
    : 0;
const totalActiveTerminals =
  departments.reduce(
    (total, department) =>
      total +
      (
        Number(
          department.active_terminal_count
        ) || 0
      ),
    0
  );
  // =========================================================
  // MODAL STATE
  // =========================================================

  const isModalOpen =
    editingId !== null;

  const isEditing =
    isModalOpen &&
    editingId !== 'new';

  // =========================================================
  // RENDER
  // =========================================================
return (
  <div className="space-y-6">

    {/* PAGE HEADER */}

    <div className="flex flex-col items-stretch justify-between gap-3 sm:flex-row sm:items-center">

      <div>
        <h1 className="text-2xl font-bold text-[#1F2937]">
          Department Management
        </h1>

        <p className="mt-0.5 text-xs text-[#4B5563]">
          Configure departments and associate them with hospital kiosks.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">

        <button
          type="button"
          onClick={() => {
            setSelectedResetIds([]);
            setShowResetSelection(true);
            setError(null);
            setSuccess('');
          }}
          className="swu-press rounded-md border border-[#E5E7EB] bg-white px-4 py-2 text-xs font-semibold text-[#4B5563] transition-colors hover:border-[#F0DADA] hover:bg-[#FBF1F1] hover:text-[#9D0A0E]"
        >
          Reset Departments
        </button>

        <button
          type="button"
          onClick={openAdd}
          disabled={loadingKiosks}
          className="swu-press flex items-center gap-1.5 rounded-md bg-[#9D0A0E] px-4 py-2 text-xs font-semibold text-white shadow-sm transition-all duration-200 hover:bg-[#7D080B] hover:shadow-md hover:shadow-[#9D0A0E]/25 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Plus size={15} />
          {loadingKiosks ? 'Loading Kiosks...' : 'Add Department'}
        </button>

      </div>

    </div>

    {/* ERROR */}

    {error && (
      <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
        {error}
      </div>
    )}

    {/* SUCCESS */}

    {success && (
      <div className="rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-700">
        {success}
      </div>
    )}

    {/* SUMMARY CARDS */}

    <div className="swu-stagger grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">

      {/* DEPARTMENT */}

      <div className="swu-card flex flex-col justify-between rounded-xl border border-[#E5E7EB] bg-white p-4 shadow-sm transition-all duration-200 hover:-translate-y-1 hover:border-[#9D0A0E]/30 hover:shadow-md">

        <div className="flex items-center justify-between">

          <span className="text-xs font-bold uppercase tracking-wider text-[#4B5563]">
            DEPARTMENT
          </span>

          <Building2
            size={18}
            className="text-[#4B5563]"
          />

        </div>

        <div className="mt-3">

          <p className="text-2xl font-bold text-[#1F2937]">
            {activeDepts}/{totalDepts}
          </p>

          <p className="mt-1 text-xs font-semibold uppercase tracking-wider text-[#4B5563]">
            ACTIVE DEPARTMENTS
          </p>

        </div>

      </div>
        {/* TOTAL WAITING */}

        <div className="swu-card flex flex-col justify-between rounded-xl border border-[#E5E7EB] bg-white p-4 shadow-sm transition-all duration-200 hover:-translate-y-1 hover:border-[#9D0A0E]/30 hover:shadow-md">

          <div className="flex items-center justify-between">

            <span className="text-xs font-bold uppercase tracking-wider text-[#4B5563]">
              TOTAL WAITING
            </span>

            <Users
              size={18}
              className="text-[#4B5563]"
            />

          </div>

          <div className="mt-3">

            <p className="text-2xl font-bold text-[#1F2937]">
              {totalWaiting}
            </p>

            <p className="mt-1 text-xs font-semibold uppercase tracking-wider text-[#4B5563]">
              ACROSS ALL DEPARTMENTS
            </p>

          </div>

        </div>

        {/* AVERAGE WAIT */}

        <div className="swu-card flex flex-col justify-between rounded-xl border border-[#E5E7EB] bg-white p-4 shadow-sm transition-all duration-200 hover:-translate-y-1 hover:border-[#9D0A0E]/30 hover:shadow-md">

          <div className="flex items-center justify-between">

            <span className="text-xs font-bold uppercase tracking-wider text-[#4B5563]">
              AVERAGE WAIT
            </span>

            <Clock
              size={18}
              className="text-[#4B5563]"
            />

          </div>

          <div className="mt-3">

            <p className="text-2xl font-bold text-[#1F2937]">
              {averageWait}m
            </p>

            <p className="mt-1 text-xs font-semibold uppercase tracking-wider text-[#4B5563]">
              AVERAGE WAIT TIME
            </p>

          </div>

        </div>

        {/* TERMINAL */}

        <div className="swu-card flex flex-col justify-between rounded-xl border border-[#E5E7EB] bg-white p-4 shadow-sm transition-all duration-200 hover:-translate-y-1 hover:border-[#9D0A0E]/30 hover:shadow-md">

          <div className="flex items-center justify-between">

            <span className="text-xs font-bold uppercase tracking-wider text-[#4B5563]">
              TERMINALS
            </span>

            <Monitor
              size={18}
              className="text-[#4B5563]"
            />

          </div>

          <div className="mt-3">

            <p className="text-2xl font-bold text-[#1F2937]">
              {loadingCounters
                ? '...'
                : totalActiveTerminals}
            </p>

            <p className="mt-1 text-xs font-semibold uppercase tracking-wider text-[#4B5563]">
              ACTIVE TERMINALS
            </p>

          </div>

        </div>

      </div>

      {/* =====================================================
          DEPARTMENT OVERVIEW
      ===================================================== */}

      <div className="swu-enter rounded-xl border border-[#E5E7EB] bg-white shadow-sm">

        {/* HEADER */}

        <div className="flex items-center justify-between border-b border-[#E5E7EB] px-6 py-4">

          <h2 className="text-base font-bold text-[#1F2937]">
            Department Overview
          </h2>

          <div className="relative w-80">

            <input
              type="text"
              placeholder="Search department"
              value={searchQuery}
              onChange={(e) =>
                setSearchQuery(
                  e.target.value
                )
              }
              className="w-full rounded-full border border-[#E5E7EB] bg-[#F8F9FA] py-2 pl-4 pr-10 text-xs text-[#1F2937] placeholder-[#9CA3AF] focus:border-[#9D0A0E] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#9D0A0E]/20"
            />

            <Search
              size={15}
              className="absolute right-3.5 top-2.5 text-[#4B5563]"
            />

          </div>

        </div>

        {/* TABLE */}

        <div className="overflow-x-auto">

          <table className="w-full text-left text-xs">

            <thead>

              <tr className="border-b border-[#E5E7EB] bg-[#FBF1F1] text-xs font-semibold uppercase tracking-wider text-[#4B5563]">

                <th className="px-6 py-3.5">
                  DEPARTMENT
                </th>

                <th className="px-6 py-3.5">
                  KIOSK
                </th>

                <th className="px-6 py-3.5 text-center">
                  WAITING
                </th>

                <th className="px-6 py-3.5 text-center">
                  CURRENT QUEUE
                </th>

                <th className="px-6 py-3.5 text-center">
                  ACTIVE TERMINALS
                </th>

                <th className="px-6 py-3.5 text-center">
                  AVG WAIT
                </th>

                <th className="px-6 py-3.5 text-right">
                  STATUS
                </th>
              </tr>

            </thead>

            <tbody className="divide-y divide-[#F1F3F5] text-[#4B5563]">

              {/* LOADING */}

              {loading && (
                <tr>

                  <td
                    colSpan={7}
                    className="px-6 py-8 text-center text-[#4B5563]"
                  >
                    Loading departments from backend...
                  </td>

                </tr>
              )}

              {/* EMPTY */}

              {!loading &&
                filteredDepartments.length ===
                  0 && (
                  <tr>

                    <td
                      colSpan={7}
                      className="px-6 py-8 text-center text-[#4B5563]"
                    >
                      No departments found matching your search.
                    </td>

                  </tr>
                )}

              {/* DEPARTMENTS */}
              {/* DEPARTMENTS */}

              {!loading &&
                paginatedDepartments.map((department) => (
                  <tr
                    key={department.id}
                    onClick={() => openEdit(department)}
                    className="cursor-pointer transition-colors hover:bg-[#FBF1F1]"
                  >
                    {/* DEPARTMENT */}

                    <td className="px-6 py-4 font-semibold text-[#1F2937]">
                      {department.department_name}
                    </td>

                    {/* KIOSK */}

                    <td className="px-6 py-4">
                      <div className="flex items-center gap-2">
                        <Monitor
                          size={14}
                          className="text-[#4B5563]"
                        />

                        <span
                          className={
                            department.kiosk_name === 'Unassigned'
                              ? 'text-[#4B5563]'
                              : 'font-medium text-[#4B5563]'
                          }
                        >
                          {department.kiosk_name}
                        </span>
                      </div>
                    </td>

                    {/* WAITING */}

                    <td className="px-6 py-4 text-center text-[#1F2937]">
                      {department.waiting}
                    </td>

                    {/* CURRENT QUEUE */}

                    <td className="px-6 py-4 text-center font-medium text-[#1F2937]">
                      {department.current_queue}
                    </td>

                    {/* ACTIVE TERMINALS */}

                    <td className="px-6 py-4 text-center text-[#4B5563]">
                      {department.active_terminals}
                    </td>

                    {/* AVG WAIT */}

                    <td className="px-6 py-4 text-center text-[#4B5563]">
                      {department.avg_wait}
                    </td>

                    {/* STATUS */}

                    <td className="px-6 py-4 text-right">
                      <span
                        className={
                          department.status === 'active'
                            ? 'font-medium text-[#1F2937]'
                            : 'font-medium text-[#4B5563]'
                        }
                      >
                        {String(department.status || 'active')
                          .charAt(0)
                          .toUpperCase() +
                          String(department.status || 'active').slice(1)}
                      </span>
                    </td>

                  </tr>
                ))}
            </tbody>
          </table>
        </div>

        {/* PAGINATION */}

        <div className="flex items-center justify-between border-t border-[#E5E7EB] px-6 py-4 text-xs text-[#4B5563]">
          <span>
            {filteredDepartments.length === 0
              ? 'No departments to show'
              : `Showing ${firstIndex + 1} to ${
                  firstIndex + paginatedDepartments.length
                } of ${filteredDepartments.length} departments`}
          </span>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                setPage((p) => Math.max(1, p - 1))
              }
              disabled={currentPage === 1}
              className="swu-press rounded-md border border-[#E5E7EB] bg-white px-2.5 py-1 text-[#4B5563] transition-colors hover:border-[#9CA3AF] hover:bg-[#F1F3F5] disabled:cursor-not-allowed disabled:opacity-50"
            >
              Prev
            </button>

            {getPageNumbers(currentPage, totalPages).map((number) => (
              <button
                key={number}
                type="button"
                onClick={() => setPage(number)}
                aria-current={
                  number === currentPage ? 'page' : undefined
                }
                className={`rounded-md border px-3 py-1 transition ${
                  number === currentPage
                    ? 'border-[#9D0A0E] bg-[#9D0A0E] font-semibold text-white'
                    : 'border-[#E5E7EB] bg-white text-[#4B5563] hover:bg-[#F1F3F5]'
                }`}
              >
                {number}
              </button>
            ))}

            <button
              type="button"
              onClick={() =>
                setPage((p) => Math.min(totalPages, p + 1))
              }
              disabled={currentPage === totalPages}
              className="swu-press rounded-md border border-[#E5E7EB] bg-white px-2.5 py-1 text-[#4B5563] transition-colors hover:border-[#9CA3AF] hover:bg-[#F1F3F5] disabled:cursor-not-allowed disabled:opacity-50"
            >
              Next
            </button>
          </div>
        </div>
      </div>

      {/* =====================================================
          DEPARTMENT VOLUME
      ===================================================== */}

      <div className="swu-card rounded-xl border border-[#E5E7EB] bg-white p-6 shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:border-[#9D0A0E]/30 hover:shadow-md">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-[#1F2937]">
              Department Volume
            </h2>
            <p className="mt-0.5 text-xs text-[#4B5563]">
              Waiting patients per department
            </p>
          </div>
          <button type="button" onClick={() => {
                const rows = departments.map((d) => ({ name: d.department_name || d.name || 'Department', waiting: Number(d.waiting) || 0, est_wait_mins: d.est_time || 0 }));
                const csv = [['Department','Waiting','Est Wait (mins)'], ...rows.map((r) => [r.name, r.waiting, r.est_wait_mins])].map((r) => r.map((v) => '"' + String(v).replace(/"/g, '""') + '"').join(',')).join('\n');
                const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = 'department-volume.csv';
                document.body.appendChild(a);
                a.click();
                a.remove();
                URL.revokeObjectURL(url);
              }} className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-[#E5E7EB] bg-white text-[#4B5563] transition hover:bg-[#FBF1F1] hover:text-[#9D0A0E]" aria-label="Export graph" title="Export graph"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg></button>
        </div>

        <div className="mt-4">
          <DepartmentVolumeChart departments={departments} />
        </div>
      </div>
        {/* =====================================================
            ADD / EDIT DEPARTMENT MODAL
        ===================================================== */}

        {isModalOpen && (
<AddDepartmentModal
  open={isModalOpen}
  form={form}
  setForm={setForm}
  onSave={handleSave}
  onClose={closeModal}
  isEditing={isEditing}
  saving={saving}
  kiosks={kiosks}
  onAddKiosk={handleAddKiosk}
/>
        )}
    <AddKioskModal
  open={showAddKioskModal}
  onClose={() => setShowAddKioskModal(false)}
  onSuccess={(newKiosk) => {
    const formattedKiosk = {
      kiosk_id:
        newKiosk.kiosk_id ??
        newKiosk.id,

      firestore_id:
        newKiosk.firestore_id ??
        '',

      name:
        newKiosk.name ??
        newKiosk.kiosk ??
        'Unnamed Kiosk',

      status:
        String(
          newKiosk.status ??
            'active'
        ).toLowerCase(),
    };

    setKiosks((current) => [
      ...current,
      formattedKiosk,
    ]);

    setForm((current) => ({
      ...current,
      kiosk_id:
        formattedKiosk.kiosk_id,
    }));

    setShowAddKioskModal(false);
  }}
/>

        {/* =====================================================
            RESET DEPARTMENT SELECTION MODAL
        ===================================================== */}

        <ResetDepartmentSelectionModal
          open={showResetSelection}
          onClose={() => {
            setShowResetSelection(false);
            setSelectedResetIds([]);
          }}
          departments={departments}
          selectedResetIds={selectedResetIds}
          setSelectedResetIds={setSelectedResetIds}
          onContinue={handleResetSelectionContinue}
        />

    <ResetDepartmentConfirmationModal
      open={showResetConfirmation}
      onClose={handleResetConfirmationNo}
      onConfirm={handleResetConfirmationYes}
      selectedDepartments={departments.filter((department) =>
        resettingIds.some(
          (id) =>
            String(id) === String(department.id)
        )
      )}
    />

    {/* =====================================================
        RESET PIN MODAL
    ===================================================== */}

    {showPinSetup && (
      <SecurityPinModal
        mode="setup"
        onClose={() => {
          setShowPinSetup(false);
          setResettingIds([]);
        }}
        onSuccess={() => {
          // PIN created - continue straight to the reset they asked for.
          setShowPinSetup(false);
          handleReset();
        }}
      />
    )}

    <ResetPinModal
      open={showResetPin}
      onClose={() => {
        if (verifyingResetPin) {
          return;
        }

        setShowResetPin(false);
        setResettingIds([]);
        setPinInput('');
      }}
      onConfirm={handleResetPinConfirm}
      pinInput={pinInput}
      setPinInput={setPinInput}
      verifying={verifyingResetPin}
    />

    <ResetDepartmentDoneModal
      open={showResetDone}
      count={resetDoneCount}
      onClose={() => setShowResetDone(false)}
    />

    <ResetDepartmentErrorModal
      message={resetError}
      onClose={() => setResetError('')}
    />

      </div>
    );
}

// Step 4 of the reset flow: done.
function ResetDepartmentDoneModal({ open, count, onClose }) {
  if (!open) {
    return null;
  }

  return (
    <div className="swu-enter-fade fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 px-4">
      <div className="swu-pop w-full max-w-sm rounded-xl bg-white shadow-xl">
        <div className="px-6 pb-2 pt-6 text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-emerald-50 text-emerald-600">
            <CheckCircle2 size={22} />
          </div>

          <h2 className="text-lg font-bold text-[#1F2937]">Reset complete</h2>

          <p className="mt-2 text-sm text-[#4B5563]">
            {count === 1
              ? '1 department has been reset.'
              : `${count} departments have been reset.`}
          </p>
        </div>

        <div className="mt-4 flex items-center justify-center rounded-b-xl border-t border-[#E5E7EB] bg-[#F8F9FA] px-6 py-4">
          <button
            type="button"
            onClick={onClose}
            className="swu-press rounded-lg bg-[#9D0A0E] px-6 py-2 text-sm font-semibold text-white shadow-sm transition-all duration-200 hover:bg-[#7D080B]"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

function ResetDepartmentErrorModal({ message, onClose }) {
  if (!message) return null;

  return (
    <div className="swu-enter-fade fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/50 px-4">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="reset-department-error-title"
        className="swu-pop w-full max-w-md rounded-xl bg-white shadow-xl"
      >
        <div className="px-6 pb-5 pt-6">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-red-50 text-red-600">
            <AlertCircle size={22} />
          </div>
          <h2 id="reset-department-error-title" className="text-center text-lg font-bold text-[#1F2937]">
            Unable to reset department
          </h2>
          <p className="mt-2 text-center text-sm leading-6 text-[#4B5563]">{message}</p>
        </div>
        <div className="flex justify-center rounded-b-xl border-t border-[#E5E7EB] bg-[#F8F9FA] px-6 py-4">
          <button
            type="button"
            onClick={onClose}
            className="swu-press rounded-lg bg-[#9D0A0E] px-5 py-2 text-sm font-semibold text-white hover:bg-[#7D080B]"
          >
            OK
          </button>
        </div>
      </div>
    </div>
  );
}

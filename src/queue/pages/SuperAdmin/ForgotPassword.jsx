import { useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';

import {
  ShieldAlert,
  ShieldCheck,
  Mail,
  ArrowRight,
  Check,
  Eye,
  EyeOff,
  Lock,
  AlertTriangle,
  CheckCircle2,
  Circle,
  X,
  ArrowLeft,
} from 'lucide-react';
import LoginBG1 from '../../../assets/LoginBG1.jpg';
import Footer from '../../components/Footer';
import Logo from '../../components/Logo';
import useResolvedImage from '../../hooks/useResolvedImage';
import { brandingMediaUrl } from '../../services/apiBase';
import { usePatientBranding } from '../../services/patientBranding';

/*
 * Password recovery uses Firebase Authentication's built-in reset:
 *
 *   /forgot-password  -> sendPasswordResetEmail()  emails a reset link
 *   /reset-password   -> confirmPasswordReset()    sets the new password
 *
 * For the emailed link to open /reset-password (instead of Firebase's
 * default page), set the action URL in Firebase Console -> Authentication
 * -> Templates -> Password reset.
 *
 * PREVIEW (no email needed):
 *   /reset-password?preview=form
 *   /reset-password?preview=done
 */


function RecoveryShell({ children }) {
  const { systemName, logo, loginBackground, updatedAt } = usePatientBranding();
  const loginBackgroundImage = useResolvedImage(
    brandingMediaUrl(loginBackground, 'loginBackground', updatedAt),
    LoginBG1
  );

  return (
    <div
      className="relative flex min-h-screen items-center justify-center bg-cover bg-center bg-no-repeat px-4 py-10"
      style={{ backgroundImage: `url("${loginBackgroundImage}")` }}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0" style={{ backgroundColor: 'color-mix(in srgb, var(--swu-accent) 45%, #2a0a0a)' }}
      />

      <div className="swu-pop relative z-10 w-full max-w-sm overflow-hidden rounded-2xl bg-white shadow-2xl">
        <div className="flex flex-col items-center border-b border-[#F1F3F5] px-7 pb-4 pt-6">
          <Logo src={logo} size="sm" alt={systemName} />
          <p className="mt-2 text-xs font-bold text-[#1F2937]">{systemName}</p>
        </div>

        {children}
      </div>
    </div>
  );
}

function CardHeader({ icon: Icon, title, description, tone = 'red' }) {
  return (
    <div className="px-7 pb-5 pt-8 text-center">
      <div
        className={`mx-auto flex h-11 w-11 items-center justify-center rounded-xl ${
          tone === 'green'
            ? 'bg-emerald-100 text-emerald-700'
            : 'bg-[#FBF1F1] text-[#9D0A0E]'
        }`}
      >
        <Icon size={20} />
      </div>

      <h1 className="mt-4 text-xl font-bold text-[#1F2937]">{title}</h1>

      {description && (
        <p className="mx-auto mt-2 max-w-xs text-sm leading-6 text-[#4B5563]">
          {description}
        </p>
      )}
    </div>
  );
}

function ErrorBox({ children }) {
  if (!children) return null;

  return (
    <div className="swu-enter mt-3 flex items-start gap-2 rounded-lg border border-[#F0DADA] bg-[#FBF1F1] px-3 py-2 text-xs text-[#9D0A0E]">
      <AlertTriangle size={12} className="mt-0.5 shrink-0" />
      {children}
    </div>
  );
}

function PrimaryButton({ children, disabled, onClick, type = 'button' }) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className="swu-press mt-5 flex w-full items-center justify-center gap-2 rounded-lg bg-[#9D0A0E] py-2.5 text-sm font-bold text-white transition-all duration-200 hover:bg-[#7D080B] focus:outline-none focus:ring-4 focus:ring-[#9D0A0E]/30 disabled:cursor-not-allowed disabled:opacity-50"
    >
      {children}
    </button>
  );
}

function SecondaryButton({ children, onClick, disabled }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="swu-press mt-2 w-full rounded-lg border border-[#E5E7EB] bg-white py-2.5 text-sm font-medium text-[#4B5563] transition hover:bg-[#F1F3F5] disabled:opacity-50"
    >
      {children}
    </button>
  );
}

function ProtocolFooter() {
  return (
    <div className="mt-5 border-t border-[#E5E7EB] pt-4">
      <p className="flex items-center justify-center gap-1.5 text-xs uppercase tracking-wide text-[#9CA3AF]">
        <Lock size={10} />
        256-bit encrypted hospital administration protocol
      </p>

      <Footer variant="compact" className="mt-2.5" />
    </div>
  );
}


/* =========================================================
   /forgot-password
========================================================= */
export default function ForgotPassword() {
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [code, setCode] = useState(['', '', '', '', '', '']);

  const [step, setStep] = useState('email');

  const [error, setError] = useState(null);
  const [sending, setSending] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [resending, setResending] = useState(false);
const codeInputRefs = useRef([]);

  function handleCodeChange(index, value) {
    // Only allow one number per box
    const numericValue = value.replace(/\D/g, '').slice(-1);

    const newCode = [...code];
    newCode[index] = numericValue;

    setCode(newCode);
    setError(null);

    // Automatically move to next box
    if (numericValue && index < 5) {
     codeInputRefs.current[index + 1]?.focus();
    }
  }

 function handleCodeKeyDown(index, event) {
  if (
    event.key === 'Backspace' &&
    !code[index] &&
    index > 0
  ) {
    codeInputRefs.current[index - 1]?.focus();
  }

  if (event.key === 'ArrowLeft' && index > 0) {
    codeInputRefs.current[index - 1]?.focus();
  }

  if (event.key === 'ArrowRight' && index < 5) {
    codeInputRefs.current[index + 1]?.focus();
  }
}

  function handleCodePaste(event) {
    event.preventDefault();

    const pasted = event.clipboardData
      .getData('text')
      .replace(/\D/g, '')
      .slice(0, 6);

    if (!pasted) return;

    const newCode = ['', '', '', '', '', ''];

    pasted.split('').forEach((digit, index) => {
      newCode[index] = digit;
    });

    setCode(newCode);

    const nextIndex = Math.min(pasted.length, 5);
   codeInputRefs.current[nextIndex]?.focus();
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError(null);

    const trimmed = email.trim().toLowerCase();

    if (!trimmed) {
      setError('Email is required.');
      return;
    }

    setSending(true);

    try {
      /*
       * NEW BACKEND FLOW
       *
       * The backend will:
       * 1. Check the SWU Med account
       * 2. Generate a 6-digit verification code
       * 3. Store the code temporarily
       * 4. Send the code using your SWU Med email
       */

      const response = await fetch(
        `${import.meta.env.VITE_API_URL || 'http://localhost:5000'}/api/auth/forgot-password/send-code`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            email: trimmed,
          }),
        }
      );

      const result = await response.json();

      if (!response.ok || !result.success) {
        throw new Error(
          result.message || 'Unable to send verification code.'
        );
      }

      setEmail(trimmed);
      setCode(['', '', '', '', '', '']);
      setStep('code');

    } catch (sendError) {
      setError(
        sendError?.message ||
          'Unable to send verification code. Please try again.'
      );
    } finally {
      setSending(false);
    }
  }

  async function handleVerifyCode(event) {
    event.preventDefault();
    setError(null);

    const verificationCode = code.join('');

    if (verificationCode.length !== 6) {
      setError('Please enter the complete 6-digit verification code.');
      return;
    }

    setVerifying(true);

    try {
      const response = await fetch(
        `${import.meta.env.VITE_API_URL || 'http://localhost:5000'}/api/auth/forgot-password/verify-code`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            email,
            code: verificationCode,
          }),
        }
      );

      const result = await response.json();

      if (!response.ok || !result.success) {
        throw new Error(
          result.message || 'Invalid verification code.'
        );
      }

      /*
       * The backend should return a short-lived
       * reset token after the code is verified.
       *
       * We pass it to the password page.
       */

           sessionStorage.setItem(
        'swu_password_reset_token',
        result.resetToken
      );

      sessionStorage.setItem(
        'swu_password_reset_email',
        email
      );

      navigate('/reset-password', {
        replace: true,
      });

    } catch (verifyError) {
      setError(
        verifyError?.message ||
          'The verification code is invalid or has expired.'
      );
    } finally {
      setVerifying(false);
    }
  }

  async function handleResendCode() {
    setError(null);
    setResending(true);

    try {
      const response = await fetch(
        `${import.meta.env.VITE_API_URL || 'http://localhost:5000'}/api/auth/forgot-password/send-code`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            email,
          }),
        }
      );

      const result = await response.json();

      if (!response.ok || !result.success) {
        throw new Error(
          result.message || 'Unable to resend verification code.'
        );
      }

      setCode(['', '', '', '', '', '']);

    } catch (resendError) {
      setError(
        resendError?.message ||
          'Unable to resend the verification code.'
      );
    } finally {
      setResending(false);
    }
  }

  /* =====================================================
     STEP 2 — VERIFICATION CODE
  ===================================================== */

  if (step === 'code') {
    return (
      <RecoveryShell>
        <CardHeader
          icon={Mail}
          tone="green"
          title="Verify Your Email"
          description={
            <>
              We sent a 6-digit verification code to{' '}
              <span className="font-semibold text-[#1F2937]">
                {email}
              </span>
            </>
          }
        />

        <form
          onSubmit={handleVerifyCode}
          className="px-7 pb-7"
        >
          <label className="mb-3 block text-center text-sm font-semibold text-[#1F2937]">
            Verification Code
          </label>

          <div
            className="flex justify-center gap-2"
            onPaste={handleCodePaste}
          >
            {code.map((digit, index) => (
              <input
                key={index}
               ref={(element) => {
  codeInputRefs.current[index] = element;
}}
                type="text"
                inputMode="numeric"
                maxLength={1}
                value={digit}
                onChange={(event) =>
                  handleCodeChange(
                    index,
                    event.target.value
                  )
                }
                onKeyDown={(event) =>
                  handleCodeKeyDown(
                    index,
                    event
                  )
                }
                autoFocus={index === 0}
                disabled={verifying}
                className="h-12 w-10 rounded-lg border border-[#E5E7EB] bg-white text-center text-lg font-bold text-[#1F2937] outline-none transition focus:border-[#9D0A0E] focus:ring-2 focus:ring-[#9D0A0E]/20 disabled:opacity-60"
                aria-label={`Verification digit ${index + 1}`}
              />
            ))}
          </div>

          <ErrorBox>{error}</ErrorBox>

          <PrimaryButton
            type="submit"
            disabled={
              verifying ||
              code.join('').length !== 6
            }
          >
            {verifying
              ? 'Verifying...'
              : 'Verify Code'}

            {!verifying && (
              <ArrowRight size={16} />
            )}
          </PrimaryButton>

          <div className="mt-4 text-center">
            <p className="text-xs text-[#6B7280]">
              Didn't receive the code?
            </p>

            <button
              type="button"
              onClick={handleResendCode}
              disabled={resending}
              className="mt-1 text-xs font-semibold text-[#9D0A0E] hover:underline disabled:opacity-50"
            >
              {resending
                ? 'Sending...'
                : 'Resend Code'}
            </button>
          </div>

          <SecondaryButton
            onClick={() => {
              setStep('email');
              setCode([
                '',
                '',
                '',
                '',
                '',
                '',
              ]);
              setError(null);
            }}
            disabled={verifying}
          >
            <span className="flex items-center justify-center gap-1.5">
              <ArrowLeft size={14} />
              Change Email
            </span>
          </SecondaryButton>

          <ProtocolFooter />
        </form>
      </RecoveryShell>
    );
  }

  /* =====================================================
     STEP 1 — EMAIL
  ===================================================== */

  return (
    <RecoveryShell>
      <CardHeader
        icon={ShieldAlert}
        title="Forgot Password?"
        description="Enter your registered account email address to continue."
      />

      <form
        onSubmit={handleSubmit}
        className="px-7 pb-7"
      >
        <label
          htmlFor="recovery-email"
          className="mb-1.5 block text-sm font-semibold text-[#1F2937]"
        >
          Email
        </label>

        <div className="relative">
          <Mail
            size={16}
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#9CA3AF]"
          />

          <input
            id="recovery-email"
            type="email"
            value={email}
            onChange={(event) =>
              setEmail(event.target.value)
            }
            placeholder="Enter email"
            autoComplete="email"
            autoFocus
            disabled={sending}
            className="w-full rounded-lg border border-[#E5E7EB] bg-white py-2.5 pl-9 pr-3 text-sm text-[#1F2937] placeholder:text-[#9CA3AF] focus:border-[#9D0A0E] focus:outline-none focus:ring-2 focus:ring-[#9D0A0E]/20 disabled:opacity-60"
          />
        </div>

        <ErrorBox>{error}</ErrorBox>

        <PrimaryButton
          type="submit"
          disabled={sending}
        >
          {sending
            ? 'Sending Code...'
            : 'Continue'}

          {!sending && (
            <ArrowRight size={16} />
          )}
        </PrimaryButton>

        <SecondaryButton
          onClick={() =>
            navigate('/superadmin/login')
          }
          disabled={sending}
        >
          Back to Login
        </SecondaryButton>

        <ProtocolFooter />
      </form>
    </RecoveryShell>
  );
}

/* =========================================================
   /reset-password  (opened from the emailed link)
========================================================= */

const RULES = [
{ key: 'length', label: 'At least 8 characters', test: (value) => value.length >= 8, },
  { key: 'upper', label: 'Include at least one uppercase letter', test: (value) => /[A-Z]/.test(value),},
  { key: 'number', label: 'Include at least one number', test: (value) => /\d/.test(value), },
  { key: 'special', label: 'Include at least one special character', test: (value) => /[^A-Za-z0-9]/.test(value),}, ];

function PasswordField({ id, label, value, onChange, disabled, autoFocus, placeholder }) {
  const [show, setShow] = useState(false);

  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-xs font-bold text-[#1F2937]">
        {label}
        <span className="ml-0.5 text-[#9D0A0E]">*</span>
      </label>

      <div className="relative">
        <input
          id={id}
          type={show ? 'text' : 'password'}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          autoComplete="new-password"
          autoFocus={autoFocus}
          disabled={disabled}
          placeholder={placeholder}
          className="w-full rounded-lg border border-[#E5E7EB] bg-white px-3 py-2.5 pr-10 text-sm text-[#1F2937] placeholder:text-[#9CA3AF] focus:border-[#9D0A0E] focus:outline-none focus:ring-2 focus:ring-[#9D0A0E]/20 disabled:opacity-60"
        />

        <button
          type="button"
          onClick={() => setShow((previous) => !previous)}
          className="absolute right-3 top-1/2 -translate-y-1/2 rounded text-[#4B5563] transition hover:text-[#1F2937] focus:outline-none focus:ring-2 focus:ring-[#9D0A0E]/30"
          aria-label={show ? 'Hide password' : 'Show password'}
        >
          {show ? <Eye size={16} /> : <EyeOff size={16} />}
        </button>
      </div>
    </div>
  );
}
export function ResetPassword() {
  const navigate = useNavigate();

  const resetToken = sessionStorage.getItem(
    'swu_password_reset_token'
  );

  const accountEmail = sessionStorage.getItem(
    'swu_password_reset_email'
  );

  const [params] = useSearchParams();

  const preview = ['form', 'done'].includes(
    params.get('preview')
  )
    ? params.get('preview')
    : null;

  const oobCode = params.get('oobCode');

  const [checking, setChecking] = useState(!preview);
  const [linkError, setLinkError] = useState(null);

  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');

  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);

  const [completedAt, setCompletedAt] = useState(
    preview === 'done' ? new Date() : null
  );

  const results = useMemo(
    () =>
      RULES.map((rule) => ({
        ...rule,
        ok: rule.test(password),
      })),
    [password]
  );

  const allRulesMet = results.every(
    (rule) => rule.ok
  );

  async function handleSubmit(event) {
    event.preventDefault();
    setError(null);

    if (!resetToken || !accountEmail) {
      setError(
        'Your password reset session is missing or has expired. Please request a new verification code.'
      );
      return;
    }

    if (!allRulesMet) {
      setError(
        'Your password does not meet all the requirements.'
      );
      return;
    }

    if (password !== confirm) {
      setError(
        'The two passwords do not match.'
      );
      return;
    }

    // Preview never touches the backend.
    if (preview) {
      setCompletedAt(new Date());
      return;
    }

    setSaving(true);

    try {
      const response = await fetch(
        `${import.meta.env.VITE_API_URL || 'http://localhost:5000'}/api/auth/forgot-password/reset-password`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            resetToken,
            email: accountEmail,
            password,
          }),
        }
      );

      const result = await response.json();

      if (!response.ok || !result.success) {
        throw new Error(
          result.message ||
            'Unable to update your password.'
        );
      }

      sessionStorage.removeItem(
        'swu_password_reset_token'
      );

      sessionStorage.removeItem(
        'swu_password_reset_email'
      );

      setCompletedAt(new Date());
    } catch (resetError) {
      setError(
        resetError?.message ||
          'Unable to reset your password. Please try again.'
      );
    } finally {
      setSaving(false);
    }
  }

  /* =====================================================
     PASSWORD RESET COMPLETE
  ===================================================== */

  if (completedAt) {
    return (
      <RecoveryShell>
        <div className="px-7 pb-7 pt-4 text-center">
          <span
            aria-hidden="true"
            className="mx-auto block h-1 w-10 rounded-full bg-[#F0DADA]"
          />

          <div className="swu-pop mx-auto mt-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-50 ring-1 ring-emerald-200">
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-emerald-700 text-white">
              <Check
                size={16}
                strokeWidth={3}
              />
            </span>
          </div>

          <h1 className="mt-5 text-xl font-bold text-[#1F2937]">
            Password Reset Complete!
          </h1>

          <p className="mx-auto mt-2 max-w-xs text-sm leading-6 text-[#4B5563]">
            Your password has been successfully updated.
            You can now log in with your new credentials.
          </p>

          <p className="mt-4 flex items-center justify-center gap-1.5 rounded-lg border border-[#E5E7EB] bg-[#F8F9FA] px-3 py-2 text-xs text-[#4B5563]">
            <ShieldCheck
              size={13}
              className="shrink-0 text-[#9D0A0E]"
            />

            Updated on{' '}
            {completedAt.toLocaleDateString(undefined, {
              month: 'short',
              day: 'numeric',
              year: 'numeric',
            })}

            {' \u2022 '}

            {completedAt.toLocaleTimeString([], {
              hour: 'numeric',
              minute: '2-digit',
            })}
          </p>

          <PrimaryButton
            onClick={() =>
              navigate('/superadmin/login')
            }
          >
            Back to Login
            <ArrowRight size={16} />
          </PrimaryButton>
        </div>
      </RecoveryShell>
    );
  }

  /* =====================================================
     RESET SESSION CHECK
  ===================================================== */

  if (!resetToken || !accountEmail) {
    return (
      <RecoveryShell>
        <CardHeader
          icon={AlertTriangle}
          title="Reset Session Expired"
          description="Your password reset session is missing or has expired. Please request a new verification code."
        />

        <div className="px-7 pb-7">
          <PrimaryButton
            onClick={() =>
              navigate('/forgot-password')
            }
          >
            Request New Code
            <ArrowRight size={16} />
          </PrimaryButton>

          <SecondaryButton
            onClick={() =>
              navigate('/superadmin/login')
            }
          >
            Back to Login
          </SecondaryButton>
        </div>
      </RecoveryShell>
    );
  }

  /* =====================================================
     SET NEW PASSWORD
  ===================================================== */

  return (
    <RecoveryShell>
      <form
        onSubmit={handleSubmit}
        className="px-6 pb-6 pt-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#FBF1F1] text-[#9D0A0E]">
              <ShieldAlert size={18} />
            </span>

            <h1 className="text-lg font-bold text-[#1F2937]">
              Set New Password
            </h1>
          </div>

          <button
            type="button"
            onClick={() =>
              navigate('/superadmin/login')
            }
            disabled={saving}
            className="rounded text-[#9CA3AF] transition hover:text-[#1F2937] focus:outline-none focus:ring-2 focus:ring-[#9D0A0E]/30 disabled:opacity-40"
            aria-label="Close"
          >
            <X size={18} />
          </button>
        </div>

        <p className="mt-3 text-xs leading-5 text-[#4B5563]">
          Link verified! Please create a strong new
          password for your account.
        </p>

        <div className="mt-5 space-y-4">
          <PasswordField
            id="new-password"
            label="New Password"
            value={password}
            onChange={setPassword}
            disabled={saving}
            autoFocus
            placeholder="Enter new password"
          />

          <PasswordField
            id="confirm-password"
            label="Confirm New Password"
            value={confirm}
            onChange={setConfirm}
            disabled={saving}
            placeholder="Confirm new password"
          />
        </div>

        <div className="mt-4 rounded-lg border border-[#E5E7EB] bg-[#F8F9FA] px-4 py-3">
          <p className="mb-2 text-xs font-bold text-[#1F2937]">
            Password requirements:
          </p>

          <ul className="space-y-1.5">
            {results.map((rule) => (
              <li
                key={rule.key}
                className={`flex items-center gap-2 text-xs ${
                  rule.ok
                    ? 'text-[#1F2937]'
                    : 'text-[#4B5563]'
                }`}
              >
                {rule.ok ? (
                  <CheckCircle2
                    size={14}
                    className="shrink-0 text-emerald-600"
                  />
                ) : (
                  <Circle
                    size={14}
                    className="shrink-0 text-[#D1D5DB]"
                  />
                )}

                {rule.label}
              </li>
            ))}
          </ul>
        </div>

        <ErrorBox>{error}</ErrorBox>

        <PrimaryButton
          type="submit"
          disabled={
            saving ||
            !allRulesMet ||
            !confirm
          }
        >
          {saving
            ? 'Updating...'
            : 'Update Password & Login'}

          {!saving && (
            <ArrowRight size={16} />
          )}
        </PrimaryButton>
      </form>
    </RecoveryShell>
  );
}
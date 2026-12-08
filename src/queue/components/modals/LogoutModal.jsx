import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../../services/Authcontext.jsx'

function useModalBehavior(onClose) {
  useEffect(() => {
    const handleEscape = (event) => {
      if (event.key === 'Escape') onClose()
    }

    document.addEventListener('keydown', handleEscape)
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    return () => {
      document.removeEventListener('keydown', handleEscape)
      document.body.style.overflow = previousOverflow
    }
  }, [onClose])
}

export default function LogoutModal({
  onClose,
  onCancel,
  onConfirm,
  title = 'Log Out?',
  description = 'Are you sure you want to log out? You will need to sign in again to access your account.',
  cancelLabel = 'Cancel',
  confirmLabel = 'Log Out',
}) {
  const { signOut } = useAuth()
  const navigate = useNavigate()

  const handleCancel = onCancel || onClose

  useModalBehavior(handleCancel)

  async function handleLogout() {
    if (onConfirm) {
      await onConfirm()
      return
    }

    await signOut()
    navigate('/superadmin/login', { replace: true })
  }

  return (
    <div
      className="swu-enter-fade fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/45 px-4"
      onClick={handleCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="logout-title"
        aria-describedby="logout-description"
        onClick={(event) => event.stopPropagation()}
        className="swu-pop w-full max-w-[520px] rounded-2xl bg-white px-10 py-9 text-center shadow-[0_24px_60px_rgba(15,23,42,0.25)]"
      >
        <h2
          id="logout-title"
          className="text-[28px] font-bold leading-tight text-[#1F2937]"
        >
          {title}
        </h2>

        <p
          id="logout-description"
          className="mx-auto mt-4 max-w-[400px] text-[15px] leading-relaxed text-[#6B7280]"
        >
          {description}
        </p>

        <div className="mt-8 flex gap-4">
          <button
            type="button"
            onClick={handleCancel}
            className="h-12 flex-1 rounded-lg border border-[#E5E7EB] bg-white text-[17px] font-semibold text-[#1F2937] transition-colors hover:bg-[#F8F9FA] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#9D0A0E]/20"
          >
            {cancelLabel}
          </button>

          <button
            type="button"
            onClick={handleLogout}
            autoFocus
            className="h-12 flex-1 rounded-lg bg-[#9D0A0E] text-[17px] font-semibold text-white transition-colors hover:bg-[#7D080B] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#9D0A0E]/30"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
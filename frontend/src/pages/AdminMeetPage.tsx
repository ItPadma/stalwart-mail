import { Check, RotateCcw, Sliders, Upload, Video } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useAuth } from 'react-oidc-context'
import { Navigate } from 'react-router'
import { adminApi, publicApi, type MeetBranding, type MeetLimits, type MeetResolution, type WatermarkPosition } from '../api/admin'
import AppLayout from '../components/AppLayout'
import Switch from '../components/Switch'
import { API_BASE, BRAND } from '../config'
import { useNotice } from '../hooks/useNotice'
import { useRoles } from '../hooks/useRoles'

const POSITIONS: { id: WatermarkPosition; label: string; previewClass: string }[] = [
  { id: 'top-left', label: 'Top left', previewClass: 'top-3 left-3' },
  { id: 'top-right', label: 'Top right', previewClass: 'top-3 right-3' },
  { id: 'bottom-left', label: 'Bottom left', previewClass: 'bottom-3 left-3' },
  { id: 'bottom-right', label: 'Bottom right', previewClass: 'bottom-3 right-3' },
]

const RESOLUTIONS: { value: MeetResolution; label: string; note: string }[] = [
  { value: 360, label: '360p', note: 'Lowest bandwidth' },
  { value: 480, label: '480p', note: 'Balanced' },
  { value: 720, label: '720p (Recommended)', note: 'Crisp HD' },
  { value: 1080, label: '1080p', note: 'High bandwidth' },
]

const DEFAULT_LIMITS: MeetLimits = {
  limitVideoStreams: true,
  channelLastN: 9,
  autoMuteAudio: true,
  startAudioMuted: 10,
  autoMuteVideo: true,
  startVideoMuted: 10,
  resolution: 720,
  enableSimulcast: true,
  enablePrejoin: true,
  requireApproval: true,
  requirePasscode: true,
  retryDelaySec: 3,
  reconnectTimeoutSec: 60,
}

// Admin › Meet settings (Super Admin only): configure Jitsi watermark + large-meeting performance limits live.
export default function AdminMeetPage() {
  const auth = useAuth()
  const roles = useRoles()
  const { notify, fail } = useNotice()
  const isSuperAdmin = roles.includes('mail-super-admin')
  const fileRef = useRef<HTMLInputElement>(null)

  const [doc, setDoc] = useState<MeetBranding | null>(null)
  const [enabled, setEnabled] = useState(false)
  const [opacity, setOpacity] = useState(0.35)
  const [position, setPosition] = useState<WatermarkPosition>('top-left')
  const [sizePx, setSizePx] = useState(64)
  const [limits, setLimits] = useState<MeetLimits>(DEFAULT_LIMITS)
  const [imgVersion, setImgVersion] = useState(0)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)

  useEffect(() => {
    publicApi
      .meetBranding()
      .then((d) => {
        setDoc(d)
        setEnabled(d.enabled)
        setOpacity(d.opacity)
        setPosition(d.position)
        setSizePx(d.sizePx)
        setLimits({ ...DEFAULT_LIMITS, ...(d.limits ?? {}) })
      })
      .catch(fail)
      .finally(() => setLoading(false))
  }, [fail])

  if (!isSuperAdmin) return <Navigate to="/mail/inbox" replace />

  const dirty =
    !!doc &&
    (enabled !== doc.enabled ||
      Math.abs(opacity - doc.opacity) > 0.001 ||
      position !== doc.position ||
      sizePx !== doc.sizePx ||
      JSON.stringify(limits) !== JSON.stringify(doc.limits ?? DEFAULT_LIMITS))

  const imageSrc = doc?.hasCustomImage ? `${API_BASE}/admin-api/public/meet-watermark?v=${imgVersion}` : BRAND.logo
  const posClass = POSITIONS.find((p) => p.id === position)?.previewClass ?? 'top-3 left-3'

  const setLimit = <K extends keyof MeetLimits>(key: K, value: MeetLimits[K]) => setLimits((prev) => ({ ...prev, [key]: value }))

  async function save(e: FormEvent) {
    e.preventDefault()
    if (!auth.user?.access_token) return
    setSaving(true)
    try {
      const updated = await adminApi.saveMeetBranding(auth.user.access_token, { enabled, opacity, position, sizePx, limits })
      setDoc(updated)
      notify('Saved')
    } catch (err) {
      fail(err)
    } finally {
      setSaving(false)
    }
  }

  async function onPickFile(file: File | undefined) {
    if (!file || !auth.user?.access_token) return
    if (file.size > 512 * 1024) {
      fail('Image must be 512 KB or smaller (PNG, JPEG, or WebP).')
      return
    }
    setUploading(true)
    try {
      const updated = await adminApi.uploadMeetWatermark(auth.user.access_token, file)
      setDoc(updated)
      setImgVersion((v) => v + 1)
      notify('Custom watermark image uploaded')
    } catch (err) {
      fail(err)
    } finally {
      setUploading(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  async function revertImage() {
    if (!auth.user?.access_token) return
    setUploading(true)
    try {
      const updated = await adminApi.deleteMeetWatermark(auth.user.access_token)
      setDoc(updated)
      setImgVersion((v) => v + 1)
      notify('Reverted to default app logo')
    } catch (err) {
      fail(err)
    } finally {
      setUploading(false)
    }
  }

  return (
    <AppLayout>
      <div className="min-w-0 flex-1 overflow-y-auto bg-gray-50 p-4 md:p-6">
        <div className="mx-auto max-w-3xl space-y-5">
          <div>
            <h1 className="flex items-center gap-2 text-2xl font-semibold text-gray-900">
              <Video size={24} className="text-brand-800" /> Meet settings
            </h1>
            <p className="mt-1 text-sm text-gray-500">
              Configure Jitsi video call branding and large-meeting performance limits (tuned for up to 80 participants). Changes apply live without restarting the server.
            </p>
          </div>

          {loading ? (
            <div className="space-y-3 rounded-2xl bg-white p-6 shadow-sm ring-1 ring-black/5">
              <div className="h-10 w-1/2 animate-pulse rounded-xl bg-gray-100" />
              <div className="h-48 w-full animate-pulse rounded-xl bg-gray-100" />
            </div>
          ) : (
            <form onSubmit={save} className="space-y-5">
              {/* Card 1: Large-Meeting Limits & Controls */}
              <div className="space-y-5 rounded-2xl bg-white p-5 shadow-sm ring-1 ring-black/5 sm:p-6">
                <div className="flex items-center gap-2 border-b border-gray-100 pb-3">
                  <Sliders size={18} className="text-brand-800" />
                  <h2 className="text-base font-semibold text-gray-900">Meeting limits &amp; performance</h2>
                </div>

                {/* Limit simultaneous video streams */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-gray-900">Limit simultaneous cameras shown (Recommended)</div>
                      <p className="text-xs text-gray-500">
                        Only streams video for the most recent active speakers (saves ~80% bandwidth in 50–80 person calls).
                      </p>
                    </div>
                    <Switch checked={limits.limitVideoStreams} onChange={(v) => setLimit('limitVideoStreams', v)} label="Limit simultaneous cameras shown" />
                  </div>
                  {limits.limitVideoStreams && (
                    <label className="flex items-center gap-3 rounded-xl bg-gray-50 px-3.5 py-2.5 text-sm text-gray-700">
                      <span className="flex-1">Max cameras streamed per viewer (2–25):</span>
                      <input
                        type="number"
                        min={2}
                        max={25}
                        value={limits.channelLastN}
                        onChange={(e) => setLimit('channelLastN', Math.max(2, Math.min(25, Number(e.target.value) || 9)))}
                        className="w-20 rounded-lg bg-white px-2.5 py-1.5 text-center font-semibold ring-1 ring-gray-200 focus:outline-none focus:ring-2 focus:ring-brand-200"
                      />
                    </label>
                  )}
                </div>

                {/* Auto-mute audio */}
                <div className="space-y-3 border-t border-gray-100 pt-4">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-gray-900">Auto-mute microphones in larger meetings (Recommended)</div>
                      <p className="text-xs text-gray-500">
                        New joiners enter muted once the room reaches this size (they can still unmute to speak).
                      </p>
                    </div>
                    <Switch checked={limits.autoMuteAudio} onChange={(v) => setLimit('autoMuteAudio', v)} label="Auto-mute microphones" />
                  </div>
                  {limits.autoMuteAudio && (
                    <label className="flex items-center gap-3 rounded-xl bg-gray-50 px-3.5 py-2.5 text-sm text-gray-700">
                      <span className="flex-1">Start muting mics from participant # (1–80):</span>
                      <input
                        type="number"
                        min={1}
                        max={80}
                        value={limits.startAudioMuted}
                        onChange={(e) => setLimit('startAudioMuted', Math.max(1, Math.min(80, Number(e.target.value) || 10)))}
                        className="w-20 rounded-lg bg-white px-2.5 py-1.5 text-center font-semibold ring-1 ring-gray-200 focus:outline-none focus:ring-2 focus:ring-brand-200"
                      />
                    </label>
                  )}
                </div>

                {/* Auto-disable camera */}
                <div className="space-y-3 border-t border-gray-100 pt-4">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-gray-900">Auto-turn off cameras in larger meetings (Recommended)</div>
                      <p className="text-xs text-gray-500">
                        New joiners enter with camera off once the room reaches this size (they can still turn it on).
                      </p>
                    </div>
                    <Switch checked={limits.autoMuteVideo} onChange={(v) => setLimit('autoMuteVideo', v)} label="Auto-turn off cameras" />
                  </div>
                  {limits.autoMuteVideo && (
                    <label className="flex items-center gap-3 rounded-xl bg-gray-50 px-3.5 py-2.5 text-sm text-gray-700">
                      <span className="flex-1">Start turning off cameras from participant # (1–80):</span>
                      <input
                        type="number"
                        min={1}
                        max={80}
                        value={limits.startVideoMuted}
                        onChange={(e) => setLimit('startVideoMuted', Math.max(1, Math.min(80, Number(e.target.value) || 10)))}
                        className="w-20 rounded-lg bg-white px-2.5 py-1.5 text-center font-semibold ring-1 ring-gray-200 focus:outline-none focus:ring-2 focus:ring-brand-200"
                      />
                    </label>
                  )}
                </div>

                {/* Resolution */}
                <div className="space-y-2 border-t border-gray-100 pt-4">
                  <span className="block font-medium text-gray-900">Max video resolution</span>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {RESOLUTIONS.map((r) => (
                      <button
                        key={r.value}
                        type="button"
                        onClick={() => setLimit('resolution', r.value)}
                        className={`rounded-xl border px-3 py-2 text-left transition-colors ${
                          limits.resolution === r.value
                            ? 'border-brand-700 bg-brand-50 text-brand-900'
                            : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
                        }`}
                      >
                        <div className="text-sm font-semibold">{r.value}p</div>
                        <div className="text-[11px] text-gray-500">{r.note}</div>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Simulcast & Pre-join switches */}
                <div className="space-y-4 border-t border-gray-100 pt-4">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-gray-900">Adaptive video quality / Simulcast (Recommended)</div>
                      <p className="text-xs text-gray-500">Sends low-res thumbnails for small tiles and HD only for the active speaker.</p>
                    </div>
                    <Switch checked={limits.enableSimulcast} onChange={(v) => setLimit('enableSimulcast', v)} label="Adaptive video quality" />
                  </div>
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-gray-900">Pre-join camera &amp; mic check screen (Recommended)</div>
                      <p className="text-xs text-gray-500">Lets participants check their camera and mic before entering the room.</p>
                    </div>
                    <Switch checked={limits.enablePrejoin} onChange={(v) => setLimit('enablePrejoin', v)} label="Pre-join screen" />
                  </div>
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-gray-900">Require host approval / Waiting Room (Recommended)</div>
                      <p className="text-xs text-gray-500">Notifies the host to Accept or Reject guests before they can enter the meeting.</p>
                    </div>
                    <Switch checked={limits.requireApproval} onChange={(v) => setLimit('requireApproval', v)} label="Require host approval" />
                  </div>
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-gray-900">Require meeting passcode (Recommended)</div>
                      <p className="text-xs text-gray-500">
                        Generates a random 6-digit passcode for every room. External guests must enter the passcode before entering the Waiting Room.
                      </p>
                    </div>
                    <Switch checked={limits.requirePasscode} onChange={(v) => setLimit('requirePasscode', v)} label="Require meeting passcode" />
                  </div>
                </div>

                {/* Reconnection */}
                <div className="space-y-3 border-t border-gray-100 pt-4">
                  <div>
                    <div className="font-medium text-gray-900">Reconnection</div>
                    <p className="text-xs text-gray-500">
                      Controls how fast disconnected participants retry and how long their seat and moderator role are held before removal.
                    </p>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="flex items-center gap-3 rounded-xl bg-gray-50 px-3.5 py-2.5 text-sm text-gray-700">
                      <span className="flex-1">Retry interval (3–30s):</span>
                      <input
                        type="number"
                        min={3}
                        max={30}
                        value={limits.retryDelaySec}
                        onChange={(e) => setLimit('retryDelaySec', Math.max(3, Math.min(30, Number(e.target.value) || 3)))}
                        className="w-20 rounded-lg bg-white px-2.5 py-1.5 text-center font-semibold ring-1 ring-gray-200 focus:outline-none focus:ring-2 focus:ring-brand-200"
                      />
                    </label>
                    <label className="flex items-center gap-3 rounded-xl bg-gray-50 px-3.5 py-2.5 text-sm text-gray-700">
                      <span className="flex-1">Reconnect timeout (15–300s):</span>
                      <input
                        type="number"
                        min={15}
                        max={300}
                        value={limits.reconnectTimeoutSec}
                        onChange={(e) => setLimit('reconnectTimeoutSec', Math.max(15, Math.min(300, Number(e.target.value) || 60)))}
                        className="w-20 rounded-lg bg-white px-2.5 py-1.5 text-center font-semibold ring-1 ring-gray-200 focus:outline-none focus:ring-2 focus:ring-brand-200"
                      />
                    </label>
                  </div>
                </div>
              </div>

              {/* Card 2: Branding & In-Call Watermark */}
              <div className="space-y-6 rounded-2xl bg-white p-5 shadow-sm ring-1 ring-black/5 sm:p-6">
                <div className="flex items-center justify-between gap-4 border-b border-gray-100 pb-4">
                  <div>
                    <div className="font-medium text-gray-900">Show watermark during video calls</div>
                    <p className="text-xs text-gray-500">
                      Off = clean Google Meet–style screen (logo stays on tab &amp; pre-join). On = corner watermark during calls.
                    </p>
                  </div>
                  <Switch checked={enabled} onChange={setEnabled} label="Show watermark during video calls" />
                </div>

                <div>
                  <span className="mb-2 block text-xs font-medium text-gray-500">Live call screen preview</span>
                  <div className="relative aspect-video w-full overflow-hidden rounded-2xl bg-slate-900 text-slate-400 shadow-inner">
                    <div className="flex h-full items-center justify-center text-sm">
                      Video call area
                    </div>
                    {enabled && (
                      <img
                        src={imageSrc}
                        alt="Watermark preview"
                        style={{ opacity, width: `${sizePx}px` }}
                        className={`pointer-events-none absolute h-auto select-none object-contain ${posClass}`}
                      />
                    )}
                  </div>
                </div>

                <fieldset disabled={!enabled} className={`space-y-6 transition-opacity ${enabled ? '' : 'pointer-events-none opacity-50'}`}>
                <div className="space-y-2">
                  <span className="block text-xs font-medium text-gray-500">Watermark image</span>
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-gray-200 bg-gray-50 p-1.5">
                      <img src={imageSrc} alt="" className="max-h-full max-w-full object-contain" />
                    </div>
                    <input
                      ref={fileRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      onChange={(e) => void onPickFile(e.target.files?.[0])}
                    />
                    <button
                      type="button"
                      disabled={!enabled || uploading}
                      onClick={() => fileRef.current?.click()}
                      className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                    >
                      <Upload size={15} /> {uploading ? 'Uploading…' : 'Upload custom image'}
                    </button>
                    {doc?.hasCustomImage && (
                      <button
                        type="button"
                        disabled={!enabled || uploading}
                        onClick={() => void revertImage()}
                        className="inline-flex items-center gap-1.5 rounded-full px-3 py-2 text-sm text-gray-600 hover:bg-gray-100 disabled:opacity-50"
                      >
                        <RotateCcw size={15} /> Use default logo
                      </button>
                    )}
                  </div>
                  <p className="text-xs text-gray-400">PNG (transparent background recommended), JPEG, or WebP — max 512 KB.</p>
                </div>

                <div className="space-y-2">
                  <span className="block text-xs font-medium text-gray-500">Corner position</span>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {POSITIONS.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        disabled={!enabled}
                        onClick={() => setPosition(p.id)}
                        className={`rounded-xl border px-3 py-2 text-sm font-medium transition-colors ${
                          position === p.id
                            ? 'border-brand-700 bg-brand-50 text-brand-900'
                            : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="block">
                    <div className="mb-1.5 flex items-center justify-between text-xs font-medium text-gray-500">
                      <span>Transparency (opacity)</span>
                      <span className="font-semibold text-gray-800">{Math.round(opacity * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      min={10}
                      max={100}
                      step={5}
                      disabled={!enabled}
                      value={Math.round(opacity * 100)}
                      onChange={(e) => setOpacity(Number(e.target.value) / 100)}
                      className="w-full accent-brand-800"
                    />
                  </label>
                  <label className="block">
                    <div className="mb-1.5 flex items-center justify-between text-xs font-medium text-gray-500">
                      <span>Logo size</span>
                      <span className="font-semibold text-gray-800">{sizePx} px</span>
                    </div>
                    <input
                      type="range"
                      min={32}
                      max={200}
                      step={4}
                      disabled={!enabled}
                      value={sizePx}
                      onChange={(e) => setSizePx(Number(e.target.value))}
                      className="w-full accent-brand-800"
                    />
                  </label>
                </div>
                </fieldset>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-100 pt-4">
                  <span className="text-xs text-gray-400">
                    {doc?.updatedAt
                      ? `Last saved ${new Date(doc.updatedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`
                      : 'Default settings (recommended for up to 80 participants)'}
                  </span>
                  <button
                    type="submit"
                    disabled={saving || !dirty}
                    className="inline-flex items-center gap-1.5 rounded-full bg-brand-800 px-5 py-2 text-sm font-medium text-white shadow-sm hover:bg-brand-900 disabled:opacity-50"
                  >
                    <Check size={16} /> {saving ? 'Saving…' : 'Save'}
                  </button>
                </div>
              </div>
            </form>
          )}
        </div>
      </div>
    </AppLayout>
  )
}

import { WifiOff } from 'lucide-react'
import { useOnline } from '../hooks/useOnline'
import { usePresence } from '../hooks/usePresence'

// Slides in under the header while the device is offline
export default function OfflineBar() {
  const online = useOnline()
  const { mounted, visible } = usePresence(!online, 250)
  if (!mounted) return null
  return (
    <div
      role="status"
      className={`grid transition-all duration-250 ease-out ${visible ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}
    >
      <div className="overflow-hidden">
        <div className="flex items-center justify-center gap-2 bg-gray-800 px-4 py-2 text-center text-white">
          <WifiOff size={16} className="shrink-0" />
          You're offline. Emails already loaded can still be read; everything updates again when you're back online.
        </div>
      </div>
    </div>
  )
}

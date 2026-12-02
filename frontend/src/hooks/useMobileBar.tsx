import { createContext, useContext } from 'react'

// Lets an opened email put its actions into the phone's top bar (like Gmail).
// AppLayout provides the place (target); MessageToolbar fills it while mounted.
export type MobileBar = { target: HTMLElement | null; setActive: (active: boolean) => void }

export const MobileBarContext = createContext<MobileBar>({ target: null, setActive: () => {} })

export const useMobileBar = () => useContext(MobileBarContext)

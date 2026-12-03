import { createContext, useContext, type ReactNode } from 'react'

// Which mailbox the screen is showing: the person's own (null) or a shared one like sales@ (its account id).
// Screens inside a shared mailbox are wrapped in <AccountProvider accountId="…">, so every list, email,
// reply and draft automatically uses that account. Links use `base`: /mail or /shared/<id>.
const AccountContext = createContext<string | null>(null)

export function AccountProvider({ accountId, children }: { accountId: string | null; children: ReactNode }) {
  return <AccountContext.Provider value={accountId}>{children}</AccountContext.Provider>
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAccountId() {
  return useContext(AccountContext)
}

// eslint-disable-next-line react-refresh/only-export-components
export const basePath = (accountId: string | null) => (accountId ? `/shared/${accountId}` : '/mail')

// "sales@company.test" -> "Sales"
// eslint-disable-next-line react-refresh/only-export-components
export const sharedLabel = (address: string) => {
  const local = address.split('@')[0].replace(/[._-]+/g, ' ')
  return local.charAt(0).toUpperCase() + local.slice(1)
}

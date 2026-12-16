import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  // Placeholder ID & name — safe to change anytime before publishing/distributing to staff
  appId: 'com.company.officemail',
  appName: 'Office Mail',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
    // Keep Keycloak sign-in inside the app WebView instead of launching the external browser
    // (update domain when building for production)
    allowNavigation: ['auth.company.test', 'mail.company.test'],
  },
  plugins: {
    StatusBar: {
      overlaysWebView: false,
      backgroundColor: '#1e40af',
      style: 'DARK',
    },
  },
}

export default config

import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.tchuekam.magida',
  appName: 'MAGIDA',
  webDir: 'dist',
  android: {
    // A shop server is very often a box on the shop's own wifi with no domain
    // and no certificate — `http://192.168.1.50:4000`. Without this the WebView
    // silently refuses those requests and the till looks permanently offline.
    // The app itself still runs on a secure origin, so WebCrypto (offline
    // sign-in) is unaffected. Prefer HTTPS wherever there is a domain to put it on.
    allowMixedContent: true,
  },
  server: {
    // Serve the bundled app over https://localhost so it is a secure context:
    // WebCrypto, service workers and IndexedDB all require one.
    androidScheme: 'https',
    cleartext: true,
  },
};

export default config;

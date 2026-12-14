import type { Metadata, Viewport } from "next";
import "./globals.css";
import "./fonts.css";
import "./platform.css";
import "./public-site.css";
import "./theme.css";
import "./appearance.css";
import "./class-pages.css";
import "./desktop-nav.css";
import "./page-layout.css";
import "./children.css";
import "./inventory.css";
import "./records-vault.css";
import "./teaching-commitment.css";
import "./messages-desktop.css";
import { PLATFORM_SCRIPT } from "../lib/platform";
import { THEME_COLORS, THEME_SCRIPT } from "../lib/theme";
import { COOP_SCRIPT } from "../lib/coop-theme";
import { SIDENAV_SCRIPT } from "../lib/desktop-nav";
import ThemeSync from "./theme-sync";
import PlatformSync from "./platform-sync";
import CoopThemeSync from "./coop-theme-sync";
import ErrorReporter from "./error-reporter";
import SwipeBack from "./swipe-back";
import Toaster from "./toaster";
import GlobalErrorBoundary from "./global-error-boundary";
import NativePushRouter from "./native-push-router";

export const viewport: Viewport = {
  // One tag per scheme, so the browser's bar follows the device when the choice is System. THEME_SCRIPT rewrites
  // both when the person has chosen Light or Dark (lib/theme.ts). The installed app's manifest cannot change
  // with the theme, so its splash and icon stay navy, which suits both.
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: THEME_COLORS.light },
    { media: "(prefers-color-scheme: dark)", color: THEME_COLORS.dark },
  ],
  colorScheme: "light dark",
  // Lets the portal run edge to edge on notched phones once installed.
  viewportFit: "cover",
};

export const metadata: Metadata = {
  // Without this, a relative image URL in openGraph/twitter below resolves
  // against Next's dev-time fallback (http://localhost:3000) instead of the
  // real site -- which is exactly why the live Open Graph/Twitter card image
  // was pointing at localhost.
  metadataBase: new URL("https://family.veritasvillage.org"),
  title: "Veritas Village | Central Texas Homeschool Co-op",
  description: "A shared place for Central Texas homeschool families to learn with intention and grow in community.",
  // Served by the Worker with the co-op's name (worker/manifest.ts); public/manifest.webmanifest is its template.
  manifest: "/app.webmanifest",
  // "black-translucent" makes the installed iPhone app's status bar fully
  // transparent, so the page draws under it. With "default", iOS paints its own
  // frosted-glass strip there, which showed as a haze above the header. The
  // page supplies a solid navy strip instead (see platform.css).
  appleWebApp: { capable: true, title: "Veritas Village", statusBarStyle: "black-translucent" },
  // vinext writes only the newer "mobile-web-app-capable" tag for appleWebApp.capable. Older iOS versions read only
  // the Apple name, and without it a home-screen icon opens as a browser page if the manifest cannot be fetched
  // (no data-app, so no bottom bar; issue #111).
  other: { "apple-mobile-web-app-capable": "yes" },
  icons: {
    icon: [
      { url: "/brand/favicon-32.png", sizes: "32x32", type: "image/png" },
      { url: "/brand/favicon-96.png", sizes: "96x96", type: "image/png" },
    ],
    apple: { url: "/brand/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
  },
  openGraph: {
    title: "Veritas Village",
    description: "Learning in truth. Growing in community.",
    images: [{ url: "/brand/og-card.png", width: 1200, height: 630, alt: "Veritas Village" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Veritas Village",
    description: "Learning in truth. Growing in community.",
    images: ["/brand/og-card.png"],
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en" suppressHydrationWarning>
    <head>
      {/* Marks the page as iOS/Android and app/installed/browser before it paints, so platform styling never flashes in. */}
      <script dangerouslySetInnerHTML={{ __html: PLATFORM_SCRIPT }} />
      {/* Light, Dark or System, decided from the device's saved choice and setting before the first paint, so there is no flash of the wrong theme. */}
      <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      {/* The co-op's accent, heading font and logos, from the copy kept on this device (lib/coop-theme.ts), also before the first paint. */}
      <script dangerouslySetInnerHTML={{ __html: COOP_SCRIPT }} />
      {/* A desktop sidebar that was tucked away stays tucked away from the first paint (lib/desktop-nav.ts). */}
      <script dangerouslySetInnerHTML={{ __html: SIDENAV_SCRIPT }} />
      {/* Playfair Display carries the high-contrast display serif the brand
          guide specifies for headings. Inter is the body face; the CSS stack
          falls through to the platform UI sans, which the guide allows. Both
          are hosted here (see the @font-face rules at the top of globals.css),
          and the two Latin files are fetched early because every page uses them. */}
      <link rel="preload" href="/fonts/inter-latin-wght-normal.woff2" as="font" type="font/woff2" crossOrigin="" />
      <link rel="preload" href="/fonts/playfair-display-latin-wght-normal.woff2" as="font" type="font/woff2" crossOrigin="" />
    </head>
    <body>
      <ErrorReporter />
      <Toaster />
      <PlatformSync />
      <ThemeSync />
      <CoopThemeSync />
      <SwipeBack />
      <NativePushRouter />
      <GlobalErrorBoundary>{children}</GlobalErrorBoundary>
    </body>
  </html>;
}

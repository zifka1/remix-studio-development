import type { Metadata } from "next";
import "@fontsource-variable/inter";
import "./globals.css";
import Script from "next/script";
export const metadata: Metadata = {
  title: "Remix Studio — Audio Workstation",
  description: "A private, single-track browser audio editor.",
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <Script src="/stretch.js" strategy="beforeInteractive" />
      </body>
    </html>
  );
}

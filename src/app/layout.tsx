import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Sorare Lineup Builder",
  description: "Suggerisce le formazioni migliori dalla tua galleria Sorare",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="it">
      <body>{children}</body>
    </html>
  );
}

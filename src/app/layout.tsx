import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Gimme5",
  description: "Gimme5: le formazioni Hot Streak migliori dalla tua galleria Sorare",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="it">
      <body>{children}</body>
    </html>
  );
}

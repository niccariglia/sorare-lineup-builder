import type { Metadata } from "next";
import "@fontsource/inter/400.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import "@fontsource/inter/800.css";
import "@fontsource/inter/900.css";
import "./globals.css";
import { Splash } from "./Splash";

export const metadata: Metadata = {
  title: "Gimme5",
  description: "Gimme5: le formazioni Hot Streak migliori dalla tua galleria Sorare",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="it">
      <head>
        <meta name="theme-color" content="#102C70" />
      </head>
      <body>
        <Splash />
        {children}
      </body>
    </html>
  );
}

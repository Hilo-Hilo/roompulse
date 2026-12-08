import type { Metadata } from "next";
import "./globals.css";

const materialSymbolsUrl = "/fonts/material-symbols-outlined.woff2";

export const metadata: Metadata = {
  title: "RoomPulse - Room AI facilitator",
  description:
    "A room-visible AI meeting facilitator with live transcript, heartbeat reviews, agenda drift, and participation nudges."
};

export default function RootLayout({
  children
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <link
          rel="preload"
          href={materialSymbolsUrl}
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
        <style>{`
          @font-face {
            font-family: "Material Symbols Outlined";
            src: url("${materialSymbolsUrl}") format("woff2");
            font-style: normal;
            font-weight: 400 500;
            font-display: block;
          }
        `}</style>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link
          href="https://fonts.googleapis.com/css2?family=Google+Sans:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>{children}</body>
    </html>
  );
}

import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Toby Yotpo Rewards API",
  description: "Server-side Yotpo rewards API for BigCommerce.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}

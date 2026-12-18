import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Rewards Connector · Merchant Setup",
  description: "Study project for a multi-store BigCommerce, Yotpo, and Rebillia connector.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}

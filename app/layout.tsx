import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Rewards Connector · Loyalty & Store Credit",
  description: "Multi-store BigCommerce, Yotpo Loyalty, and Rebillia Store Credit connector.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}

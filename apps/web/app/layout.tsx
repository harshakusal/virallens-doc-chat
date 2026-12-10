import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'DocuChat: ask your documents',
  description: 'Upload your documents and get answers with exact citations.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}

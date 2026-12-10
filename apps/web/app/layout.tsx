import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Marginalia — chat with your documents',
  description:
    'Ask questions about your own PDFs and get answers that show the exact sentence they came from.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}

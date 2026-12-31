import type { Metadata } from 'next';
import { Poppins } from 'next/font/google';
import './globals.css';
import { ShellProvider } from '@/components/shell-provider';

const poppins = Poppins({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-poppins',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'Bengaluru K-12 Trust — ERP & HRMS',
  description: 'Multi-campus Indian K-12 School ERP & Education-Native HRMS (Slice 1: Admissions & Student 360)',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={poppins.variable}>
      <body className="font-sans antialiased bg-canvas text-on-surface selection:bg-primary-container selection:text-on-primary-container">
        <ShellProvider>{children}</ShellProvider>
      </body>
    </html>
  );
}

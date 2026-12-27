import './globals.css';
import type { ReactNode } from 'react';

export const metadata = { title: 'Twiggy Genie', description: 'Order food by chatting' };

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}

import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import '@fontsource/playfair-display/600.css';
import '@fontsource/playfair-display/700.css';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { DemoLayout } from '../components/DemoLayout';
import { DemoModeProvider } from '../components/DemoModeProvider';
import { SessionProvider } from '../components/SessionProvider';
import { TopBar } from '../components/TopBar';
import './globals.css';

export const metadata: Metadata = {
  title: 'Eventos | Ticketera.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="es">
      <body>
        <SessionProvider>
          <DemoModeProvider>
            <TopBar />
            <DemoLayout>{children}</DemoLayout>
          </DemoModeProvider>
        </SessionProvider>
      </body>
    </html>
  );
}

import '@gravity-ui/uikit/styles/fonts.css';
import '@gravity-ui/uikit/styles/styles.css';
import './globals.css';
import type { ReactNode } from 'react';
import { GravityCanvasProvider } from '../components/GravityCanvasProvider';

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <GravityCanvasProvider>{children}</GravityCanvasProvider>
      </body>
    </html>
  );
}

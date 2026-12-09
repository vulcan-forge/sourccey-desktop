import Provider from '@/app/provider';
import { MainLayout } from '@/components/Layouts/Main/MainLayout';
import type { Metadata } from 'next';
import Script from 'next/script';
import './globals.css';

export const metadata: Metadata = {
    title: 'Sourccey Vulcan',
    description: 'Vulcan Studio is the #1 hub of robotics control. Command and control your fleet of Sourccey robots.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
    return (
        <html lang="en">
            <body>
                {process.env.NODE_ENV === 'development' && (
                    <Script src="/dev-browser-compat.js" strategy="beforeInteractive" />
                )}
                <Provider>
                    <MainLayout>{children}</MainLayout>
                </Provider>
            </body>
        </html>
    );
}

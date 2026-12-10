import type { ReactNode } from 'react';
import { Plus } from 'lucide-react';

export function ConnectionLayout({ label, icon, children }: { label: string; icon: ReactNode; children: ReactNode }) {
    return (
        <div className="connection-layout">
            <nav className="connection-types" aria-label="Connection type">
                <button type="button" aria-pressed="true">
                    {icon}
                    <span>{label}</span>
                </button>
                <button type="button" disabled>
                    <Plus size={16} />
                    <span>More options</span>
                    <small>Soon</small>
                </button>
            </nav>
            <div className="connection-detail">{children}</div>
        </div>
    );
}

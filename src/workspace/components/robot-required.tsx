'use client';
import { Bot, BrainCircuit, Plug } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { ConnectionLayout } from './connection-layout';
import { BackButton } from './back-button';
export function RobotRequired({
    onClose,
    onDiscover,
    onLLMs,
    onMCP,
}: {
    onClose: () => void;
    onDiscover: () => void;
    onLLMs: () => void;
    onMCP: () => void;
}) {
    const dialog = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        dialog.current?.showModal();
    }, []);
    return (
        <dialog
            ref={dialog}
            id="robot-panel"
            className="ai-dialog robot-required-dialog"
            aria-labelledby="robot-required-title"
            onCancel={onClose}
        >
            <div className="ai-dialog-heading panel-heading">
                <BackButton label="Close robotics" onClick={onClose} />
                <div>
                    <Bot size={20} />
                    <h2 id="robot-required-title">Robots</h2>
                </div>
            </div>
            <div className="robot-required-content">
                <ConnectionLayout label="Local robots" icon={<Bot size={16} />}>
                    <p className="connection-caption">Robots on your network</p>
                    <button className="discover-button" onClick={onDiscover}>
                        Discover robots
                    </button>
                    <div className="robot-required-help">
                        <BrainCircuit size={18} />
                        <p>
                            Ask an LLM: <q>Help me connect a robot using the Sourccey Desktop MCP server.</q>
                        </p>
                    </div>
                    <div className="robot-required-actions">
                        <button onClick={onLLMs}>
                            <BrainCircuit size={15} />
                            Connect an LLM
                        </button>
                        <button onClick={onMCP}>
                            <Plug size={15} />
                            MCP settings
                        </button>
                    </div>
                </ConnectionLayout>
            </div>
        </dialog>
    );
}

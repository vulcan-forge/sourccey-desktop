'use client';
import { Bot, BrainCircuit, Settings2, SquarePen, Plus } from 'lucide-react';
export function SimpleNavigation({
    robots,
    selected,
    onSelect,
    onNewChat,
    onLLMs,
    onRobots,
    onSettings,
}: {
    robots: { id: string; name: string }[];
    selected: string | null;
    onSelect: (id: string) => void;
    onNewChat: () => void;
    onLLMs: () => void;
    onRobots: () => void;
    onSettings: () => void;
}) {
    return (
        <div className="simple-navigation">
            <nav aria-label="Workspace sections">
                {robots.length > 0 && (
                    <>
                        <button onClick={onNewChat}>
                            <SquarePen size={17} />
                            New chat
                        </button>
                        <h2>Connected robots</h2>
                        {robots.map((robot) => (
                            <button
                                key={robot.id}
                                className="connected-row"
                                aria-current={robot.id === selected ? 'true' : undefined}
                                title={robot.name}
                                onClick={() => onSelect(robot.id)}
                            >
                                <Bot size={18} />
                                <span>{robot.name}</span>
                                <i />
                            </button>
                        ))}
                    </>
                )}
                <button onClick={onRobots}>
                    <Plus size={18} />
                    <span>Connect a robot</span>
                </button>
                <button onClick={onLLMs}>
                    <BrainCircuit size={18} />
                    <span>Agents</span>
                </button>
            </nav>
            <div className="simple-navigation-bottom">
                <button onClick={onSettings}>
                    <Settings2 size={19} />
                    <span>Settings</span>
                </button>
            </div>
        </div>
    );
}

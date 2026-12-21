'use client';
import { Activity, Gamepad2, Bot, BrainCircuit, Settings2, SquarePen, Plus } from 'lucide-react';
export function SimpleNavigation({
    robots,
    selected,
    onView, onSelect,
    onNewChat,
    history,
  onLLMs,
    onRobots,
    onSettings,
}: {
    robots: { id: string; name: string; ip?: string }[];
    selected: string | null;
    onView?: (view: string) => void;
  onSelect: (id: string) => void;
    onNewChat: () => void;
    history: React.ReactNode;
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
                                <span>{robot.name}{robot.ip && <small style={{display:"block",color:"#97aabe",marginTop:3}}>{robot.ip}</small>}</span>
                                <i />
                            </button>
                        ))}
            {onView && <div className="station-shortcuts">
              <button onClick={()=>onView("drive")}><Gamepad2 size={15}/>Controls</button>
              <button onClick={()=>onView("status")}><Activity size={15}/>Status</button>
              <button onClick={()=>onView("settings")}><Settings2 size={15}/>Robot settings</button>
            </div>}
                    </>
                )}
                <button onClick={onRobots}>
                    <Plus size={18} />
                    <span>Connect a robot</span>
                </button>
              {history}
            </nav>
            <div className="simple-navigation-bottom">
                <button onClick={onLLMs}>
                    <BrainCircuit size={18} />
                    <span>Agents</span>
                </button>
                <button onClick={onSettings}>
                    <Settings2 size={19} />
                    <span>Settings</span>
                </button>
            </div>
        </div>
    );
}

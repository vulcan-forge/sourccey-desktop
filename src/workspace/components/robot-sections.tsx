import { Activity, Camera, ClipboardCheck, Image as Photo, Radio, Settings2, SlidersHorizontal, Gamepad2 } from 'lucide-react';
import { useState } from 'react';
import Image from 'next/image';

export const views = [
    ['status', 'Status', Activity],
    ['cameras', 'Cameras', Camera],
    ['lidar', 'LiDAR', Radio],
    ['drive', 'Full controls', Gamepad2],
    ['images', 'Images', Photo],
    ['qa', 'QA', ClipboardCheck],
    ['calibration', 'Calibration', SlidersHorizontal],
    ['teleoperator', 'Teleoperator', Settings2],
] as const;
export function robotCommand(value: string) {
    const text = value
        .toLowerCase()
        .trim()
        .replace(/[?.!]+$/, '')
        .replace(/^(please |can you )/, '')
        .replace(/^(show( me)? |open |check |test |run )?(the )?/, '');
    const shortcuts: Record<string, string> = {
        'robot status': 'status',
        battery: 'status',
        'how is my robot doing': 'status',
        'all cameras': 'cameras',
        camera: 'cameras',
        photos: 'images',
        'full qa': 'qa',
        calibrate: 'calibration',
        drive: 'drive',
        'let me drive': 'drive',
        'manual control': 'drive',
        controls: 'drive',
        'stop robot': 'stop',
        'emergency stop': 'stop',
        stop: 'stop',
    };
    const name = text
        .replace(/ camera$/, '')
        .replaceAll('_', ' ')
        .replace(/^(left|right) wrist$/, 'wrist $1');
    if (/^(wrist (left|right)|front (bottom|left|right))$/.test(name)) return { view: 'cameras', camera: name.replace(' ', '_') };
    const view =
        views.find(([id, label]) => id === text || label.toLowerCase() === text)?.[0] ??
        (Object.hasOwn(shortcuts, text) ? shortcuts[text] : null);
    return view ? { view, camera: 'all' } : null;
}

export function SectionTabs({ value, onChange, desktop = false }: { value: string; onChange: (v: string) => void; desktop?: boolean }) {
    return (
        <select aria-label="Robot section" className="robot-section-picker" value={value} onChange={e=>onChange(e.target.value)}>
            {views.filter(([id]) => desktop || id !== "teleoperator").map(([id,name])=><option key={id} value={id}>{name}</option>)}
        </select>
    );
}
type Capabilities = { base_ready?: boolean; lift_ready?: boolean; arms?: Record<string, { ready?: boolean }> };
export function Diagnostics({
    calibration,
    fresh,
    caps,
    cameras,
    lidar,
}: {
    calibration: boolean;
    fresh: boolean;
    caps?: Capabilities;
    cameras: { name: string; ok?: boolean }[];
    lidar?: boolean;
}) {
    const [capture, setCapture] = useState<{ at: string; rows: [string, boolean | undefined][] }>();
    const arms: [string, boolean | undefined][] = ['left', 'right'].map((side) => [side + ' arm', caps?.arms?.[side]?.ready]);
    const rows: [string, boolean | undefined][] = calibration
        ? arms
        : [
              ...arms,
              ['Base', caps?.base_ready],
              ['Lift', caps?.lift_ready],
              ['LiDAR', lidar],
              ...cameras.map(({ name, ok }): [string, boolean | undefined] => [name, ok]),
          ];
    return (
        <section className="robot-diagnostics">
            <h3>{calibration ? 'Calibration readiness' : 'Hardware checks'}</h3>
            <p>
                {calibration
                    ? 'Arm readiness comes from the host. Check saved calibration and run the guided procedure on the robot under Robot → Calibrate.'
                    : 'Review the latest readings here. For supervised tests and camera verification, open Settings → QA on the robot.'}
            </p>
            {calibration && (
                <div className="pose-reference">
                    <figure>
                        <Image
                            src="/robot-guides/calibration-pose.webp"
                            alt="Front view of the arm and gripper alignment"
                            width={640}
                            height={720}
                            unoptimized
                        />
                        <figcaption>Front view</figcaption>
                    </figure>
                    <figure>
                        <Image
                            src="/robot-guides/shoulder-alignment.webp"
                            alt="Top view of both shoulder pans aligned with the inserts"
                            width={1280}
                            height={520}
                            unoptimized
                        />
                        <figcaption>Shoulder alignment</figcaption>
                    </figure>
                </div>
            )}
            {!fresh && <p role="status">Waiting for fresh observations.</p>}
            <dl>
                {(capture?.rows || rows).map(([name, ok]) => (
                    <div key={name}>
                        <dt>{name.replaceAll('_', ' ')}</dt>
                        <dd>{(!fresh && !capture) || ok == null ? 'Unknown' : ok ? 'Ready' : 'Check'}</dd>
                    </div>
                ))}
            </dl>
            {capture ? (
                <button onClick={() => setCapture(undefined)}>Snapshot at {capture.at} · Return to live</button>
            ) : (
                <button disabled={!fresh} onClick={() => setCapture({ at: new Date().toLocaleTimeString(), rows })}>
                    Capture readings
                </button>
            )}
        </section>
    );
}

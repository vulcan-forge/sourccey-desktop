import type { ReactNode } from "react";
export function ConnectionIntro({
  icon,
  title,
  subtitle,
}: {
  icon: ReactNode;
  title: string;
  subtitle: string;
}) {
  return (
    <div className="provider-card-header connection-intro">
      <span className="provider-monogram">{icon}</span>
      <div>
        <strong>{title}</strong>
        <span>{subtitle}</span>
      </div>
    </div>
  );
}

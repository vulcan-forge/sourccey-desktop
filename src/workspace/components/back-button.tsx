"use client";
import type { ComponentProps } from "react";
import { ArrowLeft } from "lucide-react";
export function BackButton({
  label,
  ...props
}: ComponentProps<"button"> & { label: string }) {
  return (
    <button
      {...props}
      type="button"
      className="panel-back-button"
      aria-label={label}
      title="Back"
    >
      <ArrowLeft size={18} aria-hidden="true" />
    </button>
  );
}

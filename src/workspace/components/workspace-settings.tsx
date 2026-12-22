"use client";
import { useEffect, useRef } from "react";
import {
  Box,
  ChevronRight,
  Download,
} from "lucide-react";
import { Hardware } from "./hardware";
import { BackButton } from "./back-button";
export function WorkspaceSettings({
  open,
  onClose,
  onPackages,
  onUpdates, agent,
}: {
  agent:string;
  open: boolean;
  onClose: () => void;
  onPackages: () => void;
  onUpdates: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open) dialog.current?.showModal();
    else dialog.current?.close();
  }, [open]);
  return (
    <dialog
      className="ai-dialog workspace-settings"
      aria-labelledby="workspace-settings-title"
      ref={dialog}
      onCancel={onClose}
    >
      <div className="ai-dialog-heading panel-heading">
        <BackButton label="Close settings" onClick={onClose} />
        <div>
          <h2 id="workspace-settings-title">Settings</h2>
        </div>
      </div>
      <div className="workspace-settings-body">
        <button className="settings-row" onClick={onPackages}>
          <Box size={18} />
          <span>Packages</span>
          <ChevronRight size={16} />
        </button>
        <button className="settings-row" onClick={onUpdates}>
          <Download size={18} />
          <span>Update</span>
          <ChevronRight size={16} />
        </button>
        {open&&<Hardware agent={agent}/>}
      </div>
    </dialog>
  );
}

"use client";
import { useEffect, useRef } from "react";
import {
  Box,
  ChevronRight,
  Download,
  Link2,
  MessageSquare,
} from "lucide-react";
import { BackButton } from "./back-button";
type Chat = { id: string; title: string };
export function WorkspaceSettings({
  open,
  onClose,
  onPackages,
  onUpdates,
  onConnections,
  endpoint,
  onEndpoint,
  chats,
  onChat,
}: {
  open: boolean;
  onClose: () => void;
  onPackages: () => void;
  onUpdates: () => void;
  onConnections: () => void;
  endpoint: string;
  onEndpoint: (value: string) => void;
  chats: Chat[];
  onChat: (id: string) => void;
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
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ai-dialog-heading panel-heading">
        <BackButton label="Close settings" onClick={onClose} />
        <div>
          <h2 id="workspace-settings-title">Settings</h2>
        </div>
      </div>
      <div className="workspace-settings-body">
        <button
          className="settings-row"
          aria-label="Robot connections"
          onClick={onConnections}
        >
          <Link2 size={18} />
          <span>
            Robot connections
            <small>Pair devices and manage API / MCP access</small>
          </span>
          <ChevronRight size={16} />
        </button>
        <details className="workspace-setting-group">
          <summary>Connection settings</summary>
          <label>
            Robot WebSocket endpoint
            <input
              aria-label="Robot WebSocket endpoint"
              value={endpoint}
              onChange={(e) => onEndpoint(e.target.value)}
              spellCheck={false}
            />
          </label>
        </details>
        {chats.length > 0 && (
          <details className="workspace-setting-group">
            <summary>Conversations</summary>
            <div className="settings-chat-list">
              {chats.map((chat) => (
                <button key={chat.id} onClick={() => onChat(chat.id)}>
                  <MessageSquare size={15} />
                  <span>{chat.title}</span>
                </button>
              ))}
            </div>
          </details>
        )}
      </div>
      <div className="workspace-settings-footer">
        <button className="settings-row" onClick={onUpdates}>
          <Download size={18} />
          <span>Updates</span>
          <ChevronRight size={16} />
        </button>
        <button className="settings-row" onClick={onPackages}>
          <Box size={18} />
          <span>Packages</span>
          <ChevronRight size={16} />
        </button>
      </div>
    </dialog>
  );
}

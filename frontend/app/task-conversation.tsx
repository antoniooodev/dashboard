"use client";

import { NoteAttachments } from "./note-attachments";
import { ResourceComments } from "./resource-comments";

export function TaskConversation({
  path,
  timezone,
  refresh,
  expire,
  canUpload,
  storage,
}: {
  path: string;
  timezone: string;
  refresh: number;
  expire: () => void;
  canUpload: boolean;
  storage: boolean;
}) {
  const open = true;
  const body = (
    <>
      {open && (
        <>
          <ResourceComments
            path={path}
            timezone={timezone}
            refresh={refresh}
            expire={expire}
          />
          {storage && (
            <NoteAttachments
              path={path}
              owned={canUpload}
              expire={expire}
              task
              refresh={refresh}
            />
          )}
        </>
      )}
    </>
  );
  return <div className="task-tab-panel">{body}</div>;
}

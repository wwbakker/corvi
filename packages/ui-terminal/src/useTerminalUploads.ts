/**
 * Drag-and-drop and clipboard upload controller for a terminal pane: handles file uploads,
 * large-upload confirmation, target switching notices, and paste delivery.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type MutableRefObject,
} from "react";
import type { Terminal } from "@xterm/xterm";
import {
  clipboardPayload,
  droppedPayload,
  largeUpload,
  pastedPaths,
  type LargeUpload,
  type TerminalPayload,
  type TerminalUpload,
} from "./payload.ts";

export type UploadOutcome =
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "unpasted"; readonly text: string; readonly count: number };

export type UploadNotice = UploadOutcome & { readonly id: number };

export type PendingUpload = {
  readonly files: readonly TerminalUpload[];
  readonly target: string;
  readonly upload: LargeUpload;
};

export interface TerminalUploadsController {
  readonly dragging: boolean;
  readonly uploading: number;
  readonly notices: readonly UploadNotice[];
  readonly pending: PendingUpload | null;
  readonly dismiss: (id: number) => void;
  readonly answerPending: (proceed: boolean) => void;
  readonly pasteClipboard: () => Promise<void>;
  readonly onDragOver: (e: ReactDragEvent) => void;
  readonly onDragLeave: (e: ReactDragEvent) => void;
  readonly onDrop: (e: ReactDragEvent) => void;
}

export function useTerminalUploads(options: {
  readonly terminal: MutableRefObject<Terminal | null>;
  readonly socket: MutableRefObject<WebSocket | null>;
  readonly shownTarget: string;
  readonly receiving: boolean;
  /** Where a file goes; undefined for a terminal that takes none (text still pastes and drops). */
  readonly attach: ((file: TerminalUpload) => Promise<string>) | undefined;
}): TerminalUploadsController {
  const { terminal, socket, shownTarget, receiving, attach } = options;
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [notices, setNotices] = useState<readonly UploadNotice[]>([]);
  const noticeId = useRef(0);
  const [pending, setPending] = useState<PendingUpload | null>(null);

  const shownTargetRef = useRef(shownTarget);
  shownTargetRef.current = shownTarget;
  const receivingRef = useRef(receiving);
  receivingRef.current = receiving;
  const attachRef = useRef(attach);
  attachRef.current = attach;

  const notify = useCallback((outcome: UploadOutcome): void => {
    noticeId.current += 1;
    const notice: UploadNotice = { ...outcome, id: noticeId.current };
    setNotices((shown) => [...shown, notice]);
  }, []);

  const dismiss = useCallback(
    (id: number): void => {
      setNotices((shown) => shown.filter((notice) => notice.id !== id));
      terminal.current?.focus();
    },
    [terminal],
  );

  const pastesInto = useCallback(
    (target: string): boolean =>
      shownTargetRef.current === target &&
      receivingRef.current &&
      socket.current?.readyState === WebSocket.OPEN,
    [socket],
  );

  const upload = useCallback(
    async (files: readonly TerminalUpload[], target: string): Promise<void> => {
      setUploading((count) => count + files.length);
      try {
        const paths: string[] = [];
        const store = attachRef.current;
        if (store === undefined) throw new Error("this terminal takes no files");
        for (const file of files) paths.push(await store(file));
        if (pastesInto(target)) terminal.current?.paste(pastedPaths(paths));
        else notify({ kind: "unpasted", text: pastedPaths(paths).trimEnd(), count: paths.length });
      } catch (error) {
        notify({
          kind: "failed",
          message: `Could not upload: ${error instanceof Error ? error.message : String(error)}`,
        });
      } finally {
        setUploading((count) => count - files.length);
      }
      terminal.current?.focus();
    },
    [notify, pastesInto, terminal],
  );

  const deliver = useCallback(
    (payload: TerminalPayload, target: string): void => {
      if (payload.kind === "empty") return;
      if (payload.kind === "text") {
        if (pastesInto(target)) terminal.current?.paste(payload.text);
        return;
      }
      if (payload.kind === "folder") {
        notify({
          kind: "failed",
          message: `${payload.name} is a folder: only files can be dropped into the terminal.`,
        });
        return;
      }
      if (attachRef.current === undefined) {
        notify({ kind: "failed", message: "This terminal takes no files." });
        return;
      }
      const large = largeUpload(payload.files);
      if (large === undefined) void upload(payload.files, target);
      else setPending({ files: payload.files, target, upload: large });
    },
    [notify, pastesInto, terminal, upload],
  );

  useEffect(() => setPending(null), [shownTarget]);

  const pasteClipboard = useCallback(async (): Promise<void> => {
    if (!receivingRef.current) return;
    // Capture the target before awaiting the clipboard read so a window switch mid-read never
    // pastes into the new window.
    const target = shownTargetRef.current;
    deliver(await clipboardPayload(navigator.clipboard, () => new Date()), target);
  }, [deliver]);

  const answerPending = useCallback(
    (proceed: boolean): void => {
      setPending((current) => {
        if (current && proceed) void upload(current.files, current.target);
        return null;
      });
      terminal.current?.focus();
    },
    [terminal, upload],
  );

  const droppable = (data: DataTransfer): boolean =>
    receiving && (data.types.includes("Files") || data.types.includes("text/plain"));

  const onDragOver = (e: ReactDragEvent): void => {
    if (!droppable(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    setDragging(true);
  };

  const onDragLeave = (e: ReactDragEvent): void => {
    if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
    setDragging(false);
  };

  const onDrop = (e: ReactDragEvent): void => {
    setDragging(false);
    if (!droppable(e.dataTransfer)) return;
    e.preventDefault();
    const payload = droppedPayload(e.dataTransfer);
    terminal.current?.focus();
    deliver(payload, shownTargetRef.current);
  };

  return {
    dragging,
    uploading,
    notices,
    pending,
    dismiss,
    answerPending,
    pasteClipboard,
    onDragOver,
    onDragLeave,
    onDrop,
  };
}

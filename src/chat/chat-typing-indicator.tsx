import * as React from "react";
import { RoomClient } from "@meshagent/meshagent";
import { useRoomIndicators } from "@meshagent/meshagent-react";
import { LoaderCircle, X } from "lucide-react";

import { formatThreadStatusText } from "./chat-hooks.js";
import { cn } from "../lib/utils.js";

export interface ChatTypingIndicatorProps {
    room?: RoomClient | null;
    path?: string;
    typing?: boolean;
    thinking?: boolean;
    statusText?: string | null;
    startedAt?: Date | null;
    totalBytes?: number | null;
    linesAdded?: number | null;
    linesRemoved?: number | null;
    onCancel?: () => void;
    showCancelButton?: boolean;
    cancelEnabled?: boolean;
}

function useStatusLabel(
    text: string | null | undefined,
    startedAt?: Date | null,
    linesAdded?: number | null,
    linesRemoved?: number | null,
    totalBytes?: number | null,
): string | null {
    const normalizedText = text?.trim() ?? "";
    const [tick, setTick] = React.useState(0);

    React.useEffect(() => {
        if (normalizedText === "" || !(startedAt instanceof Date) || Number.isNaN(startedAt.getTime()) ||
            linesAdded != null || linesRemoved != null || (totalBytes ?? 0) > 100) {
            return;
        }

        const timer = window.setInterval(() => {
            setTick((current) => current + 1);
        }, 1000);

        return () => {
            window.clearInterval(timer);
        };
    }, [normalizedText, startedAt, linesAdded, linesRemoved, totalBytes]);

    if (normalizedText === "") {
        return null;
    }

    void tick;

    return formatThreadStatusText(normalizedText, startedAt, linesAdded, linesRemoved, totalBytes);
}

export interface ChatThreadStatusIndicatorProps {
    statusText?: string | null;
    startedAt?: Date | null;
    linesAdded?: number | null;
    linesRemoved?: number | null;
    reserveSpace?: boolean;
    size?: number;
    className?: string;
}

export function ChatThreadStatusIndicator({
    statusText,
    startedAt,
    linesAdded,
    linesRemoved,
    reserveSpace = false,
    size = 16,
    className,
}: ChatThreadStatusIndicatorProps): React.ReactElement | null {
    const label = useStatusLabel(statusText, startedAt, linesAdded, linesRemoved);

    if (label == null) {
        return reserveSpace ? <span aria-hidden="true" style={{ width: size, height: size }} className={cn("inline-block shrink-0", className)} /> : null;
    }

    return (
        <span title={label} className="inline-flex shrink-0" style={{ width: size, height: size }}>
            <LoaderCircle
                aria-label={label}
                className={cn("animate-spin text-muted-foreground", className)}
                style={{ width: size, height: size }}
            />
        </span>
    );
}

function ProcessingStatusRow({
    text,
    announcement,
    onCancel,
    showCancelButton = false,
    cancelEnabled = true,
}: {
    text: string;
    announcement: string;
    onCancel?: () => void;
    showCancelButton?: boolean;
    cancelEnabled?: boolean;
}): React.ReactElement {
    return (
        <div className="chat-processing-row flex h-6 min-w-0 items-center gap-2.5">
            {showCancelButton ? (
                <button
                    type="button"
                    onClick={cancelEnabled ? onCancel : undefined}
                    disabled={!cancelEnabled}
                    title={cancelEnabled ? "Stop" : "Cancelling"}
                    className={cn(
                        "relative inline-flex h-6 w-6 items-center justify-center rounded-full transition-opacity",
                        cancelEnabled ? "cursor-pointer" : "cursor-default opacity-55",
                    )}>
                    <LoaderCircle aria-hidden="true" className="chat-processing-spinner absolute size-6" />
                    <span className="relative inline-flex h-4 w-4 items-center justify-center rounded-full bg-foreground text-background">
                        <X aria-hidden="true" className="size-3" />
                    </span>
                </button>
            ) : (
                <LoaderCircle aria-hidden="true" className="chat-processing-spinner size-[13px] shrink-0" />
            )}

            <span className={text === announcement ? "truncate text-[0.8125rem] text-muted-foreground" : "sr-only"} role="status">
                {announcement}
            </span>
            {text === announcement ? null : (
                <span aria-hidden="true" title={text} className="truncate text-[0.8125rem] text-muted-foreground tabular-nums">
                    {text}
                </span>
            )}
        </div>
    );
}

export function ChatTypingIndicator({
    room = null,
    path = "",
    typing,
    thinking,
    statusText,
    startedAt,
    totalBytes,
    linesAdded,
    linesRemoved,
    onCancel,
    showCancelButton = false,
    cancelEnabled = true,
}: ChatTypingIndicatorProps): React.ReactElement | null {
    const roomIndicators = useRoomIndicators({ room, path });
    const resolvedTyping = typing ?? roomIndicators.typing;
    const resolvedThinking = thinking ?? roomIndicators.thinking;
    const status = statusText?.trim() || (resolvedThinking ? "Thinking" : null);
    const resolvedStatusText = useStatusLabel(
        status,
        startedAt,
        linesAdded,
        linesRemoved,
        totalBytes,
    );

    if (status && resolvedStatusText) {
        return (
            <ProcessingStatusRow
                text={resolvedStatusText}
                announcement={status}
                onCancel={onCancel}
                showCancelButton={showCancelButton}
                cancelEnabled={cancelEnabled}
            />
        );
    }

    if (!resolvedTyping) {
        return null;
    }

    return (
        <div className="flex items-center gap-2 rounded-full border border-border/70 bg-background/90 px-3 py-2 shadow-sm backdrop-blur">
            <div className="flex items-end gap-1">
                {[0, 1, 2].map((index) => (
                    <span
                        key={index}
                        className="inline-block h-2 w-2 rounded-full bg-muted-foreground"
                        style={{
                            animation: "chatTypingBounce 0.6s ease-in-out infinite",
                            animationDelay: `${index * 0.2}s`,
                        }}
                    />
                ))}
            </div>

            <span className="text-sm text-muted-foreground">Typing</span>

            <style>{`
                @keyframes chatTypingBounce {
                    0%, 100% { transform: translateY(0); opacity: 0.55; }
                    50% { transform: translateY(-4px); opacity: 1; }
                }
            `}</style>
        </div>
    );
}

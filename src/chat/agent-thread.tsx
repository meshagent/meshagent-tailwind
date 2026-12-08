import { Children, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ComponentProps, ReactElement, ReactNode } from "react";

import { ErrorContent } from "@meshagent/meshagent";
import type { Content, RemoteParticipant, RoomClient, Tool } from "@meshagent/meshagent";

import {
    AgentClientToolCallRequested,
    AgentFileContent,
    AgentThreadStatus,
    MessagingChatClient,
    TurnEnded,
    TurnStarted,
} from "@meshagent/meshagent-agents";

import type {
    AgentMessage,
    AgentMessageEvent,
    BaseChatClient,
    ChatThreadSession,
    ClientToolkitDescription,
} from "@meshagent/meshagent-agents";

import { buildChatThreadTimeline, buildMergedChatThreadTimeline } from "./chat-thread-timeline.js";
import type { AgentUsageSnapshot, ChatThreadItem } from "./chat-thread-timeline.js";

export {
    AgentUsageSnapshot,
    shouldReplaceAgentUsageSnapshot,
} from "./chat-thread-timeline.js";
export type { ChatThreadItem } from "./chat-thread-timeline.js";

import { ChevronDown, ChevronRight, Download, FileText, ImageOff, Terminal } from "lucide-react";
import { v4 as uuidV4 } from "uuid";

import { Button } from "../components/ui/button.js";
import { Spinner } from "../components/ui/spinner.js";
import { cn } from "../lib/utils.js";
import { useSyntaxHighlighter } from "../syntax-highlighting/context.js";
import { ChatInput, type ChatInputProps } from "./chat-input.js";
import { useAttachmentStatusVersion } from "./chat-input-state.js";
import { ChatMessage } from "./chat-message.js";
import { ComposerActionButton } from "./composer-action-button.js";
import { ChatScroller } from "./chat-scroller.js";
import { ChatTypingIndicator } from "./chat-typing-indicator.js";
import {
    Streamdown,
    defaultComponents,
    defaultRehypePlugins,
    useIsCodeFenceIncomplete,
    type Components,
} from "./streaming-markdown.js";
import { type FileUpload, MeshagentFileUpload, UploadStatus, fileToAsyncIterable } from "./file-attachment.js";
import { filePreviewName, isImagePath } from "../file-preview/file-preview.js";
import type { ChatFeedWidget, ToolCallStatus } from "./chat-feed-widget.js";
import { resolveClientToolkitDescriptions } from "./chat-feed-widget.js";
import { ChatFeedWidgetView } from "./chat-feed-widget-view.js";

export class AgentToolChoice {
    readonly toolkitName: string;
    readonly toolName: string;

    constructor({ toolkitName, toolName }: { toolkitName: string; toolName: string }) {
        this.toolkitName = toolkitName;
        this.toolName = toolName;
    }

    toJson(): Record<string, string> {
        return { toolkit_name: this.toolkitName, tool_name: this.toolName };
    }
}

export interface AgentThreadProps {
    room?: RoomClient;
    path: string;
    chatClient?: BaseChatClient;
    disposeChatClient?: boolean;
    agentName?: string;
    emptyStateTitle?: string;
    emptyStateDescription?: string;
    /** Description-only client tools whose execution is owned outside this component. */
    clientToolkits?: readonly ClientToolkitDescription[];
    /** Client tools executed locally without rendering conversation-feed rows. */
    clientTools?: readonly Tool[];
    /** Client tools executed locally with custom feed rendering or feed behavior. */
    chatFeedWidgets?: readonly ChatFeedWidget[];
    toolChoice?: AgentToolChoice;
    collapseMessages?: boolean;
    enableFileUpload?: boolean;
    persistedEvents?: readonly AgentMessageEvent[];
    deferLiveEvents?: boolean;
    loadThread?: boolean;
    /**
     * Delivers messages to the live agent session. This is not local UI hydration;
     * callers must not use it to replay stored turn lifecycle commands.
     */
    injectPersistedEvents?: boolean;
    composerDisabled?: boolean;
    closeThreadOnUnmount?: boolean;
    onPersistedEventsInjectionStarted?: () => void;
    onPersistedEventsInjected?: (error: unknown | null) => void;
    /** Called before a valid local submission begins any asynchronous work. */
    onSubmissionStarted?: (message: ChatMessage, steeringTurnId?: string) => void;
    onSubmissionFailed?: (message: ChatMessage, error: unknown) => void;
    onEventsChanged?: (
        threadId: string,
        events: readonly AgentMessageEvent[],
        latestMessage: AgentMessage | null,
    ) => void;
}

export interface AgentThreadProviderProps extends AgentThreadProps {
    children: ReactNode;
}

interface AgentThreadContextValue {
    room?: RoomClient;
    agentName?: string;
    emptyStateTitle: string;
    emptyStateDescription?: string;
    chatFeedWidgetsByName: ReadonlyMap<string, ChatFeedWidget>;
    timelineItems: readonly ChatThreadItem[];
    renderedItemsNewestFirst: readonly ChatThreadItem[];
    firstRenderedItemId?: string;
    previousItemById: ReadonlyMap<string, ChatThreadItem | null>;
    showThreadLoading: boolean;
    localParticipantName: string;
    status: InstanceType<typeof AgentThreadStatus> | null;
    statusText: string | null;
    activeTurnId?: string | null;
    canInterruptActiveTurn: boolean;
    restorationError: string | null;
    retryRestoration: () => void;
    handleWidgetMessage: (message: string) => void;
    cancelTurn: () => Promise<void>;
    sendError: string | null;
    composerDisabled: boolean;
    composerValue: string;
    setComposerValue: (value: string) => void;
    canSubmit: boolean;
    handleComposerSubmit: (message: ChatMessage) => void;
    submitDraft: () => void;
    attachments: FileUpload[];
    setAttachments: (attachments: FileUpload[]) => void;
    selectAttachments: (files: File[]) => void;
    enableFileUpload: boolean;
    inputAvailable: boolean;
    usage: AgentUsageSnapshot | null;
}

const AgentThreadContext = createContext<AgentThreadContextValue | null>(null);

function stringValue(value: unknown): string | undefined {
    return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function mergeAgentMessageEvents(
    persistedEvents: readonly AgentMessageEvent[],
    liveEvents: readonly AgentMessageEvent[],
): AgentMessageEvent[] {
    const merged = [...persistedEvents];
    const indexByMessageId = new Map(merged.map((event, index) => [event.message.messageId, index]));
    for (const event of liveEvents) {
        const existingIndex = indexByMessageId.get(event.message.messageId);
        if (existingIndex === undefined) {
            indexByMessageId.set(event.message.messageId, merged.length);
            merged.push(event);
        } else {
            merged[existingIndex] = event;
        }
    }
    return merged;
}

function displayParticipantName(name?: string | null): string {
    const normalized = name?.trim();
    if (!normalized) {
        return "agent";
    }
    return normalized.split("@")[0]?.trim() || normalized;
}

function getParticipantName(participant: { getAttribute(name: string): unknown } | null | undefined): string {
    const name = participant?.getAttribute("name");
    return typeof name === "string" ? name.trim() : "";
}

function findAgentParticipant(room: RoomClient, agentName?: string): RemoteParticipant | null {
    const normalizedAgentName = agentName?.trim();
    for (const participant of room.messaging.remoteParticipants) {
        if (normalizedAgentName && getParticipantName(participant) !== normalizedAgentName) {
            continue;
        }
        if (participant.getAttribute("supports_agent_messages") === true) {
            return participant;
        }
    }
    return null;
}

const MessageClock = createContext(0);
const relativeTime = new Intl.RelativeTimeFormat();
const relativeTimeUnits = [
    ["year", 365 * 86400],
    ["month", 30 * 86400],
    ["week", 7 * 86400],
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60],
    ["second", 1],
] as const;

function MessageTimestamp({ date }: { date: Date }): ReactElement | null {
    const now = useContext(MessageClock);
    const timestamp = date.getTime();
    if (!Number.isFinite(timestamp)) return null;

    const seconds = (timestamp - now) / 1000;
    const [unit, scale] = relativeTimeUnits.find(([, size]) => Math.abs(seconds) >= size) ?? ["second", 1];
    const label = Math.abs(seconds) < 5 ? "just now" : relativeTime.format(Math.trunc(seconds / scale), unit);
    return <time dateTime={date.toISOString()} title={date.toLocaleString()}>{label}</time>;
}

function ThreadMessageClock({ children }: { children: ReactNode }): ReactElement {
    const [now, setNow] = useState(Date.now);
    useEffect(() => {
        const timer = window.setInterval(() => setNow(Date.now()), 5000);
        return () => window.clearInterval(timer);
    }, []);
    return <MessageClock.Provider value={now}>{children}</MessageClock.Provider>;
}

function isShellTool(message: Pick<ChatThreadItem, "toolkit" | "tool" | "command">): boolean {
    const values = [message.toolkit, message.tool]
        .filter((value): value is string => typeof value === "string")
        .map((value) => value.trim().toLowerCase());
    return values.some(
        (value) =>
            value === "shell" ||
            value === "exec" ||
            value === "local_shell" ||
            value === "local_shell_call" ||
            value.includes("shell") ||
            value.includes("exec"),
    );
}

function canCollapseAsCommentary(message: ChatThreadItem): boolean {
    if (message.phase === "final_answer") {
        return false;
    }
    return (
        message.kind === "message" &&
        message.role === "agent" &&
        message.attachments.length === 0 &&
        message.image == null
    );
}

function canRenderAsFinalAnswer(message: ChatThreadItem): boolean {
    if (message.kind !== "message" || message.role !== "agent" || message.phase === "commentary") {
        return false;
    }
    return message.text.trim() !== "" || message.attachments.length > 0 || message.image != null;
}

function isChatFeedWidgetCall(
    message: ChatThreadItem,
    chatFeedWidgetsByName: ReadonlyMap<string, ChatFeedWidget>,
): boolean {
    return (
        message.kind === "tool_call" &&
        message.toolkit === "client" &&
        message.tool != null &&
        chatFeedWidgetsByName.has(message.tool)
    );
}

function isIntrinsicDetail(
    message: ChatThreadItem,
    chatFeedWidgetsByName: ReadonlyMap<string, ChatFeedWidget>,
): boolean {
    return (
        message.kind === "reasoning" ||
        message.kind === "event" ||
        (message.kind === "tool_call" &&
            message.failed !== true &&
            !isChatFeedWidgetCall(message, chatFeedWidgetsByName)) ||
        (canCollapseAsCommentary(message) && message.phase === "commentary")
    );
}

function nextUserMessageIndex(messages: ChatThreadItem[], start: number): number | null {
    for (let index = start; index < messages.length; index += 1) {
        const message = messages[index];
        if (message.kind === "message" && message.role === "user") {
            return index;
        }
    }
    return null;
}

function finalAgentMessageIndexForSegment(messages: ChatThreadItem[], start: number, end: number): number {
    let explicitFinalIndex = -1;
    for (let index = start; index < end; index += 1) {
        const message = messages[index];
        if (canRenderAsFinalAnswer(message) && message.phase === "final_answer") {
            explicitFinalIndex = index;
        }
    }
    if (explicitFinalIndex !== -1) {
        return explicitFinalIndex;
    }

    let inferredFinalIndex = -1;
    for (let index = start; index < end; index += 1) {
        if (canRenderAsFinalAnswer(messages[index])) {
            inferredFinalIndex = index;
        }
    }
    return inferredFinalIndex;
}

function addDetailIndexesForSegment(
    messages: ChatThreadItem[],
    start: number,
    end: number,
    detailIndexes: Set<number>,
    chatFeedWidgetsByName: ReadonlyMap<string, ChatFeedWidget>,
): void {
    const finalAgentMessageIndex = finalAgentMessageIndexForSegment(messages, start, end);
    for (let index = start; index < end; index += 1) {
        const message = messages[index];
        if (isIntrinsicDetail(message, chatFeedWidgetsByName)) {
            detailIndexes.add(index);
            continue;
        }
        if (index !== finalAgentMessageIndex && canCollapseAsCommentary(message)) {
            detailIndexes.add(index);
        }
    }
}

function groupThreadItems(
    messages: ChatThreadItem[],
    chatFeedWidgetsByName: ReadonlyMap<string, ChatFeedWidget>,
): ChatThreadItem[] {
    const items: ChatThreadItem[] = [];
    let index = 0;
    while (index < messages.length) {
        const segmentEnd = nextUserMessageIndex(messages, index + 1) ?? messages.length;
        const detailIndexes = new Set<number>();
        addDetailIndexesForSegment(messages, index, segmentEnd, detailIndexes, chatFeedWidgetsByName);

        for (let segmentIndex = index; segmentIndex < segmentEnd; segmentIndex += 1) {
            if (!detailIndexes.has(segmentIndex)) {
                items.push(messages[segmentIndex]);
            }
        }

        index = segmentEnd;
    }
    return items;
}

function previousMessageItem(items: ChatThreadItem[], index: number): ChatThreadItem | null {
    return index > 0 ? items[index - 1] : null;
}

export function formatAgentUsageTokenCount(value: number): string {
    const magnitude = Math.abs(value);
    if (magnitude >= 1000000) {
        return `${trimFixed(value / 1000000)}M`;
    }
    if (magnitude >= 1000) {
        return `${trimFixed(value / 1000)}K`;
    }
    return Math.round(value).toString();
}

function trimFixed(value: number): string {
    const fixed = value.toFixed(1);
    return fixed.endsWith(".0") ? fixed.slice(0, -2) : fixed;
}

export function formatAgentUsageFooter(usage: AgentUsageSnapshot): string {
    const contextLimitTokens = usage.compactionThreshold ?? usage.contextTotalTokens;
    const used = formatAgentUsageTokenCount(usage.contextUsedTokens);
    const limit = contextLimitTokens == null ? "" : `/${formatAgentUsageTokenCount(contextLimitTokens)}`;
    return `context ${used}${limit}`;
}

export function formatAgentUsageTooltip(usage: AgentUsageSnapshot): string {
    const lines = [`context used: ${formatAgentUsageTokenCount(usage.contextUsedTokens)}`];
    if (usage.compactionMode != null) {
        lines.push(`context management: ${usage.compactionMode}`);
        if (usage.compactionThreshold != null) {
            lines.push(`context threshold: ${formatAgentUsageTokenCount(usage.compactionThreshold)}`);
        }
    }
    if (usage.compactionThreshold != null && usage.contextTotalTokens != null) {
        lines.push(`model window: ${formatAgentUsageTokenCount(usage.contextTotalTokens)}`);
    }
    const entries = Object.entries(usage.usage).sort(([left], [right]) => left.localeCompare(right));
    for (const [key, value] of entries) {
        lines.push(`${key}: ${formatAgentUsageTokenCount(value)}`);
    }
    return lines.join("\n");
}

export function AgentUsageFooter({
    usage,
    className,
}: {
    usage: AgentUsageSnapshot | null;
    className?: string;
}): ReactElement {
    const tooltip = usage === null ? undefined : formatAgentUsageTooltip(usage);
    const label = usage === null ? "" : formatAgentUsageFooter(usage);
    return (
        <div
            className={cn("min-h-4 truncate px-2 text-right text-[11px] leading-4 text-muted-foreground", className)}
            title={tooltip}
            aria-label={tooltip}
        >
            {label}
        </div>
    );
}
function dateFromString(value?: string): Date | null {
    if (value == null || value.trim() === "") {
        return null;
    }
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function normalizeAttachmentPath(path: string): string {
    const prefix = "room:///";

    return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

function isHttpUrl(path: string): boolean {
    return /^https?:\/\//iu.test(path.trim());
}

function isInlineImageUrl(path: string): boolean {
    return path.trim().toLowerCase().startsWith("data:image/");
}

function attachmentImagePath(path: string): string | null {
    const trimmed = path.trim();
    if (trimmed === "") {
        return null;
    }
    if (isInlineImageUrl(trimmed)) {
        return trimmed;
    }
    const normalized = normalizeAttachmentPath(trimmed);
    return isImagePath(normalized) ? normalized : null;
}

const markdownLinkSafety = { enabled: false };
const markdownRehypePlugins = Object.entries(defaultRehypePlugins)
    .filter(([name]) => name !== "raw")
    .map(([, plugin]) => plugin);

function MarkdownCode(props: ComponentProps<typeof defaultComponents.code>): ReactElement {
    const Highlighter = useSyntaxHighlighter();
    const incomplete = useIsCodeFenceIncomplete();
    const language = props.className?.match(/(?:^|\s)language-([^\s]+)/)?.[1];
    if (Highlighter == null || incomplete || !("data-block" in props) || !language || typeof props.children !== "string") {
        return <defaultComponents.code {...props} />;
    }

    return <Highlighter code={props.children.replace(/\n$/, "")} language={language} variant="message" />;
}

const markdownComponents: Components = {
    code: MarkdownCode,
    strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
};

function MarkdownBlock({
    text,
    fromAgent,
    streaming,
}: {
    text: string;
    fromAgent: boolean;
    streaming: boolean;
}): ReactElement {
    return (
        <Streamdown
            className="space-y-2 wrap-anywhere"
            mode={fromAgent ? "streaming" : "static"}
            isAnimating={streaming}
            parseIncompleteMarkdown={streaming}
            components={markdownComponents}
            rehypePlugins={markdownRehypePlugins}
            controls={false}
            lineNumbers={false}
            linkSafety={markdownLinkSafety}
            skipHtml
        >
            {text}
        </Streamdown>
    );
}

function ChatBubble({ text, mine, streaming }: { text: string; mine: boolean; streaming: boolean }): ReactElement | null {
    if (text.trim() === "") {
        return null;
    }
    return (
        <div
            data-chat-bubble={mine ? "user" : "assistant"}
            className={cn(
                "chat-message__bubble chat-message__markdown min-w-0 rounded-xl px-3 py-2 text-[0.9375rem] leading-6",
                mine
                    ? "chat-message__bubble--user w-fit max-w-[85%] bg-secondary text-foreground"
                    : "chat-message__bubble--assistant w-full text-foreground",
            )}
        >
            <MarkdownBlock text={text} fromAgent={!mine} streaming={!mine && streaming} />
        </div>
    );
}

export interface ReasoningTraceProps {
    text: string;
    className?: string;
    streaming?: boolean;
}

export function ReasoningTrace({ text, className, streaming = false }: ReasoningTraceProps): ReactElement | null {
    if (text.trim() === "") {
        return null;
    }

    return (
        <div
            className={cn(
                "chat-message__reasoning chat-message__markdown min-w-0 px-3 py-1 text-sm leading-5 text-muted-foreground",
                className,
            )}
        >
            <MarkdownBlock text={text} fromAgent streaming={streaming} />
        </div>
    );
}

export interface ShellLineProps {
    command?: string;
    result?: string;
    stdout?: string;
    stderr?: string;
    argumentsText?: string;
    logs?: string[];
    title?: string;
    className?: string;
}

function trimShellText(value?: string): string | undefined {
    if (value == null) {
        return undefined;
    }
    return value.length < 1024 ? value : value.slice(0, 1024) + "...";
}

export function ShellLine({
    command,
    result,
    stdout,
    stderr,
    argumentsText,
    logs,
    title = "Terminal",
    className,
}: ShellLineProps): ReactElement | null {
    const displayCommand = command?.trim() || title;
    const [expanded, setExpanded] = useState(title.toLowerCase().includes("error"));
    const trimmedResult = trimShellText(result);
    const trimmedStdout = trimShellText(stdout);
    const trimmedStderr = trimShellText(stderr);
    const trimmedArguments = trimShellText(argumentsText);
    const trimmedLogs = logs == null || logs.length === 0 ? undefined : trimShellText(logs.join("\n"));
    const hasDetails =
        trimmedResult != null ||
        trimmedStdout != null ||
        trimmedStderr != null ||
        trimmedArguments != null ||
        trimmedLogs != null;

    return (
        <div className={cn("mr-[50px] ml-1.5 overflow-hidden rounded-md border bg-background text-sm", className)}>
            <div className="flex items-center gap-2 border-b bg-secondary/70 px-4 py-1.5 text-foreground">
                <Terminal className="h-4 w-4 shrink-0" />
                <span className="font-medium">{title}</span>
            </div>
            <div className="flex items-start gap-1 px-2 py-1.5">
                <button
                    type="button"
                    className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
                    onClick={() => setExpanded((current) => !current)}
                    aria-expanded={expanded}
                    aria-label={expanded ? "Collapse terminal output" : "Expand terminal output"}
                >
                    {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                </button>
                <pre
                    className={cn(
                        "min-w-0 flex-1 overflow-hidden whitespace-pre-wrap break-words font-mono text-xs leading-5 text-foreground",
                        expanded ? null : "line-clamp-1",
                    )}
                >
                    {displayCommand}
                </pre>
            </div>
            {expanded && hasDetails ? (
                <div className="space-y-2 border-t px-4 py-3">
                    {trimmedResult != null ? (
                        <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-5 text-foreground">
                            {trimmedResult}
                        </pre>
                    ) : null}
                    {trimmedStdout != null ? (
                        <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-5 text-foreground">
                            {trimmedStdout}
                        </pre>
                    ) : null}
                    {trimmedStderr != null ? (
                        <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-5 text-destructive">
                            {trimmedStderr}
                        </pre>
                    ) : null}
                    {trimmedArguments != null ? (
                        <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-5 text-muted-foreground">
                            {trimmedArguments}
                        </pre>
                    ) : null}
                    {trimmedLogs != null ? (
                        <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-5 text-muted-foreground">
                            {trimmedLogs}
                        </pre>
                    ) : null}
                </div>
            ) : null}
        </div>
    );
}

export type EventLineState = "info" | "queued" | "running" | "in_progress" | "completed" | "failed" | "cancelled";

export interface EventLineProps {
    headline: string;
    details?: string | readonly string[] | null;
    kind?: string;
    state?: EventLineState | string;
    failed?: boolean;
    className?: string;
}

function eventLineStateClass(state?: string, failed?: boolean): string {
    const normalizedState = state?.trim().toLowerCase();
    if (failed === true || normalizedState === "failed") {
        return "text-destructive";
    }
    if (normalizedState === "cancelled") {
        return "text-muted-foreground";
    }
    if (normalizedState === "running" || normalizedState === "in_progress" || normalizedState === "queued") {
        return "text-primary";
    }
    return "text-muted-foreground";
}

function eventLineDetails(details?: string | readonly string[] | null): string[] {
    if (details == null) {
        return [];
    }
    const lines: readonly string[] = typeof details === "string" ? details.split(/\r?\n/) : details;
    return lines.map((line: string) => line.trim()).filter((line: string) => line !== "");
}

export function EventLine({
    headline,
    details,
    state = "info",
    failed = false,
    className,
}: EventLineProps): ReactElement | null {
    const normalizedHeadline = headline.trim();
    const detailLines = eventLineDetails(details);
    if (normalizedHeadline === "") {
        return null;
    }

    const textClass = eventLineStateClass(state, failed);
    return (
        <div className={cn("ml-1.5 px-4 py-1 text-xs leading-5", textClass, className)}>
            <div className="font-semibold">{normalizedHeadline}</div>
            {detailLines.length > 0 ? (
                <div className="mt-0.5 whitespace-pre-wrap break-words opacity-85">{detailLines.join("\n")}</div>
            ) : null}
        </div>
    );
}

function toolDetailLines(message: ChatThreadItem): string[] {
    const details: string[] = [];
    if (message.argumentsText?.trim()) {
        details.push(message.argumentsText);
    }
    if (message.logs != null && message.logs.length > 0) {
        details.push(message.logs.join("\n"));
    }
    if (message.result?.trim()) {
        details.push(message.result);
    }
    if (message.stdout?.trim()) {
        details.push(message.stdout);
    }
    if (message.stderr?.trim()) {
        details.push(message.stderr);
    }
    return details;
}

function ToolCallLine({ message }: { message: ChatThreadItem }): ReactElement | null {
    const detailLines = toolDetailLines(message);
    const [expanded, setExpanded] = useState(message.failed === true);
    const hasDetails = detailLines.length > 0;

    if (!hasDetails) {
        return (
            <EventLine
                headline={message.text}
                state={message.state ?? (message.failed === true ? "failed" : "completed")}
                failed={message.failed}
            />
        );
    }

    return (
        <div className="ml-1.5 max-w-[85%] overflow-hidden rounded-md border bg-background text-sm sm:max-w-2xl">
            <button
                type="button"
                className="flex w-full items-start gap-2 px-3 py-2 text-left transition-colors hover:bg-muted/50"
                onClick={() => setExpanded((current) => !current)}
                aria-expanded={expanded}
                aria-label={expanded ? "Collapse tool details" : "Expand tool details"}
            >
                <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center text-muted-foreground">
                    {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                </span>
                <span
                    className={cn(
                        "min-w-0 flex-1 text-xs font-semibold leading-5",
                        eventLineStateClass(message.state, message.failed),
                    )}
                >
                    {message.text}
                </span>
            </button>
            {expanded ? (
                <div className="space-y-2 border-t px-4 py-3">
                    {detailLines.map((line, index) => (
                        <pre
                            key={index}
                            className={cn(
                                "whitespace-pre-wrap break-words font-mono text-xs leading-5",
                                message.failed === true ? "text-destructive" : "text-muted-foreground",
                            )}
                        >
                            {trimShellText(line)}
                        </pre>
                    ))}
                </div>
            ) : null}
        </div>
    );
}

function AttachmentView({ room, path }: { room?: RoomClient; path: string }): ReactElement {
    return attachmentImagePath(path) == null ? (
        <AttachmentDownloadButton room={room} path={path} />
    ) : (
        <ChatImageAttachment room={room} path={path} />
    );
}

function ChatImageAttachment({ room, path }: { room?: RoomClient; path: string }): ReactElement {
    const imagePath = attachmentImagePath(path) ?? path;
    const [url, setUrl] = useState<string | null>(() =>
        isInlineImageUrl(imagePath) || isHttpUrl(imagePath) ? imagePath : null,
    );
    const [error, setError] = useState<unknown>(null);

    useEffect(() => {
        let cancelled = false;
        setError(null);

        if (isInlineImageUrl(imagePath) || isHttpUrl(imagePath)) {
            setUrl(imagePath);
            return;
        }

        setUrl(null);
        if (room == null) {
            setError(new Error("This attachment requires a room connection."));
            return;
        }

        void room.storage
            .downloadUrl(imagePath)
            .then((nextUrl) => {
                if (!cancelled) {
                    setUrl(nextUrl);
                }
            })
            .catch((nextError: unknown) => {
                if (!cancelled) {
                    setError(nextError);
                }
            });

        return () => {
            cancelled = true;
        };
    }, [imagePath, room]);

    if (error != null) {
        return <AttachmentDownloadButton room={room} path={path} />;
    }

    if (url == null) {
        return (
            <div className="flex h-[240px] w-[240px] items-center justify-center rounded-md border bg-background text-muted-foreground">
                <Spinner className="h-5 w-5" />
            </div>
        );
    }

    return (
        <button
            type="button"
            className="block max-w-full overflow-hidden rounded-md shadow-xs transition-opacity hover:opacity-90"
            onClick={() => window.open(url, "_blank", "noopener,noreferrer")}
            title="Open image"
        >
            <img src={url} alt={filePreviewName(imagePath)} className="max-h-[312px] max-w-full object-contain" />
        </button>
    );
}

function AttachmentDownloadButton({
    room,
    path,
    className,
}: {
    room?: RoomClient;
    path: string;
    className?: string;
}): ReactElement {
    const preview = normalizeAttachmentPath(path);
    const filename = filePreviewName(preview);
    return (
        <button
            type="button"
            className={cn(
                "inline-flex max-w-full items-center gap-2 rounded-md bg-muted/60 px-3 py-2 text-left shadow-xs transition-colors hover:bg-muted/80",
                className,
            )}
            onClick={() => {
                if (isInlineImageUrl(path) || isHttpUrl(path)) {
                    window.open(path, "_blank", "noopener,noreferrer");
                    return;
                }
                if (room == null) return;
                void room.storage.downloadUrl(preview).then((nextUrl) => {
                    window.open(nextUrl, "_blank", "noopener,noreferrer");
                });
            }}
        >
            <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
            <span className="truncate text-sm font-medium">{filename}</span>
            {room != null || isInlineImageUrl(path) || isHttpUrl(path) ? (
                <Download className="h-4 w-4 shrink-0 text-muted-foreground" />
            ) : (
                <span className="shrink-0 text-xs text-muted-foreground">Unavailable</span>
            )}
        </button>
    );
}

export interface ChatThreadPreviewProps {
    room?: RoomClient;
    path: string;
    className?: string;
}

export function ChatThreadPreview({ room, path, className }: ChatThreadPreviewProps): ReactElement {
    const normalizedPath = normalizeAttachmentPath(path);
    if (attachmentImagePath(path) != null) {
        return (
            <div
                className={cn(
                    "h-[312.5px] w-[312.5px] max-w-full overflow-hidden rounded-2xl bg-background",
                    className,
                )}
            >
                <ChatImageAttachment room={room} path={path} />
            </div>
        );
    }

    return <AttachmentDownloadButton room={room} path={normalizedPath} className={className} />;
}

function GeneratedImageView({ image }: { image: NonNullable<ChatThreadItem["image"]> }): ReactElement {
    const completedImages = image.images?.filter((entry) => entry.uri?.trim()) ?? [];
    if (completedImages.length > 0) {
        return (
            <div className="grid max-w-[85%] grid-cols-1 gap-3 sm:max-w-2xl sm:grid-cols-2">
                {completedImages.map((entry, index) => (
                    <button
                        key={`${entry.uri}:${index}`}
                        type="button"
                        className="overflow-hidden rounded-md shadow-xs transition-opacity hover:opacity-90"
                        onClick={() =>
                            entry.uri != null ? window.open(entry.uri, "_blank", "noopener,noreferrer") : undefined
                        }
                        title="Open generated image"
                    >
                        <img src={entry.uri} alt="Generated image" className="max-h-[312px] w-full object-contain" />
                    </button>
                ))}
            </div>
        );
    }

    if (image.uri) {
        return (
            <button
                type="button"
                className="max-w-[85%] overflow-hidden rounded-md shadow-xs transition-opacity hover:opacity-90 sm:max-w-2xl"
                onClick={() => window.open(image.uri, "_blank", "noopener,noreferrer")}
                title="Open generated image"
            >
                <img src={image.uri} alt="Generated image" className="max-h-[312px] max-w-full object-contain" />
            </button>
        );
    }

    return (
        <div className="flex h-[240px] w-[240px] items-center justify-center rounded-md border bg-background text-muted-foreground">
            <div className="flex max-w-full flex-col items-center gap-2 px-3 text-center text-xs">
                {image.status === "failed" ? <ImageOff className="h-5 w-5" /> : <Spinner className="h-5 w-5" />}
                <span>{image.statusDetail ?? (image.status === "failed" ? "Image failed" : "Generating image")}</span>
            </div>
        </div>
    );
}

function continuesMessageGroup(
    message: ChatThreadItem,
    previous: ChatThreadItem | null,
    userDisplayName?: string,
): boolean {
    const hasUserLabel = message.role === "user" && userDisplayName != null;
    return message.kind === "message" && previous?.kind === "message" &&
        message.role === previous.role && (hasUserLabel || message.authorName === previous.authorName) &&
        Math.abs(message.createdAt.getTime() - previous.createdAt.getTime()) < 5 * 60 * 1000;
}

function ThreadMessageView({
    room,
    message,
    previous,
    localParticipantName,
    agentName,
    chatFeedWidgetsByName,
    onSendMessage,
    forceHideHeader = false,
    userDisplayName,
    streaming,
}: {
    room?: RoomClient;
    message: ChatThreadItem;
    previous: ChatThreadItem | null;
    localParticipantName: string;
    agentName?: string;
    chatFeedWidgetsByName: ReadonlyMap<string, ChatFeedWidget>;
    onSendMessage?: (message: string) => void;
    forceHideHeader?: boolean;
    userDisplayName?: string;
    streaming: boolean;
}): ReactElement | null {
    if (message.kind === "error") {
        return <div className="px-6 py-1 text-center text-sm text-destructive">{message.text}</div>;
    }

    if (message.kind === "reasoning") {
        return <ReasoningTrace text={message.text} streaming={streaming} />;
    }

    if (message.kind === "event") {
        return <EventLine headline={message.text} state={message.state} failed={message.failed} />;
    }

    if (message.kind === "tool_call") {
        if (isShellTool(message)) {
            return (
                <ShellLine
                    command={message.command ?? message.text}
                    result={message.result}
                    stdout={message.stdout}
                    stderr={message.stderr}
                    argumentsText={message.argumentsText}
                    logs={message.logs}
                    title={message.failed === true ? "Terminal Error" : "Terminal"}
                    className={message.failed === true ? "border-destructive/40" : undefined}
                />
            );
        }

        const widget =
            message.toolkit === "client" && message.tool != null ? chatFeedWidgetsByName.get(message.tool) : undefined;

        if (widget != null) {
            const status: ToolCallStatus =
                message.failed === true || message.state === "failed"
                    ? "failed"
                    : message.state === "completed"
                      ? "completed"
                      : message.state === "in_progress"
                        ? "in_progress"
                        : "queued";

            return (
                <ChatFeedWidgetView
                    key={[message.id, status].join(":")}
                    widget={widget}
                    toolCall={{
                        status,
                        input: message.input ?? {},
                        output: message.output,
                        sendMessage: onSendMessage,
                    }}
                    fallback={<ToolCallLine message={message} />}
                />
            );
        }
        return <ToolCallLine message={message} />;
    }

    const mine = message.role === "user";
    const authorName = mine
        ? (userDisplayName ?? message.authorName ?? localParticipantName)
        : (message.authorName ?? displayParticipantName(agentName));
    const shouldShowHeader = !forceHideHeader && !continuesMessageGroup(message, previous, userDisplayName);

    return (
        <div
            className={cn("chat-message flex flex-col", mine ? "chat-message--user" : "chat-message--assistant")}
        >
            {shouldShowHeader ? (
                <div className={cn("flex w-full", mine ? "justify-end" : "justify-start")}>
                    <div className={cn("max-w-[85%] px-3", mine ? "text-right" : "text-left")}>
                        <div
                            className={cn(
                                "flex flex-wrap items-baseline gap-x-2 text-xs leading-5 text-muted-foreground",
                                mine ? "justify-end" : "justify-start",
                            )}
                        >
                            {authorName.trim() !== "" ? (
                                <span
                                    data-chat-author={mine ? "user" : "assistant"}
                                    className={cn(
                                        "chat-message__author text-sm font-semibold text-foreground",
                                        mine ? "chat-message__author--user" : "chat-message__author--assistant",
                                    )}
                                >
                                    {displayParticipantName(authorName)}
                                </span>
                            ) : null}
                            <MessageTimestamp date={message.createdAt} />
                        </div>
                    </div>
                </div>
            ) : null}

            {message.text.trim() !== "" ? (
                <div className={cn("chat-message__content flex w-full", mine ? "justify-end" : "justify-start")}>
                    <ChatBubble text={message.text} mine={mine} streaming={streaming} />
                </div>
            ) : null}

            {message.attachments.length > 0 ? (
                <div className={cn("mt-1.5 flex w-full", mine ? "justify-end" : "justify-start")}>
                    <div
                        className={cn(
                            "chat-message__attachments flex max-w-[85%] flex-wrap gap-3 px-1 sm:max-w-2xl",
                            mine ? "justify-end" : "justify-start",
                        )}
                    >
                        {message.attachments.map((attachment, index) => (
                            <AttachmentView
                                key={`${message.id}:attachment:${attachment}:${index}`}
                                room={room}
                                path={attachment}
                            />
                        ))}
                    </div>
                </div>
            ) : null}

            {message.image ? (
                <div className="flex w-full justify-start">
                    <GeneratedImageView image={message.image} />
                </div>
            ) : null}
        </div>
    );
}

function EmptyState({ title, description }: { title: string; description?: string }): ReactElement {
    return (
        <div className="mx-auto flex h-full max-w-2xl flex-col items-center justify-center px-6 py-20 text-center">
            <h2 className="text-4xl font-semibold tracking-tight text-foreground sm:text-5xl">{title}</h2>
            {description?.trim() ? (
                <p className="mt-3 max-w-xl text-sm leading-6 text-muted-foreground sm:text-base">{description}</p>
            ) : null}
        </div>
    );
}

function LoadingState(): ReactElement {
    return (
        <div className="h-full mx-auto flex max-w-2xl flex-col items-center justify-center px-6 py-20 text-muted-foreground">
            <Spinner size="lg" />
        </div>
    );
}

function ErrorBanner({ message, onRetry }: { message: string; onRetry?: () => void }): ReactElement {
    return (
        <div className="mx-auto flex w-full max-w-[912px] items-center justify-between gap-3 whitespace-pre-wrap rounded-md border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
            <span>{message}</span>
            {onRetry ? (
                <Button type="button" variant="outline" size="sm" onClick={onRetry}>
                    Retry restore
                </Button>
            ) : null}
        </div>
    );
}

function describeError(error: unknown): string {
    if (error instanceof Error && error.message.trim() !== "") {
        return error.message;
    }
    return String(error);
}

interface ParticipantAwareChatClient extends BaseChatClient {
    waitForAgentParticipant(options?: { waitKey?: string; signal?: AbortSignal; timeoutMs?: number }): Promise<unknown>;
}

function hasAgentParticipantWaiter(chatClient: BaseChatClient): chatClient is ParticipantAwareChatClient {
    return "waitForAgentParticipant" in chatClient && typeof chatClient.waitForAgentParticipant === "function";
}

const persistedEventsParticipantWaitTimeoutMs = 30_000;
const threadLoadTimeoutMs = 30_000;

function normalizeAgentAttachmentUrl(path: string): string | null {
    const trimmedPath = path.trim();
    if (trimmedPath === "") {
        return null;
    }
    try {
        const parsed = new URL(trimmedPath);
        if (parsed.protocol !== "") {
            return trimmedPath;
        }
    } catch {
        // Relative room storage paths are normalized below.
    }
    const roomPath = trimmedPath.startsWith("/") ? trimmedPath.slice(1) : trimmedPath;
    return roomPath === "" ? null : `room:///${roomPath}`;
}

interface ClientToolCallOverride {
    status: ToolCallStatus;
    output?: Content;
}

const handledClientToolRequests = new WeakMap<ChatThreadSession, Set<string>>();
const initializedClientToolSessions = new WeakSet<ChatThreadSession>();
const replayingClientToolSessions = new WeakSet<ChatThreadSession>();

function handledRequestsForSession(session: ChatThreadSession): Set<string> {
    const existing = handledClientToolRequests.get(session);
    if (existing != null) {
        return existing;
    }
    const created = new Set<string>();
    handledClientToolRequests.set(session, created);
    return created;
}

function clientToolCallKey(threadPath: string, itemId: string): string {
    return [threadPath, itemId].join("\u0000");
}

function processClientToolRequests({
    session,
    toolsByName,
    updateCall,
    executeRequests,
}: {
    session: ChatThreadSession;
    toolsByName: ReadonlyMap<string, Tool>;
    updateCall: (callKey: string, override: ClientToolCallOverride) => void;
    executeRequests: boolean;
}): void {
    if (toolsByName.size === 0) {
        return;
    }

    const requests = session.messages
        .map((event) => event.message)
        .filter(
            (message): message is InstanceType<typeof AgentClientToolCallRequested> =>
                message instanceof AgentClientToolCallRequested,
        )
        .filter((message) => message.toolkit === "client" && toolsByName.has(message.tool));

    const handledRequests = handledRequestsForSession(session);
    if (!initializedClientToolSessions.has(session)) {
        initializedClientToolSessions.add(session);
        if (session.isLoading || session.loadState.requestMessageId != null) {
            replayingClientToolSessions.add(session);
        }
    }

    if (!executeRequests) {
        return;
    }

    if (replayingClientToolSessions.has(session)) {
        if (session.isLoading) {
            return;
        }

        replayingClientToolSessions.delete(session);
        const completedRequestIds = new Set(
            buildChatThreadTimeline(session.messages)
                .items.filter(
                    (item) =>
                        item.kind === "tool_call" &&
                        item.toolkit === "client" &&
                        (item.state === "completed" || item.state === "failed"),
                )
                .map((item) => item.clientToolRequestId ?? item.id),
        );

        for (const request of requests) {
            if (completedRequestIds.has(request.requestId)) {
                handledRequests.add(request.requestId);
            }
        }
    }

    for (const request of requests) {
        if (handledRequests.has(request.requestId)) {
            continue;
        }
        const tool = toolsByName.get(request.tool);
        if (tool == null) {
            continue;
        }
        if (!session.claimClientToolCall(request.requestId)) {
            handledRequests.add(request.requestId);
            continue;
        }
        handledRequests.add(request.requestId);

        updateCall(clientToolCallKey(session.threadPath, request.requestId), {
            status: "in_progress",
        });

        void (async () => {
            let response: Content;
            let status: ToolCallStatus;

            try {
                response = await tool.execute(request.arguments);
                status = response instanceof ErrorContent ? "failed" : "completed";
            } catch (error) {
                response = new ErrorContent({ text: describeError(error) });
                status = "failed";
            }

            updateCall(clientToolCallKey(session.threadPath, request.requestId), {
                status,
                output: response,
            });

            try {
                await session.respondToClientToolCall({
                    turnId: request.turnId,
                    requestId: request.requestId,
                    response,
                });
                session.finishClientToolCall(request.requestId, { responseSent: true });
            } catch (error) {
                session.finishClientToolCall(request.requestId, {
                    responseSent: false,
                });
                updateCall(clientToolCallKey(session.threadPath, request.requestId), {
                    status: "failed",
                    output: new ErrorContent({ text: describeError(error) }),
                });
            }
        })();
    }
}

export function AgentThreadProvider({
    children,
    room,
    path,
    chatClient,
    disposeChatClient = false,
    agentName,
    emptyStateTitle = "Chat to get started",
    emptyStateDescription,
    clientToolkits,
    clientTools,
    chatFeedWidgets,
    collapseMessages = true,
    enableFileUpload = false,
    persistedEvents,
    deferLiveEvents = false,
    loadThread = true,
    injectPersistedEvents = false,
    composerDisabled: composerDisabledProp = false,
    closeThreadOnUnmount = false,
    onPersistedEventsInjectionStarted,
    onPersistedEventsInjected,
    onEventsChanged,
    onSubmissionStarted,
    onSubmissionFailed,
}: AgentThreadProviderProps): ReactElement {
    const [attachments, setAttachments] = useState<FileUpload[]>([]);
    const [composerValue, setComposerValue] = useState("");
    const [sendError, setSendError] = useState<string | null>(null);
    const [restorationError, setRestorationError] = useState<string | null>(null);
    const [restorationAttempt, setRestorationAttempt] = useState(0);
    const [version, setVersion] = useState(0);
    const [clientToolCallOverrides, setClientToolCallOverrides] = useState<Map<string, ClientToolCallOverride>>(
        () => new Map(),
    );
    const attachmentStatusVersion = useAttachmentStatusVersion(attachments);

    const sessionRef = useRef<ChatThreadSession | null>(null);
    const mountedRef = useRef(true);
    const persistedEventsRef = useRef(persistedEvents);
    persistedEventsRef.current = persistedEvents;
    const restoredPathRef = useRef<string | null>(null);
    const restorationReadyRef = useRef(!injectPersistedEvents);
    const pendingCloseRef = useRef<{
        session: ChatThreadSession;
        timer: ReturnType<typeof setTimeout>;
    } | null>(null);
    const ownsChatClient = chatClient == null;
    const activeChatClient = useMemo<BaseChatClient>(() => {
        if (chatClient != null) return chatClient;
        if (room != null) return new MessagingChatClient({ room, agentName });
        throw new Error("AgentThread requires either a room or a chat client.");
    }, [agentName, chatClient, room]);

    const resolvedClientToolkits = useMemo(
        () => resolveClientToolkitDescriptions(clientToolkits, chatFeedWidgets, clientTools),
        [chatFeedWidgets, clientToolkits, clientTools],
    );

    const chatFeedWidgetsByName = useMemo(
        () => new Map((chatFeedWidgets ?? []).map((widget) => [widget.name, widget])),
        [chatFeedWidgets],
    );

    const clientToolsByName = useMemo(
        () => new Map((clientTools ?? []).map((tool) => [tool.name, tool])),
        [clientTools],
    );

    const clientToolExecutorsByName = useMemo<ReadonlyMap<string, Tool>>(
        () =>
            new Map([
                ...(clientTools ?? []).map((tool) => [tool.name, tool] as const),
                ...(chatFeedWidgets ?? []).map((widget) => [widget.name, widget] as const),
            ]),
        [chatFeedWidgets, clientTools],
    );

    const updateClientToolCall = useCallback((callKey: string, override: ClientToolCallOverride) => {
        if (!mountedRef.current) {
            return;
        }
        setClientToolCallOverrides((current) => {
            const next = new Map(current);
            next.set(callKey, override);
            return next;
        });
    }, []);

    const localParticipantName =
        room == null ? (activeChatClient.localParticipantName() ?? "") : getParticipantName(room.localParticipant);
    const agentParticipant =
        activeChatClient.agentParticipant() ?? (room == null ? null : findAgentParticipant(room, agentName));

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    useEffect(() => {
        void activeChatClient.start();
        const handleChange = () => {
            setVersion((current) => current + 1);
        };
        activeChatClient.addListener(handleChange);
        return () => {
            activeChatClient.removeListener(handleChange);
            if (ownsChatClient || disposeChatClient) {
                void activeChatClient.stop();
            }
        };
    }, [activeChatClient, disposeChatClient, ownsChatClient]);

    useEffect(() => {
        restorationReadyRef.current = !loadThread && (!injectPersistedEvents || restoredPathRef.current === path);
        const session = activeChatClient.openThread(path, {
            load: loadThread,
            reloadIfOpen: loadThread && restorationAttempt > 0,
        });
        if (pendingCloseRef.current?.session === session) {
            clearTimeout(pendingCloseRef.current.timer);
            pendingCloseRef.current = null;
        }
        sessionRef.current = session;
        let threadLoadTimeout: ReturnType<typeof setTimeout> | null = null;
        let loadParticipantAbortController: AbortController | null = null;
        const clearThreadLoadTimeout = () => {
            if (threadLoadTimeout != null) {
                clearTimeout(threadLoadTimeout);
                threadLoadTimeout = null;
            }
        };
        const synchronizeThreadLoadState = () => {
            if (!loadThread) {
                return;
            }
            if (session.isLoading) {
                restorationReadyRef.current = false;
                if (activeChatClient.agentParticipant() == null && hasAgentParticipantWaiter(activeChatClient)) {
                    clearThreadLoadTimeout();
                    return;
                }
                if (threadLoadTimeout == null) {
                    threadLoadTimeout = setTimeout(() => {
                        threadLoadTimeout = null;
                        if (sessionRef.current !== session || !session.isLoading) {
                            return;
                        }
                        restorationReadyRef.current = false;
                        setRestorationError(
                            "Unable to restore conversation context: the server thread did not finish loading within 30 seconds.",
                        );
                        setVersion((current) => current + 1);
                    }, threadLoadTimeoutMs);
                }
                return;
            }

            clearThreadLoadTimeout();
            const loadError = session.loadState.error;
            if (loadError != null) {
                restorationReadyRef.current = false;
                if (activeChatClient.agentParticipant() == null && hasAgentParticipantWaiter(activeChatClient)) {
                    setRestorationError(null);
                    return;
                }
                setRestorationError(`Unable to restore conversation context: ${loadError}`);
                return;
            }
            restorationReadyRef.current = !injectPersistedEvents || restoredPathRef.current === path;
            setRestorationError(null);
        };
        const handleChange = () => {
            synchronizeThreadLoadState();
            processClientToolRequests({
                session,
                toolsByName: clientToolExecutorsByName,
                updateCall: updateClientToolCall,
                executeRequests: !deferLiveEvents && restorationReadyRef.current,
            });
            const latestMessage = session.messages[session.messages.length - 1]?.message;
            onEventsChanged?.(
                session.threadPath,
                mergeAgentMessageEvents(persistedEventsRef.current ?? [], session.messages),
                latestMessage ?? null,
            );
            setVersion((current) => current + 1);
        };
        session.addListener(handleChange);
        handleChange();

        if (loadThread && activeChatClient.agentParticipant() == null && hasAgentParticipantWaiter(activeChatClient)) {
            loadParticipantAbortController = new AbortController();
            const { signal } = loadParticipantAbortController;
            void (async () => {
                try {
                    await activeChatClient.waitForAgentParticipant({
                        waitKey: `thread-load:${path}:${restorationAttempt}:${uuidV4()}`,
                        signal,
                        timeoutMs: persistedEventsParticipantWaitTimeoutMs,
                    });
                    if (signal.aborted || sessionRef.current !== session) {
                        return;
                    }
                    if (session.loadState.error != null) {
                        setRestorationError(null);
                        activeChatClient.openThread(path, {
                            load: true,
                            reloadIfOpen: true,
                        });
                    }
                    handleChange();
                } catch (error) {
                    if (signal.aborted || sessionRef.current !== session) {
                        return;
                    }
                    restorationReadyRef.current = false;
                    setRestorationError(`Unable to restore conversation context: ${describeError(error)}`);
                    setVersion((current) => current + 1);
                }
            })();
        }

        let restorationAbortController: AbortController | null = null;
        const eventsToInject = persistedEventsRef.current;
        if (injectPersistedEvents && eventsToInject != null && restoredPathRef.current !== path) {
            restorationAbortController = new AbortController();
            const { signal } = restorationAbortController;
            setRestorationError(null);
            onPersistedEventsInjectionStarted?.();
            void (async () => {
                try {
                    await Promise.resolve();
                    if (signal.aborted || sessionRef.current !== session) {
                        return;
                    }
                    if (activeChatClient.agentParticipant() == null && hasAgentParticipantWaiter(activeChatClient)) {
                        await activeChatClient.waitForAgentParticipant({
                            waitKey: `persisted-events:${path}:${restorationAttempt}:${uuidV4()}`,
                            signal,
                            timeoutMs: persistedEventsParticipantWaitTimeoutMs,
                        });
                    }
                    if (signal.aborted || sessionRef.current !== session) {
                        return;
                    }
                    await session.injectMessages(eventsToInject.map((event) => event.message));
                    if (signal.aborted || sessionRef.current !== session) {
                        return;
                    }
                    restoredPathRef.current = path;
                    restorationReadyRef.current = true;
                    setRestorationError(null);
                    onPersistedEventsInjected?.(null);
                    handleChange();
                } catch (error) {
                    if (signal.aborted || sessionRef.current !== session) {
                        return;
                    }
                    if (restoredPathRef.current === path) {
                        restoredPathRef.current = null;
                    }
                    restorationReadyRef.current = false;
                    setRestorationError(`Unable to restore conversation context: ${describeError(error)}`);
                    onPersistedEventsInjected?.(error);
                    setVersion((current) => current + 1);
                }
            })();
        } else if (!injectPersistedEvents && !loadThread) {
            setRestorationError(null);
        }

        return () => {
            clearThreadLoadTimeout();
            loadParticipantAbortController?.abort();
            restorationAbortController?.abort();
            session.removeListener(handleChange);
            if (sessionRef.current === session) {
                sessionRef.current = null;
            }
            if (closeThreadOnUnmount) {
                const timer = setTimeout(() => {
                    if (pendingCloseRef.current?.timer === timer) {
                        pendingCloseRef.current = null;
                    }
                    if (sessionRef.current !== session) {
                        void session.close();
                    }
                }, 0);
                pendingCloseRef.current = { session, timer };
            }
        };
    }, [
        activeChatClient,
        clientToolExecutorsByName,
        closeThreadOnUnmount,
        deferLiveEvents,
        injectPersistedEvents,
        loadThread,
        onEventsChanged,
        onPersistedEventsInjectionStarted,
        onPersistedEventsInjected,
        path,
        restorationAttempt,
        updateClientToolCall,
    ]);

    const retryRestoration = useCallback(() => {
        restoredPathRef.current = null;
        restorationReadyRef.current = false;
        setRestorationError(null);
        setRestorationAttempt((current) => current + 1);
    }, []);

    const normalizedPath = path.trim();
    const session = sessionRef.current?.threadPath === normalizedPath ? sessionRef.current : null;

    const timeline = useMemo(() => {
        if (session == null) {
            return null;
        }
        if (deferLiveEvents) {
            return buildChatThreadTimeline(persistedEvents ?? []);
        }
        return persistedEvents == null
            ? buildChatThreadTimeline(session.messages, session.pendingInputs)
            : buildMergedChatThreadTimeline(persistedEvents, session.messages, session.pendingInputs);
    }, [deferLiveEvents, persistedEvents, session, version]);

    const timelineItems = useMemo(
        () =>
            (timeline?.items ?? []).map((item) => {
                const override =
                    session == null
                        ? undefined
                        : clientToolCallOverrides.get(
                              clientToolCallKey(session.threadPath, item.clientToolRequestId ?? item.id),
                          );

                if (
                    override == null ||
                    item.kind !== "tool_call" ||
                    item.state === "completed" ||
                    item.state === "failed"
                ) {
                    return item;
                }

                return {
                    ...item,
                    state: override.status,
                    failed: override.status === "failed",
                    output: override.output ?? item.output,
                };
            }),
        [clientToolCallOverrides, session, timeline],
    );

    const showThreadLoading = (deferLiveEvents || session === null || session.isLoading) && timelineItems.length === 0;
    const feedTimelineItems = useMemo(
        () =>
            timelineItems.filter(
                (item) =>
                    !(
                        item.kind === "tool_call" &&
                        item.toolkit === "client" &&
                        item.tool != null &&
                        clientToolsByName.has(item.tool)
                    ),
            ),
        [clientToolsByName, timelineItems],
    );
    const renderedItems = useMemo(
        () => (collapseMessages ? groupThreadItems(feedTimelineItems, chatFeedWidgetsByName) : feedTimelineItems),
        [chatFeedWidgetsByName, collapseMessages, feedTimelineItems],
    );

    const status = useMemo(() => {
        if (session == null) return null;
        let current: InstanceType<typeof AgentThreadStatus> | null = null;
        for (const event of session.messages) {
            const message = event.message;
            if (message instanceof AgentThreadStatus) {
                current = stringValue(message.status) == null ? null : message;
                continue;
            }
            if (message instanceof TurnStarted || message instanceof TurnEnded) {
                const statusTurnId = stringValue(current?.turnId);
                const messageTurnId = stringValue(message.turnId);
                if (statusTurnId == null || statusTurnId === messageTurnId) current = null;
            }
        }
        return current;
    }, [session, version]);

    const usage = timeline?.usage ?? null;
    const statusText = status?.status?.trim() || null;
    const turnId = stringValue(status?.turnId);
    const interruptibleTurnId = useMemo(() => {
        let active: string | null = null;

        for (const event of session?.messages ?? []) {
            if (event.message instanceof TurnStarted) {
                active = event.message.turnId;
            }

            if (event.message instanceof TurnEnded && event.message.turnId === active) {
                active = null;
            }
        }

        return active ?? turnId;
    }, [session, version, turnId]);
    const canInterruptActiveTurn = interruptibleTurnId != null && (agentParticipant != null || chatClient != null);
    const renderedItemsNewestFirst = useMemo(() => [...renderedItems].reverse(), [renderedItems]);
    const firstRenderedItemId = renderedItems[0]?.id;
    const previousItemById = useMemo(() => {
        const previousById = new Map<string, ChatThreadItem | null>();
        renderedItems.forEach((item, index) => {
            previousById.set(item.id, previousMessageItem(renderedItems, index));
        });
        return previousById;
    }, [renderedItems]);

    const selectAttachments = useCallback(
        (files: File[]) => {
            if (room == null) return;
            const nextAttachments = files.map(
                (file) =>
                    new MeshagentFileUpload(room, `uploaded-files/${file.name}`, fileToAsyncIterable(file), file.size),
            );
            setAttachments((current) => [...current, ...nextAttachments]);
        },
        [room],
    );

    const handleSend = useCallback(
        async (message: ChatMessage) => {
            if (message.text.trim() === "" && message.attachments.length === 0) {
                return;
            }
            if (!agentParticipant && chatClient == null) {
                setSendError("This thread requires an online agent that supports agent messages.");
                return;
            }
            const openSession = sessionRef.current;
            if (openSession === null) {
                setSendError("No thread session is open.");
                return;
            }

            const normalizedAttachments = message.attachments
                .map(normalizeAgentAttachmentUrl)
                .filter((attachment): attachment is string => attachment !== null);

            const steeringTurnId = status?.mode === "steerable" && turnId != null ? turnId : undefined;

            onSubmissionStarted?.(message, steeringTurnId);

            try {
                await openSession.sendText({
                    messageId: message.id,
                    text: message.text,
                    attachments: normalizedAttachments.map((url) => new AgentFileContent({ url })),
                    turnId,
                    steer: status?.mode === "steerable" && turnId != null,
                    senderName: localParticipantName.trim() || undefined,
                    clientToolkits: resolvedClientToolkits,
                });

                setSendError(null);
                setVersion((current) => current + 1);
            } catch (error) {
                onSubmissionFailed?.(message, error);
                setSendError(describeError(error));
            }
        },
        [
            agentParticipant,
            chatClient,
            resolvedClientToolkits,
            localParticipantName,
            status?.mode,
            turnId,
            onSubmissionStarted,
            onSubmissionFailed,
        ],
    );

    const composerDisabled =
        composerDisabledProp ||
        (loadThread && !restorationReadyRef.current) ||
        (injectPersistedEvents && restoredPathRef.current !== path) ||
        (agentParticipant == null && chatClient == null);
    const allAttachmentsUploaded = useMemo(
        () => attachments.every((attachment) => attachment.status === UploadStatus.Completed),
        [attachmentStatusVersion, attachments],
    );
    const canSubmit =
        !composerDisabled && (composerValue.trim() !== "" || attachments.length > 0) && allAttachmentsUploaded;
    const handleComposerSubmit = useCallback(
        (message: ChatMessage) => {
            if (!canSubmit) {
                return;
            }

            void handleSend(message);
            setComposerValue("");
            setAttachments([]);
        },
        [canSubmit, handleSend],
    );
    const submitDraft = useCallback(() => {
        handleComposerSubmit(
            new ChatMessage({
                id: uuidV4(),
                text: composerValue.trim(),
                attachments: attachments.map((attachment) => attachment.path),
            }),
        );
    }, [attachments, composerValue, handleComposerSubmit]);
    const handleWidgetMessage = useCallback(
        (message: string) => {
            const text = message.trim();
            if (text === "" || composerDisabled) {
                return;
            }
            void handleSend(
                new ChatMessage({
                    id: uuidV4(),
                    text,
                }),
            );
        },
        [composerDisabled, handleSend],
    );

    const cancelTurn = useCallback(async () => {
        const openSession = sessionRef.current;
        if (openSession === null || interruptibleTurnId == null) {
            return;
        }

        await openSession.interruptTurn(interruptibleTurnId);
    }, [interruptibleTurnId]);

    return (
        <AgentThreadContext.Provider
            value={{
                room,
                agentName,
                emptyStateTitle,
                emptyStateDescription,
                chatFeedWidgetsByName,
                timelineItems,
                renderedItemsNewestFirst,
                firstRenderedItemId,
                previousItemById,
                showThreadLoading,
                localParticipantName,
                status,
                statusText,
                activeTurnId: interruptibleTurnId,
                canInterruptActiveTurn,
                restorationError,
                retryRestoration,
                handleWidgetMessage,
                cancelTurn,
                sendError,
                composerDisabled,
                composerValue,
                setComposerValue,
                canSubmit,
                handleComposerSubmit,
                submitDraft,
                attachments,
                setAttachments,
                selectAttachments,
                enableFileUpload: enableFileUpload && room != null,
                inputAvailable: agentParticipant != null || chatClient != null,
                usage,
            }}
        >
            {children}
        </AgentThreadContext.Provider>
    );
}

function useAgentThreadContext(componentName: string): AgentThreadContextValue {
    const context = useContext(AgentThreadContext);
    if (context == null) {
        throw new Error(`${componentName} must be rendered inside AgentThreadProvider.`);
    }
    return context;
}

export interface AgentThreadFeedState {
    /** Visible feed items in chronological order, including grouped tool calls. */
    items: readonly ChatThreadItem[];
}

export function useAgentThreadFeedState(): AgentThreadFeedState {
    const { renderedItemsNewestFirst } = useAgentThreadContext("useAgentThreadFeedState");
    return useMemo(() => ({ items: [...renderedItemsNewestFirst].reverse() }), [renderedItemsNewestFirst]);
}

/** Controls for application-owned turn status presentations. */
export function useAgentThreadStatus() {
    const { canInterruptActiveTurn, cancelTurn } = useAgentThreadContext("useAgentThreadStatus");

    return { canInterrupt: canInterruptActiveTurn, interrupt: cancelTurn };
}

function AgentProcessingSlot({
    statusText,
    status,
    onCancel,
}: {
    statusText: string | null;
    status: AgentThreadStatus | null;
    onCancel?: () => void;
}): ReactElement {
    const active = statusText != null;
    const [visible, setVisible] = useState(false);
    const [lastStatus, setLastStatus] = useState<{ text: string; details: AgentThreadStatus | null } | null>(null);

    useEffect(() => {
        if (statusText != null) setLastStatus({ text: statusText, details: status });
    }, [statusText, status]);

    useEffect(() => {
        if (active) {
            const frame = window.requestAnimationFrame(() => setVisible(true));
            return () => window.cancelAnimationFrame(frame);
        }

        const collapse = window.setTimeout(() => setVisible(false), 500);
        const clear = window.setTimeout(() => setLastStatus(null), 1500);
        return () => {
            window.clearTimeout(collapse);
            window.clearTimeout(clear);
        };
    }, [active]);

    const text = statusText ?? lastStatus?.text;
    const details = active ? status : lastStatus?.details;
    const startedAt = useMemo(() => dateFromString(details?.startedAt), [details?.startedAt]);
    const canCancel = active && onCancel != null && !/^cancell?ing\b/i.test(text ?? "");
    return (
        <div className="chat-processing-slot mx-auto w-full max-w-[912px] shrink-0" data-visible={visible}>
            <div className="min-h-0 overflow-hidden px-6" inert={!visible || !active}>
                {text ? (
                    <ChatTypingIndicator
                        typing={false}
                        thinking={false}
                        statusText={text}
                        startedAt={startedAt}
                        totalBytes={details?.totalBytes}
                        linesAdded={details?.linesAdded}
                        linesRemoved={details?.linesRemoved}
                        onCancel={onCancel}
                        showCancelButton={details?.mode != null}
                        cancelEnabled={canCancel}
                    />
                ) : null}
            </div>
        </div>
    );
}

export interface AgentThreadFeedProps {
    /** Presentation-only label for user messages; does not change participant identity. */
    userDisplayName?: string;
    /** Show the built-in progress row and animate its reserved space. Defaults to true. */
    showStatusIndicator?: boolean;
    /** Renders application-owned content after a visible feed item without sending it to the agent. */
    renderAfterItem?: (item: ChatThreadItem) => ReactNode;
    /** Renders local content before the oldest item, or in place of the empty state. */
    renderUnanchored?: () => ReactNode;
}

export function AgentThreadFeed({
    renderAfterItem,
    renderUnanchored,
    showStatusIndicator = true,
    userDisplayName,
}: AgentThreadFeedProps = {}): ReactElement {
    const {
        room,
        agentName,
        emptyStateTitle,
        emptyStateDescription,
        chatFeedWidgetsByName,
        renderedItemsNewestFirst,
        firstRenderedItemId,
        previousItemById,
        showThreadLoading,
        localParticipantName,
        status,
        statusText,
        activeTurnId,
        canInterruptActiveTurn,
        restorationError,
        retryRestoration,
        handleWidgetMessage,
        cancelTurn,
    } = useAgentThreadContext("AgentThreadFeed");
    const unanchoredContent = renderUnanchored?.();
    const hasUnanchoredContent = Children.toArray(unanchoredContent).length > 0;

    return (
        <>
            <div className="relative flex h-full min-h-0 flex-1 flex-col">
                {showThreadLoading ? (
                    <div className="min-h-0 flex-1 overflow-hidden">
                        <LoadingState />
                    </div>
                ) : renderedItemsNewestFirst.length === 0 ? (
                    hasUnanchoredContent ? (
                        <div className="min-h-0 flex-1 overflow-y-auto">
                            <div className="mx-auto w-full max-w-[912px] px-4 py-3">{unanchoredContent}</div>
                        </div>
                    ) : (
                        <div className="min-h-0 flex-1 overflow-hidden">
                            <EmptyState title={emptyStateTitle} description={emptyStateDescription} />
                        </div>
                    )
                ) : (
                    <ThreadMessageClock>
                        <ChatScroller
                            bottomThresholdPx={24}
                            className="flex-1 overflow-x-hidden"
                            currentUserId="user"
                            getMessageAuthorId={(item) => item.role}
                            messages={renderedItemsNewestFirst}
                            renderMessage={(item) => {
                                const previous = previousItemById.get(item.id) ?? null;
                                const startsMessageGroup = item.kind === "message" && previous?.kind === "message" &&
                                    !continuesMessageGroup(item, previous, userDisplayName);
                                return (
                                    <div
                                        className={cn(
                                            "chat-scroll__message-content mx-auto w-full max-w-[912px] px-1",
                                            item.id === firstRenderedItemId ? "pt-3" : startsMessageGroup ? "pt-1.5" : "pt-0.5",
                                        )}
                                    >
                                        {item.id === firstRenderedItemId ? unanchoredContent : null}
                                        <ThreadMessageView
                                            room={room}
                                            message={item}
                                            userDisplayName={userDisplayName}
                                            previous={previous}
                                            localParticipantName={localParticipantName}
                                            agentName={agentName}
                                            chatFeedWidgetsByName={chatFeedWidgetsByName}
                                            onSendMessage={handleWidgetMessage}
                                            streaming={activeTurnId != null && item.turnId === activeTurnId}
                                        />
                                        {renderAfterItem?.(item)}
                                    </div>
                                );
                            }}
                        />
                    </ThreadMessageClock>
                )}

                {showStatusIndicator ? (
                    <AgentProcessingSlot
                        statusText={statusText ?? (activeTurnId != null ? "Thinking" : null)}
                        status={status}
                        onCancel={canInterruptActiveTurn ? cancelTurn : undefined}
                    />
                ) : null}
            </div>

            {restorationError ? (
                <div className="px-4 pb-2">
                    <ErrorBanner message={restorationError} onRetry={retryRestoration} />
                </div>
            ) : null}
        </>
    );
}

export interface AgentThreadInputProps
    extends Pick<ChatInputProps, "className" | "inputRowClassName" | "textareaClassName" | "leadingButton"> {
    showSubmitButton?: boolean;
    submitButtonComponent?: ChatInputProps["submitButtonComponent"];
}

export function AgentThreadInput({
    className,
    inputRowClassName,
    textareaClassName,
    leadingButton,
    showSubmitButton = true,
    submitButtonComponent,
}: AgentThreadInputProps = {}): ReactElement {
    const {
        agentName,
        sendError,
        composerDisabled,
        composerValue,
        setComposerValue,
        handleComposerSubmit,
        attachments,
        setAttachments,
        selectAttachments,
        enableFileUpload,
        inputAvailable,
        usage,
    } = useAgentThreadContext("AgentThreadInput");

    return (
        <>
            {sendError ? (
                <div className="px-4 pb-2">
                    <ErrorBanner message={sendError} />
                </div>
            ) : null}

            <div className="flex flex-col gap-1">
                <ChatInput
                    className={className}
                    inputRowClassName={inputRowClassName}
                    textareaClassName={textareaClassName}
                    leadingButton={leadingButton}
                    onSubmit={handleComposerSubmit}
                    attachments={attachments}
                    onFilesSelected={selectAttachments}
                    setAttachments={setAttachments}
                    enableFileUpload={enableFileUpload}
                    disabled={composerDisabled}
                    clearOnSubmit={false}
                    value={composerValue}
                    onValueChange={setComposerValue}
                    showSubmitButton={showSubmitButton}
                    submitButtonComponent={submitButtonComponent}
                    placeholder={inputAvailable ? "Type a message" : `Waiting for ${displayParticipantName(agentName)}`}
                />
            </div>
        </>
    );
}

export interface AgentThreadSubmitButtonProps {
    className?: string;
    icon?: ReactNode;
    title?: string;
    ariaLabel?: string;
}

export function AgentThreadSubmitButton({
    className,
    icon,
    title,
    ariaLabel,
}: AgentThreadSubmitButtonProps = {}): ReactElement {
    const { canSubmit, submitDraft } = useAgentThreadContext("AgentThreadSubmitButton");

    return (
        <ComposerActionButton
            className={className}
            disabled={!canSubmit}
            onClick={submitDraft}
            icon={icon}
            title={title}
            ariaLabel={ariaLabel}
        />
    );
}

export function AgentThread(props: AgentThreadProps): ReactElement {
    return (
        <AgentThreadProvider {...props}>
            <div className="flex h-full min-h-0 flex-1 flex-col">
                <AgentThreadFeed />
                <AgentThreadInput />
            </div>
        </AgentThreadProvider>
    );
}

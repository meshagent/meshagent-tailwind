import {
    AgentMessageEvent,
    AgentTextContentDelta,
    AgentThreadStatus,
    BaseChatClient,
    ThreadLoaded,
    TurnEnded,
    TurnStart,
    TurnStarted,
} from "@meshagent/meshagent-agents";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { AgentThreadFeed, AgentThreadInput, AgentThreadProvider } from "../../src/chat/agent-thread.js";
import { ChatInput } from "../../src/chat/chat-input.js";
import { PrismSyntaxHighlighter, SyntaxHighlightingProvider } from "../../src/syntax-highlighting/index.js";
import "../../dist/index.css";

class StylingChatClient extends BaseChatClient {
    override async sendAgentMessage(): Promise<void> {}
}

afterEach(cleanup);

it("marks composer focus with its border without an outer outline", () => {
    const view = render(
        <ChatInput
            attachments={[]}
            autoFocus={false}
            onFilesSelected={() => {}}
            setAttachments={() => {}}
            onSubmit={() => {}}
        />,
    );
    const input = view.getByRole("textbox");
    const composer = input.closest(".chat-composer")!;
    const idleBorder = getComputedStyle(composer).borderColor;

    input.focus();

    expect(getComputedStyle(composer).borderColor).not.toBe(idleBorder);
    expect(getComputedStyle(composer).outlineStyle).toBe("none");
    expect(getComputedStyle(input).outlineStyle).toBe("none");
});

it("streams Markdown in place above the animated processing row", async () => {
    const client = new StylingChatClient();
    const threadId = "streaming";
    const turnId = "turn";
    const view = render(
        <div style={{ display: "flex", flexDirection: "column", height: 350, width: 340 }}>
            <AgentThreadProvider path={threadId} chatClient={client}>
                <AgentThreadFeed />
                <AgentThreadInput />
            </AgentThreadProvider>
        </div>,
    );
    const slot = view.container.querySelector<HTMLElement>(".chat-processing-slot")!;
    expect(slot.offsetHeight).toBe(0);
    const delta = (text: string) => new AgentTextContentDelta({ threadId, turnId, itemId: "answer", text });

    await act(async () => {
        client.handleAgentMessage(new ThreadLoaded({ threadId }));
        client.handleAgentMessage(new TurnStarted({ threadId, turnId, sourceMessageId: "input" }));
        client.handleAgentMessage(new AgentThreadStatus({ threadId, turnId, status: "Writing", mode: "steerable" }));
        client.handleAgentMessage(delta("First paragraph.\n\n**Partial"));
    });

    const paragraph = await view.findByText("First paragraph.");
    const partial = (await view.findByText("Partial")).closest("strong");
    expect(partial).not.toBeNull();
    const timestamp = view.container.querySelector("time")!;
    const createdAt = timestamp.dateTime;
    expect(timestamp.textContent).toBe("just now");
    expect(Number.isFinite(Date.parse(createdAt))).toBe(true);
    await waitFor(() => expect(slot.offsetHeight).toBeGreaterThan(0));
    const scroll = view.container.querySelector(".chat-scroll")!;
    expect(scroll.getBoundingClientRect().bottom).toBeLessThanOrEqual(slot.getBoundingClientRect().top + 1);
    const bubble = paragraph.closest(".chat-message__bubble")!;
    expect(slot.getBoundingClientRect().top - bubble.getBoundingClientRect().bottom).toBeLessThanOrEqual(8);
    const spinner = slot.querySelector(".chat-processing-spinner")!;
    expect(getComputedStyle(spinner).animationName).toContain("chat-processing-spin");

    await act(async () => {
        client.handleAgentMessage(delta(" Markdown**\n\n```javascript\nconst count = 1;\n```"));
        client.handleAgentMessage(new TurnEnded({ threadId, turnId }));
    });

    expect((await view.findByText("Partial Markdown")).closest("strong")).toBe(partial);
    expect(view.getByText("First paragraph.")).toBe(paragraph);
    expect(view.getByText("const count = 1;").closest("pre code")).not.toBeNull();
    expect(view.container.querySelector("time")?.dateTime).toBe(createdAt);
    expect(slot.dataset.visible).toBe("true");
    await waitFor(() => expect(slot.dataset.visible).toBe("false"));
    await waitFor(() => expect(slot.offsetHeight).toBe(0), { timeout: 2000 });
});

it("colors code only inside a configured syntax highlighting provider", async () => {
    const threadId = "syntax";
    const client = new StylingChatClient();
    const events = [new AgentMessageEvent({
        createdAt: new Date(),
        message: new AgentTextContentDelta({
            threadId,
            turnId: "turn",
            itemId: "answer",
            text: "```javascript\nconst count = 1;\n```",
        }),
    })];
    const feed = (
        <AgentThreadProvider path={threadId} chatClient={client} persistedEvents={events} loadThread={false}>
            <AgentThreadFeed />
        </AgentThreadProvider>
    );
    const view = render(
        <>
            <div data-testid="plain">{feed}</div>
            <div data-testid="highlighted">
                <SyntaxHighlightingProvider highlighter={PrismSyntaxHighlighter}>
                    {feed}
                </SyntaxHighlightingProvider>
            </div>
        </>,
    );

    const plain = within(view.getByTestId("plain"));
    const highlighted = within(view.getByTestId("highlighted"));
    expect(await plain.findByText("const count = 1;")).toBeTruthy();
    expect(await highlighted.findByText("const", { selector: "pre code span" })).toBeTruthy();
    expect(plain.queryByText("const", { selector: "pre code span" })).toBeNull();
});

it("allows scoped ordinary CSS to override built defaults without leaking to another chat", async () => {
    const events = [
        new TurnStart({
            threadId: "styles",
            messageId: "user",
            content: [{ type: "text", text: "Hello" }],
        }),
        new AgentTextContentDelta({
            threadId: "styles",
            turnId: "turn",
            itemId: "answer",
            text: "Welcome",
        }),
    ].map((message) => new AgentMessageEvent({ message, createdAt: new Date() }));
    const client = new StylingChatClient();
    const view = render(
        <>
            <style>{`.plugin-chat .chat-message__bubble--user { padding: 19px; margin-top: 11px; font-family: monospace; font-size: 21px; line-height: 31px; background: rgb(1, 2, 3); color: rgb(250, 251, 252); }
.plugin-chat .chat-composer__input { padding: 17px; font-family: monospace; color: rgb(4, 5, 6); }`}</style>
            {["plugin-chat", "default-chat"].map((className) => (
                <div key={className} className={className} style={{ height: 600 }}>
                    <AgentThreadProvider path="styles" chatClient={client} persistedEvents={events} loadThread={false}>
                        <AgentThreadFeed />
                        <AgentThreadInput />
                    </AgentThreadProvider>
                </div>
            ))}
        </>,
    );

    await waitFor(() => {
        const bubble = view.container.querySelector(".plugin-chat .chat-message__bubble--user");
        const input = view.container.querySelector(".plugin-chat .chat-composer__input");
        const original = view.container.querySelector(".default-chat .chat-message__bubble--user");

        expect(bubble).not.toBeNull();
        expect(input).not.toBeNull();
        expect(original).not.toBeNull();

        if (!bubble || !input || !original) {
            throw new Error("Expected chat styling surfaces");
        }

        expect(getComputedStyle(bubble).paddingTop).toBe("19px");
        expect(getComputedStyle(bubble).marginTop).toBe("11px");
        expect(getComputedStyle(bubble).fontFamily).toBe("monospace");
        expect(getComputedStyle(bubble).fontSize).toBe("21px");
        expect(getComputedStyle(bubble).lineHeight).toBe("31px");
        expect(getComputedStyle(bubble).backgroundColor).toBe("rgb(1, 2, 3)");
        expect(getComputedStyle(bubble).color).toBe("rgb(250, 251, 252)");
        expect(getComputedStyle(input).paddingTop).toBe("17px");
        expect(getComputedStyle(input).fontFamily).toBe("monospace");
        expect(getComputedStyle(input).color).toBe("rgb(4, 5, 6)");
        expect(getComputedStyle(original).paddingTop).toBe("8px");
        expect(getComputedStyle(original).fontSize).toBe("15px");
    });
});

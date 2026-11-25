import { AgentMessageEvent, AgentTextContentDelta, BaseChatClient, TurnStart } from "@meshagent/meshagent-agents";
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { AgentThreadFeed, AgentThreadInput, AgentThreadProvider } from "../../src/chat/agent-thread.js";
import "../../dist/index.css";

class StylingChatClient extends BaseChatClient {
    override async sendAgentMessage(): Promise<void> {}
}

afterEach(cleanup);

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
        expect(getComputedStyle(original).paddingTop).toBe("12px");
        expect(getComputedStyle(original).fontSize).toBe("14px");
    });
});

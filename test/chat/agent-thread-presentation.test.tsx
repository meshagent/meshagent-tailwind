import {
    type AgentMessage,
    AgentMessageEvent,
    AgentTextContentDelta,
    BaseChatClient,
    ThreadLoaded,
    TurnStart,
    TurnStartAccepted,
} from "@meshagent/meshagent-agents";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
    AgentThreadFeed,
    AgentThreadInput,
    AgentThreadProvider,
    ReasoningTrace,
    useAgentThreadFeedState,
} from "../../src/chat/agent-thread.js";

const threadId = "thread-presentation";

class TestChatClient extends BaseChatClient {
    sent: AgentMessage[] = [];

    override localParticipantName(): string {
        return "Local user";
    }

    override async sendAgentMessage(message: AgentMessage): Promise<void> {
        this.sent.push(message);
    }
}

function FeedAuthors() {
    const { items } = useAgentThreadFeedState();

    return <output data-testid="authors">{JSON.stringify(items.map((item) => item.authorName))}</output>;
}

afterEach(cleanup);

describe("AgentThreadFeed presentation", () => {
    it("exposes reasoning hooks and preserves caller classes", () => {
        const view = render(<ReasoningTrace text="Thinking" className="client-reasoning" />);

        expect(
            view.container.querySelector(".chat-message__reasoning.chat-message__markdown.client-reasoning")
                ?.textContent,
        ).toBe("Thinking");
    });
    it.each([
        { label: undefined, expected: ["Saved user", "Other user", "Local user"] },
        { label: "me", expected: ["me"] },
        { label: "", expected: [] },
    ])("renders restored user labels and groups headers with label $label", async ({ label, expected }) => {
        const client = new TestChatClient();
        const messages = [
            ...["Saved user", "Other user", undefined].map(
                (senderName, index) =>
                    new TurnStart({
                        threadId,
                        messageId: `user-${index}`,
                        senderName,
                        content: [{ type: "text", text: `User message ${index}` }],
                    }),
            ),
            new AgentTextContentDelta({
                threadId,
                turnId: "turn",
                itemId: "answer",
                text: "Assistant answer",
            }),
        ];
        const persistedEvents = messages.map(
            (message, index) =>
                new AgentMessageEvent({
                    message,
                    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)),
                }),
        );
        const view = render(
            <AgentThreadProvider
                path={threadId}
                chatClient={client}
                agentName="Helpful agent"
                persistedEvents={persistedEvents}
                loadThread={false}
            >
                <AgentThreadFeed userDisplayName={label} />
                <FeedAuthors />
            </AgentThreadProvider>,
        );

        await screen.findByText("Assistant answer");
        expect(
            Array.from(view.container.querySelectorAll('[data-chat-author="user"]'), (node) => node.textContent),
        ).toEqual(expected);
        expect(view.container.querySelector('[data-chat-author="assistant"]')?.textContent).toBe("Helpful agent");
        expect(view.container.querySelectorAll('[data-chat-bubble="user"]')).toHaveLength(3);
        expect(view.container.querySelector('[data-chat-bubble="assistant"]')?.textContent).toBe("Assistant answer");
        expect(screen.getByTestId("authors").textContent).toBe(
            JSON.stringify(["Saved user", "Other user", null, null]),
        );
        expect(
            view.container.querySelectorAll(
                ".chat-message--user .chat-message__content .chat-message__bubble--user.chat-message__markdown",
            ),
        ).toHaveLength(3);
        expect(
            view.container.querySelector(".chat-message--assistant .chat-message__bubble--assistant")?.textContent,
        ).toBe("Assistant answer");
        expect(view.container.querySelectorAll(".chat-message__author--user")).toHaveLength(expected.length);
        expect(view.container.querySelector(".chat-message__author--assistant")?.textContent).toBe("Helpful agent");
        expect(
            view.container.querySelectorAll(".chat-scroll__message--own > .chat-scroll__message-content"),
        ).toHaveLength(3);
        expect(
            view.container.querySelector(".chat-scroll__message--other > .chat-scroll__message-content")
                ?.textContent,
        ).toContain("Assistant answer");
        expect(messages[0].senderName).toBe("Saved user");
    });

    it("keeps the label through optimistic submission and acceptance without changing sender identity", async () => {
        const client = new TestChatClient();
        const view = render(
            <AgentThreadProvider path={threadId} chatClient={client}>
                <AgentThreadFeed userDisplayName="me" />
                <AgentThreadInput />
                <FeedAuthors />
            </AgentThreadProvider>,
        );
        let submitted: TurnStart | undefined;

        await act(async () => {
            client.handleAgentMessage(new ThreadLoaded({ threadId }));
        });
        fireEvent.change(screen.getByPlaceholderText("Type a message"), {
            target: { value: "Hello" },
        });
        fireEvent.click(screen.getByRole("button", { name: "Send" }));
        await waitFor(() => {
            submitted = client.sent.find((message): message is TurnStart => message instanceof TurnStart);
            expect(submitted).toBeDefined();
        });
        expect(view.container.querySelector('[data-chat-author="user"]')?.textContent).toBe("me");
        expect(view.container.querySelector(".chat-message--user .chat-message__bubble--user")?.textContent).toBe(
            "Hello",
        );
        expect(submitted?.senderName).toBe("Local user");
        expect(screen.getByTestId("authors").textContent).toBe(JSON.stringify(["Local user"]));

        await act(async () => {
            if (submitted == null) {
                throw new Error("Expected a submitted turn");
            }

            client.handleAgentMessage(
                new TurnStartAccepted({
                    threadId,
                    sourceMessageId: submitted.messageId,
                    turnId: "accepted-turn",
                    senderName: "Local user",
                    content: [{ type: "text", text: "Hello" }],
                }),
            );
        });
        expect(screen.getByTestId("authors").textContent).toBe(JSON.stringify(["Local user"]));
        expect(view.container.querySelector('[data-chat-author="user"]')?.textContent).toBe("me");
        expect(view.container.querySelectorAll(".chat-message__bubble--user")).toHaveLength(1);
        await act(async () => {
            client.handleAgentMessage(
                new AgentTextContentDelta({
                    threadId,
                    turnId: "accepted-turn",
                    itemId: "answer",
                    text: "Streamed answer",
                }),
            );
        });
        await waitFor(() => {
            expect(
                view.container.querySelector(
                    ".chat-message--assistant .chat-message__bubble--assistant.chat-message__markdown",
                )?.textContent,
            ).toBe("Streamed answer");
        });
    });
});

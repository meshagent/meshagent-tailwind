# [Meshagent](https://www.meshagent.com)

## MeshAgent Typescript SDK

See an example: https://github.com/meshagent/meshagent-tailwind/tree/main/example

MeshAgent is your platform to create, deploy, and manage AI agents collaboratively and at scale, securely and in real time. 

MeshAgent removes the infrastructure headaches of building and shipping AI Agents. It spins up secure, real-time "Rooms" that connect humans, agents, and shared context -- letting you launch, share, and refine agents in hours instead of weeks.

---

**Documentation**: [docs.meshagent.com](https://docs.meshagent.com/)

**Website**: [www.meshagent.com](https://www.meshagent.com/)

**MeshAgent Studio**: [studio.meshagent.com](https://studio.meshagent.com/)

---

## Why MeshAgent? 

- **Real-time multi-user "Rooms" for true human-AI teamwork**: Secure workspaces, "Rooms", automatically spin-up when someone joins, tracking presence, chat, documents, and agent activity, and disappear when everyone leaves -- so people and agents stay in sync. 

- **Accelerated feedback loop and shortened development cycle**: Invite a colleague or stakeholder into the MeshAgent Studio Room so they can see, hear, and interact with your agent immediately -- letting you demo, gather feedback, and iterate on the agent on the same day.

- **Shareable links that showcase your agent**: After you deploy an agent, MeshAgent provides you a URL so colleagues or customers can jump straight into the Room, try the agent, and give feedback -- no code checkout, IDE, or GPU required. 

- **Reusable and extensibly agent tools**: MeshAgent ships prebuilt, reusable toolkits for common Room interactions (e.g., file and document handling, media generation, dynamic UI interactions) and high-demand tasks (e.g., web search or document-to-Markdown conversion). Support for custom tools and the Model Context Protocol (MCP) enables you to seamlessly integrate any MCP-compatible service into a Room without changes to your applications. Tools are centrally managed like agents, allowing you to deploy them once and reuse them effortlessly.

- **Built-in Observability**: Streaming logs and traces give you real-time insight into every message, agent action, and error. 

- **Secure and elastic by default**: Project-scoped keys, on-demand provisioning, and auto-scaling infrastructure keep Rooms private, secure, and ready for your usage needs.

- **Support across languages**: The same feature set (Rooms, Agents, Tools, Messaging, Queues, Storage, Documents, etc.) is exposed through official Python, Javascript, Typescript, and Dart SDKs, so every team member can work in their preferred language. 

## Getting Setup

Follow our [Getting Started Documentation](https://docs.meshagent.com/introduction/get_started) to setup your MeshAgent account, create your first project, and start building agents!

## Threaded Chat

Import chat components from `@meshagent/meshagent-tailwind/chat` to keep meeting
and LiveKit dependencies out of chat bundles. This entry point supports ESM,
CommonJS, and TypeScript and exports the same chat components and provider
contexts as the package root. Continue loading styles from
`@meshagent/meshagent-tailwind/dist/index.css`.

For new chat integrations, compose the thread list and thread view directly. Use a shared room client and chat client, then keep the selected thread path in your app state:

```tsx
import { useState } from "react";
import {
	ChatThreadDisplayMode,
	ThreadListView,
	ThreadView,
} from "@meshagent/meshagent-tailwind/chat";
import type { RoomClient } from "@meshagent/meshagent";
import type { BaseChatClient } from "@meshagent/meshagent-agents";

export function AgentChat({
	roomClient,
	chatClient,
}: {
	roomClient: RoomClient;
	chatClient: BaseChatClient;
}) {
	const [selectedThreadPath, setSelectedThreadPath] = useState<string | null>(null);

	return (
		<div className="flex min-h-0 flex-1">
			<ThreadListView
				room={roomClient}
				chatClient={chatClient}
				selectedThreadPath={selectedThreadPath}
				onSelectedThreadPathChanged={setSelectedThreadPath}
			/>
			<ThreadView
				room={roomClient}
				chatClient={chatClient}
				agentName="support-agent"
				threadDisplayMode={ChatThreadDisplayMode.MultiThreadComposer}
				selectedThreadPath={selectedThreadPath}
				onSelectedThreadPathChanged={setSelectedThreadPath}
				onSelectedThreadResolved={(path) => setSelectedThreadPath(path)}
			/>
		</div>
	);
}
```

`ThreadListView` loads and manages the available agent threads. `ThreadView` renders the active thread and can start a new thread when `threadDisplayMode` is `ChatThreadDisplayMode.MultiThreadComposer`.

For a known thread, use `AgentThreadProvider` when the feed and composer need to live in separate parts of your layout. The provider owns one shared thread session; `AgentThreadFeed` and `AgentThreadInput` consume that session without opening their own connections:

```tsx
import {
	AgentThreadFeed,
	AgentThreadInput,
	AgentThreadProvider,
	AgentThreadSubmitButton,
} from "@meshagent/meshagent-tailwind/chat";
import { MoveRight } from "lucide-react";

export function SeparatedAgentThread({ roomClient, chatClient, threadPath }) {
	return (
		<AgentThreadProvider
			room={roomClient}
			chatClient={chatClient}
			path={threadPath}
			agentName="support-agent"
		>
			<main className="min-h-0 flex-1">
				<AgentThreadFeed />
			</main>
			<footer className="flex items-end gap-2">
				<div className="min-w-0 flex-1">
					<AgentThreadInput showSubmitButton={false} />
				</div>
				<AgentThreadSubmitButton
					className="mb-1 mr-4 size-10 rounded-sm"
					icon={<MoveRight />}
				/>
			</footer>
		</AgentThreadProvider>
	);
}
```

Keep all connected components beneath the same provider. By default, `AgentThreadInput` includes its Send button; set `showSubmitButton={false}` and place `AgentThreadSubmitButton` elsewhere when the layout needs to separate them. The separate button accepts `className`, `icon`, `title`, and `ariaLabel` overrides while retaining the standard SDK presentation by default. Use `AgentThread` when the standard combined feed-and-composer layout is sufficient.

`useAgentThreadFeedState()` exposes `{ items }` in chronological order using the same visible, grouped items as `AgentThreadFeed`. Call it beneath `AgentThreadProvider` to anchor application-owned content to the current feed. `AgentThreadFeed.renderAfterItem(item)` renders content after an item; `renderUnanchored()` renders content before the oldest item, or replaces the empty state when it returns content. Both render inside the feed's scroll area without sending messages to the agent.

### Syntax highlighting

Chat code blocks and source previews display plain code by default. To opt into
Prism, import the highlighter explicitly and wrap the part of your app that
should use it.

```tsx
import {
    PrismSyntaxHighlighter,
    SyntaxHighlightingProvider,
} from "@meshagent/meshagent-tailwind/syntax-highlighting";

<SyntaxHighlightingProvider highlighter={PrismSyntaxHighlighter}>
    <Chat />
</SyntaxHighlightingProvider>;
```

You can also pass your own React component as the highlighter. It receives
`code`, `language`, and a `variant` of `"message"` or `"file"`.

## Meetings

The meeting components use a connected `RoomClient` to request LiveKit credentials before joining a meeting. Wrap `MeetingView` in `MeetingScope` and pass the same room client used by the rest of your app:

```tsx
import { MeetingScope, MeetingView } from "@meshagent/meshagent-tailwind";
import type { RoomClient } from "@meshagent/meshagent";

export function MeetingPanel({ roomClient }: { roomClient: RoomClient }) {
	return (
		<MeetingScope client={roomClient}>
			<MeetingView />
		</MeetingScope>
	);
}
```

`MeetingScope` configures its controller with `roomClient.livekit.getConnectionInfo({ breakoutRoom: "" })` and `MeetingView` uses that connection info when the user starts the main meeting. If you are building a custom meeting UI, request the connection info before calling LiveKit's `connect`:

```ts
import { Room } from "livekit-client";
import type { RoomClient } from "@meshagent/meshagent";

const livekitRoom = new Room();
const connectionInfo = await roomClient.livekit.getConnectionInfo({
	breakoutRoom: "",
});

await livekitRoom.connect(connectionInfo.url, connectionInfo.token);
```

Pass a non-empty `breakoutRoom` to `MeetingScope` or `roomClient.livekit.getConnectionInfo({ breakoutRoom })` when the meeting should join a specific breakout room.

## Next Steps and Examples

To see examples of agents in action and to start building your own agents check out the MeshAgent docs at [docs.meshagent.com](https://docs.meshagent.com/)

### Custom thread status presentation

`AgentThreadFeed` accepts `showStatusIndicator={false}` to remove its progress
overlay and reserved spacing. The default remains `true`.
`useAgentThreadStatus()` exposes `{ canInterrupt, interrupt }` for a separate Stop
control. `AgentThreadProvider.onSubmissionStarted(message, steeringTurnId?)` runs
synchronously before sending; `onSubmissionFailed(message, error)` reports send
failure. These callbacks cover the composer and feed-widget submissions.

## Chat scrolling tests

Run `npm test -- test/chat/chat-scroller.test.tsx` for deterministic resize and
scroll-anchor tests. Run `npx playwright install chromium` once, then
`npm run test:browser` for regressions with real browser layout and resize
observers. The browser command builds the component stylesheet first.
Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to use an existing Chromium installation.

Widget resize corrections wait for 100 ms without height changes, with a 300 ms
maximum wait during continuous resizing. The feed preserves the visible message
or continues following the bottom; manual scrolling updates that choice.


## Public chat styling hooks

Plugins can style library-rendered chat elements with ordinary CSS using the
following stable BEM classes. These names are a public compatibility contract;
Tailwind utilities and DOM nesting are implementation details. Existing
`data-chat-bubble`, `data-chat-author`, and `chat-scroll` classes remain available.

| Element | Classes |
| --- | --- |
| AgentThreadFeed item content (immediate child of `chat-scroll__message`) | `chat-scroll__message-content` |
| Ordinary message container | `chat-message`, `chat-message--user` or `chat-message--assistant` |
| Text alignment/content container | `chat-message__content` |
| Author label (when present) | `chat-message__author`, `chat-message__author--user` or `chat-message__author--assistant` |
| Text bubble | `chat-message__bubble`, `chat-message__bubble--user` or `chat-message__bubble--assistant` |
| Markdown surface | `chat-message__markdown` (on the existing bubble or reasoning container) |
| Reasoning | `chat-message__reasoning` |
| Message attachment collection | `chat-message__attachments` |
| Composer | `chat-composer` |
| Input row | `chat-composer__input-row` |
| Textarea | `chat-composer__input` |
| Default send/stop/cancelling button | `chat-composer__action` |

Role modifiers follow the existing user/assistant presentation classification.
Empty text, suppressed author labels, and absent attachments do not create extra
elements. Reasoning, events, errors, and tool widgets are not ordinary message
containers. Custom renderers own their markup and may opt into these classes;
the library guarantees hooks only on its own rendered elements.

```css
/* Scope overrides to an individual assistant when sharing a document. */
.support-chat .chat-message__bubble--user {
  background: #123456;
  color: white;
  padding: 12px 20px;
  margin-block: 8px;
  font-family: Georgia, serif;
  line-height: 1.6;
}

.support-chat .chat-composer__input {
  padding: 10px 14px;
  font-family: inherit;
  font-size: 16px;
}
```

No Tailwind compilation is needed for ordinary plugin CSS. The supplied built
stylesheet places Tailwind utilities in cascade layers, so normal unlayered
plugin rules override those layered defaults. BEM classes have the same
specificity as other classes; they do not intrinsically override utilities.
Applications that rebuild or flatten CSS must preserve layers or manage their
own specificity and source order. Inline runtime measurements (such as textarea
height) remain controlled by the component. Do not override virtualizer spacer,
positioning, or measurement styles.

For a Shadow DOM integration, load plugin CSS inside the same shadow root as the
chat and place the scope class on an ancestor inside that root. Host-page CSS
cannot style these elements across the shadow boundary. Existing React
class-name props continue to work alongside the public hooks.

import { describe, expect, test } from "bun:test";
import { createSignal } from "solid-js";
import { testRender } from "@opentui/solid";

describe("OpenTUI + Solid Windows Compatibility Spike", () => {
  test("renders header, scrollbox, composer, overlay, handles streaming and resize", async () => {
    const [status, setStatus] = createSignal("Ready");
    const [messages, setMessages] = createSignal<string[]>(["Hello from spike"]);
    const [showOverlay, setShowOverlay] = createSignal(false);

    const setup = await testRender(
      () => (
        <box flexDirection="column" width="100%" height="100%">
          <box height={1} flexDirection="row" justifyContent="space-between">
            <text>CODING-HARNESS</text>
            <text>{status()}</text>
          </box>
          <scrollbox flexGrow={1}>
            {messages().map((m) => (
              <text>{m}</text>
            ))}
          </scrollbox>
          <box height={3} border>
            <textarea placeholder="Ask Coding-Harness..." />
          </box>
          {showOverlay() && (
            <box position="absolute" top={2} left={4} width={30} height={5} border>
              <text>Command Palette</text>
            </box>
          )}
        </box>
      ),
      { width: 80, height: 24 }
    );

    await setup.renderOnce();
    let frame = setup.captureCharFrame();
    expect(frame).toContain("CODING-HARNESS");
    expect(frame).toContain("Ready");
    expect(frame).toContain("Hello from spike");

    // Streaming update
    setStatus("Thinking");
    setMessages((prev) => [...prev, "Streamed chunk"]);
    await setup.renderOnce();
    frame = setup.captureCharFrame();
    expect(frame).toContain("Thinking");
    expect(frame).toContain("Streamed chunk");

    // Overlay toggle
    setShowOverlay(true);
    await setup.renderOnce();
    frame = setup.captureCharFrame();
    expect(frame).toContain("Command Palette");

    // Resize
    setup.resize(100, 30);
    await setup.renderOnce();
    frame = setup.captureCharFrame();
    expect(frame).toContain("CODING-HARNESS");

    setup.renderer.destroy();
  });
});

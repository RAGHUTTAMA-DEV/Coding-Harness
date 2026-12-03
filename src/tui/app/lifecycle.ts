export interface DestroyableRenderer {
  destroy: () => void;
}

export interface LifecycleStreams {
  stdout?: Pick<NodeJS.WriteStream, "write" | "isTTY">;
  stdin?: Pick<NodeJS.ReadStream, "setRawMode" | "isTTY">;
}

export class TerminalLifecycle {
  private cleanedUp = false;
  private renderer: DestroyableRenderer | null = null;
  private streams: LifecycleStreams;

  constructor(streams: LifecycleStreams = {}) {
    this.streams = {
      stdout: streams.stdout ?? process.stdout,
      stdin: streams.stdin ?? process.stdin
    };
  }

  public attachRenderer(renderer: DestroyableRenderer): void {
    this.renderer = renderer;
    this.cleanedUp = false;
  }

  public restore(): void {
    if (this.cleanedUp) return;
    this.cleanedUp = true;

    try {
      this.renderer?.destroy();
    } catch {
      // Best-effort renderer teardown
    }
    this.renderer = null;

    try {
      if (this.streams.stdin?.isTTY && typeof this.streams.stdin.setRawMode === "function") {
        this.streams.stdin.setRawMode(false);
      }
    } catch {
      // Ignore raw-mode restore failures
    }

    try {
      if (this.streams.stdout?.isTTY) {
        // Ensure cursor is visible and alternate screen is exited cleanly
        this.streams.stdout.write("\x1b[?25h\x1b[?1049l");
      }
    } catch {
      // Ignore stdout write errors during teardown
    }
  }

  public isCleanedUp(): boolean {
    return this.cleanedUp;
  }
}

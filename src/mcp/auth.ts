import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";

export interface McpOAuthConfig {
  clientId: string;
  authorizationUrl: string;
  tokenUrl: string;
  scopes?: string[];
  redirectUri?: string;
}

export interface McpOAuthTokenSet {
  accessToken: string;
  refreshToken?: string;
  tokenType: string;
  expiresAt: number; // epoch ms
  scope?: string;
}

export function generatePkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(32).toString("base64url");
  const codeChallenge = crypto
    .createHash("sha256")
    .update(codeVerifier)
    .digest("base64url");
  return { codeVerifier, codeChallenge };
}

export class McpOAuthManager {
  private tokenStorePath: string;
  private tokens: Record<string, McpOAuthTokenSet> = {};

  constructor(workspaceDir: string = process.cwd()) {
    this.tokenStorePath = path.join(path.resolve(workspaceDir), ".harness", "mcp-tokens.json");
    this.load();
  }

  private load(): void {
    try {
      if (fs.existsSync(this.tokenStorePath)) {
        this.tokens = JSON.parse(fs.readFileSync(this.tokenStorePath, "utf-8")) || {};
      }
    } catch {
      this.tokens = {};
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.tokenStorePath), { recursive: true });
    const tmp = `${this.tokenStorePath}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(this.tokens, null, 2), "utf-8");
    fs.renameSync(tmp, this.tokenStorePath);
  }

  public buildAuthorizationUrl(
    serverId: string,
    config: McpOAuthConfig,
    state: string,
    codeChallenge: string
  ): string {
    const url = new URL(config.authorizationUrl);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", config.clientId);
    url.searchParams.set("redirect_uri", config.redirectUri || "http://127.0.0.1:0/callback");
    url.searchParams.set("state", `${serverId}:${state}`);
    url.searchParams.set("code_challenge", codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");
    if (config.scopes && config.scopes.length > 0) {
      url.searchParams.set("scope", config.scopes.join(" "));
    }
    return url.toString();
  }

  public setToken(serverId: string, tokenSet: McpOAuthTokenSet): void {
    this.tokens[serverId] = tokenSet;
    this.save();
  }

  public getToken(serverId: string): McpOAuthTokenSet | undefined {
    return this.tokens[serverId];
  }

  public revokeToken(serverId: string): void {
    delete this.tokens[serverId];
    this.save();
  }

  public async getValidAccessToken(
    serverId: string,
    config: McpOAuthConfig
  ): Promise<string | null> {
    const existing = this.tokens[serverId];
    if (!existing) return null;

    // 60s skew buffer before expiry
    if (Date.now() < existing.expiresAt - 60_000) {
      return existing.accessToken;
    }

    if (!existing.refreshToken) {
      return null;
    }

    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: existing.refreshToken,
      client_id: config.clientId
    });

    const res = await fetch(config.tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString()
    });

    if (!res.ok) {
      return null;
    }

    const json: any = await res.json();
    const updated: McpOAuthTokenSet = {
      accessToken: json.access_token,
      refreshToken: json.refresh_token || existing.refreshToken,
      tokenType: json.token_type || "Bearer",
      expiresAt: Date.now() + Number(json.expires_in ?? 3600) * 1000,
      scope: json.scope || existing.scope
    };
    this.setToken(serverId, updated);
    return updated.accessToken;
  }
}

import { Agent } from "../../agent";

export interface AgentRoleDefinition {
  id: string;
  name: string;
  description: string;
  kind: "primary" | "worker";
  readOnly: boolean;
  capabilities: string;
}

const PRIMARY_ROLES: AgentRoleDefinition[] = [
  {
    id: "build",
    name: "Build",
    description: "Full interactive engineering agent with read, edit, write, and command tools",
    kind: "primary",
    readOnly: false,
    capabilities: "read + write + commands"
  },
  {
    id: "plan",
    name: "Plan",
    description: "Read-only exploration and planning mode (mutating tools disabled)",
    kind: "primary",
    readOnly: true,
    capabilities: "read-only"
  }
];

export class AgentService {
  public listPrimaryRoles(): AgentRoleDefinition[] {
    return PRIMARY_ROLES;
  }

  public getRoleById(id: string): AgentRoleDefinition | undefined {
    return PRIMARY_ROLES.find((r) => r.id.toLowerCase() === id.toLowerCase());
  }

  public applyRole(agent: Agent, roleId: string): AgentRoleDefinition {
    const role = this.getRoleById(roleId);
    if (!role) {
      throw new Error(
        `Agent role "${roleId}" is not available. Available roles: ${PRIMARY_ROLES.map((r) => r.name).join(", ")}`
      );
    }
    // Preserves session history, guardrails, and budgets
    agent.setReadOnly(role.readOnly);
    return role;
  }
}

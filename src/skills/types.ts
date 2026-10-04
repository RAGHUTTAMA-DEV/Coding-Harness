/**
 * Skills Subsystem Types
 * Allows defining, discovering, and activating specialized skills
 * (instructions, workflows, and prompts) for the Coding-Harness agent.
 */

export interface Skill {
  name: string;
  description: string;
  instructions: string;
  path?: string;
  isBuiltin?: boolean;
}

export interface SkillMetadata {
  name: string;
  description: string;
  tags?: string[];
  author?: string;
  version?: string;
}
